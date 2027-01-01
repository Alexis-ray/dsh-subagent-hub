import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  apply,
  buildLeadGuidance,
  LEAD_GUIDANCE_SECTION_NAME,
  LEAD_GUIDANCE_SECTION_ORDER,
  sanitizePromptTemplateText,
} from '../lib/index.js';

function createGuidanceHarness() {
  const listeners = new Map();
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      };
    },
    async emitAgentCreated(agent) {
      const fns = listeners.get('agent/created') ?? [];
      for (const fn of fns) {
        await fn({ agent });
      }
    },
    effect(fn) {
      return fn();
    },
    get(key) {
      if (key === 'webServer') return { register: () => () => {} };
      if (key === 'tools') return { register: () => () => {} };
      if (key === 'llm') return { resolveCallConfig: async (c) => c };
      if (key === 'subagents') return {};
      return undefined;
    },
  };
  return { ctx };
}

test('buildLeadGuidance emits complete Lead orchestration guidance without mustache templates', () => {
  const text = buildLeadGuidance({
    config: {
      allowedProviders: ['opencode-go', 'antigravity'],
      forbiddenProviders: ['deepseek-official', 'lacanien-gpt'],
      limits: { maxConcurrentTotal: 4, maxConcurrentAntigravity: 2 },
    },
    roles: [
      { id: 'explorer', mode: 'read-only', forbidDs: false, when: '代码调研与多模态检查 {{unsafe}}', valid: true },
      { id: 'writer', mode: 'write', forbidDs: true, when: '文档撰写', valid: true },
    ],
  });

  assert.ok(text.includes('spawn_subagent'));
  assert.ok(text.includes('list_subagents'));
  assert.ok(text.includes('send_subagent'));
  assert.ok(text.includes('wait_subagent'));
  assert.ok(text.includes('stop_subagent'));
  assert.ok(text.includes('explorer'));
  assert.ok(text.includes('writer'));
  assert.ok(text.includes('deepseek-official'));
  assert.ok(text.includes('lacanien-gpt'));
  assert.ok(text.includes('dsh-tools-*'));
  assert.ok(text.includes('保留 Antigravity 原生能力'));
  assert.ok(text.includes('antigravity/gemini-helium'));
  assert.ok(text.includes('`writer` 默认 `antigravity/gemini-helium`（high'));
  assert.ok(text.includes('禁止浪费 neon'));
  assert.ok(text.includes('`reviewer` 默认 `antigravity/claude-sonnet-5-5`'));
  assert.ok(text.includes('Claude 额度用尽时跨池自动降级'));
  assert.ok(text.includes('普通低风险审查也可带 `overrideReason` 降级 `antigravity/gemini-4-neon`'));
  assert.ok(text.includes('overrideReason'));
  assert.ok(text.includes('antigravity/gemini-4-neon'));
  assert.ok(text.includes('`helium` 不可替代 `neon`'));
  assert.equal(/\bworkflow\b/i.test(text), false, 'must not contain removed workflow references');
  assert.equal(/\{\{|\}\}/.test(text), false, 'must not contain raw mustache braces');
  assert.equal(sanitizePromptTemplateText('a {{x}} b'), 'a { {x} } b');
});

test('installLeadGuidanceHook injects systemPrompt section only for Lead and skips subagents', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-guidance-'));
  try {
    const h = createGuidanceHarness();
    const dispose = await apply(h.ctx, { dshHome: tmp });

    const leadSections = [];
    const leadAgent = {
      id: 'lead-0',
      cwd: tmp,
      session: { header: { delegationDepth: 0, cwd: tmp } },
      ctx: {
        get(key) {
          if (key === 'systemPrompt') return { section: (opts) => leadSections.push(opts) };
          return undefined;
        },
      },
    };
    await h.ctx.emitAgentCreated(leadAgent);

    assert.equal(leadSections.length, 1);
    assert.equal(leadSections[0].name, LEAD_GUIDANCE_SECTION_NAME);
    assert.equal(leadSections[0].order, LEAD_GUIDANCE_SECTION_ORDER);
    assert.ok(leadSections[0].text.includes('spawn_subagent'));
    assert.ok(leadSections[0].text.includes('architect'));
    assert.ok(leadSections[0].text.includes('writer'));
    assert.ok(leadSections[0].text.includes('antigravity/gemini-helium'));
    assert.ok(leadSections[0].text.includes('overrideReason'));
    assert.equal(/\{\{|\}\}/.test(leadSections[0].text), false);

    // Subagent (delegationDepth = 1) must NOT receive Lead delegation guidance
    const childSections = [];
    const childAgent = {
      id: 'child-1',
      cwd: tmp,
      session: { header: { delegationDepth: 1, cwd: tmp } },
      ctx: {
        get(key) {
          if (key === 'systemPrompt') return { section: (opts) => childSections.push(opts) };
          return undefined;
        },
      },
    };
    await h.ctx.emitAgentCreated(childAgent);
    assert.equal(childSections.length, 0);

    // Missing systemPrompt service degrades smoothly without throwing
    const minimalLead = {
      id: 'lead-minimal',
      session: { header: { delegationDepth: 0 } },
      ctx: {},
    };
    await h.ctx.emitAgentCreated(minimalLead);

    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
