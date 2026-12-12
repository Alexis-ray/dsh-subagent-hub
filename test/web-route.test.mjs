import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply, BASE_PATH } from '../lib/index.js';

async function bootHubServer(dshHome) {
  let route = null;
  let spawnTool = null;

  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on() {
      return () => {};
    },
    effect(fn) {
      return fn();
    },
    get(key) {
      if (key === 'webServer') {
        return {
          register(r) {
            route = r;
            return () => {};
          },
        };
      }
      if (key === 'tools') {
        return {
          register(def) {
            if (def.name === 'spawn_subagent') spawnTool = def;
            return () => {};
          },
        };
      }
      if (key === 'llm') {
        return {
          listProviders: () => [{ name: 'opencode-go' }, { name: 'antigravity' }, { name: 'lacanien-gpt' }],
          listModels: async (p) => {
            if (p === 'opencode-go') return [{ id: 'deepseek-v4.1-flash' }];
            if (p === 'antigravity') return [{ id: 'gemini-4-hydrogen' }, { id: 'gemini-4-neon' }, { id: 'claude-opus-5-5' }];
            return [{ id: 'gpt-6.2-astra' }];
          },
          resolveCallConfig: async (c) => c,
        };
      }
      if (key === 'subagents') {
        return {
          async startActivation(spec) {
            return {
              childId: spec.childId,
              name: spec.name,
              result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }),
              dispose: async () => {},
            };
          },
        };
      }
      return undefined;
    },
  };

  await apply(ctx, { dshHome });
  assert.ok(route);

  const server = http.createServer((req, res) => route.handler(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    spawnTool,
    close: () => new Promise((r) => server.close(r)),
  };
}

test('web-route enforces Origin guard, reads /state, validates PUT /config, and overrides member model', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-web-'));
  const srv = await bootHubServer(tmp);

  try {
    // 1. Non-loopback Origin rejected (403)
    const evil = await fetch(`${srv.baseUrl}${BASE_PATH}/state`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('cache-control'), 'no-store');

    // 2. GET /state returns 6 roles, filtered availableModels (no lacanien-gpt / deepseek-official)
    const stateRes = await fetch(`${srv.baseUrl}${BASE_PATH}/state`, {
      headers: { Origin: 'http://127.0.0.1:3000' },
    });
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.roles.length, 6);
    assert.equal(stateJson.availableModels.some((m) => m.provider === 'lacanien-gpt'), false);
    assert.equal(stateJson.availableModels.some((m) => m.provider === 'deepseek-official'), false);

    // 3. PUT /config rejects forbidden provider, same-pool fallback, and text ds
    const badForbidden = await fetch(`${srv.baseUrl}${BASE_PATH}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' },
      body: JSON.stringify({
        ...stateJson.config,
        roles: {
          ...stateJson.config.roles,
          implementer: { defaultModel: 'lacanien-gpt/gpt-6.2-astra', defaultEffort: 'high', selectionPolicy: 'lead-preferred', forbidDs: false, fallbackChain: null },
        },
      }),
    });
    assert.equal(badForbidden.status, 400);
    assert.equal((await badForbidden.json()).code, 'FORBIDDEN_PROVIDER');

    const badTextDs = await fetch(`${srv.baseUrl}${BASE_PATH}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'dsh-app://app' },
      body: JSON.stringify({
        ...stateJson.config,
        roles: {
          ...stateJson.config.roles,
          writer: { defaultModel: 'opencode-go/deepseek-v4.1-flash', defaultEffort: 'max', selectionPolicy: 'lead-preferred', forbidDs: true, fallbackChain: null },
        },
      }),
    });
    assert.equal(badTextDs.status, 400);
    assert.equal((await badTextDs.json()).code, 'DS_FORBIDDEN_FOR_TEXT');

    const badSamePool = await fetch(`${srv.baseUrl}${BASE_PATH}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...stateJson.config,
        defaultFallbacks: {
          ...stateJson.config.defaultFallbacks,
          gemini: [{ model: 'antigravity/gemini-4-hydrogen' }],
        },
      }),
    });
    assert.equal(badSamePool.status, 400);
    assert.equal((await badSamePool.json()).code, 'SAME_POOL_FALLBACK');

    // Valid PUT /config saves cleanly
    const validCfg = {
      ...stateJson.config,
      roles: {
        ...stateJson.config.roles,
        writer: { defaultModel: 'antigravity/gemini-4-hydrogen', defaultEffort: 'medium', selectionPolicy: 'lead-preferred', forbidDs: true, fallbackChain: null },
      },
    };
    const okPut = await fetch(`${srv.baseUrl}${BASE_PATH}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validCfg),
    });
    assert.equal(okPut.status, 200);
    assert.equal((await okPut.json()).config.roles.writer.defaultModel, 'antigravity/gemini-4-hydrogen');

    // 4. Spawn an idle member then override its next model via POST /members/:name/override
    const leadAgent = { id: 'lead-1', session: { header: { delegationDepth: 0 } }, options: {} };
    await srv.spawnTool.execute({
      role: 'writer',
      task: 'Write doc',
      name: 'doc-1',
    }, { agent: leadAgent });
    await new Promise((r) => setTimeout(r, 20));

    // Reject ds override on writer
    const badOverride = await fetch(`${srv.baseUrl}${BASE_PATH}/members/doc-1/override`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'opencode-go/deepseek-v4.1-flash' }),
    });
    assert.equal(badOverride.status, 400);
    assert.equal((await badOverride.json()).code, 'DS_FORBIDDEN_FOR_TEXT');

    // Allow neon override on writer
    const okOverride = await fetch(`${srv.baseUrl}${BASE_PATH}/members/doc-1/override`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'antigravity/gemini-4-neon', effort: 'high' }),
    });
    assert.equal(okOverride.status, 200);
    assert.equal((await okOverride.json()).member.overrideModel, 'antigravity/gemini-4-neon');
  } finally {
    await srv.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
