import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply, getRegisteredToolNames, PolicyError, READ_ONLY_DENIED_TOOLS } from '../lib/index.js';

function createHooksHarness({ dshHome, withManager = true }) {
  const listeners = new Map();
  const tools = new Map();
  const materializedSpecs = [];

  const subagentsSvc = {
    async startActivation(spec) {
      if (subagentsSvc.manager && typeof subagentsSvc.manager.materialize === 'function') {
        await subagentsSvc.manager.materialize({
          childId: spec.childId,
          provider: spec.provider,
          composition: {},
          create: { delegatedPolicies: { sandboxMode: 'danger-full-access' } },
        });
      }
      return {
        childId: spec.childId,
        name: spec.name,
        result: new Promise(() => {}),
        dispose: async () => {},
      };
    },
  };

  if (withManager) {
    subagentsSvc.manager = {
      async materialize(spec) {
        materializedSpecs.push(spec);
        return spec;
      },
    };
  }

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
    async emitWaterfall(event, payload, nextFn) {
      const fns = listeners.get(event) ?? [];
      let idx = 0;
      const step = () => (idx >= fns.length ? nextFn() : fns[idx++](payload, step));
      return step();
    },
    effect(fn) {
      return fn();
    },
    get(key) {
      if (key === 'webServer') return { register: () => () => {} };
      if (key === 'tools') return { register: (d) => { tools.set(d.name, d); return () => {}; } };
      if (key === 'llm') return { resolveCallConfig: async (c) => c };
      if (key === 'subagents') return subagentsSvc;
      return undefined;
    },
  };

  return { ctx, tools, materializedSpecs, subagentsSvc, dshHome };
}

test('M4 L2 enforces hard read-only on opencode-go only, preserves antigravity native capability, and L3 blocks forged forbidden providers', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-hooks-'));
  try {
    const h = createHooksHarness({ dshHome: tmp, withManager: true });
    const dispose = await apply(h.ctx, { dshHome: tmp });

    const leadAgent = { id: 'lead-0', session: { header: { delegationDepth: 0 } }, options: {} };

    // 1. opencode-go read-only role -> L2 hard toolFilter + read-only sandboxMode
    const dsRes = await h.tools.get('spawn_subagent').execute({
      role: 'explorer',
      task: 'Search code',
      model: 'opencode-go/deepseek-v4.1-flash',
      name: 'exp-ds',
    }, { agent: leadAgent });

    assert.equal(dsRes.enforcement, 'hard');
    assert.equal(h.materializedSpecs.length, 1);
    const dsMat = h.materializedSpecs[0];
    assert.equal(dsMat.create.delegatedPolicies.sandboxMode, 'read-only');
    for (const toolName of READ_ONLY_DENIED_TOOLS) {
      assert.ok(dsMat.composition.toolFilter.deny.includes(toolName));
    }

    // 2. antigravity read-only role -> skips L2 toolFilter/sandbox downgrade, preserves native capability
    const agyRes = await h.tools.get('spawn_subagent').execute({
      role: 'explorer',
      task: 'Inspect screenshots',
      model: 'antigravity/gemini-4-hydrogen',
      overrideReason: 'inspect screenshots',
      name: 'exp-agy',
    }, { agent: leadAgent });

    assert.equal(agyRes.enforcement, 'soft');
    assert.equal(h.materializedSpecs.length, 2);
    const agyMat = h.materializedSpecs[1];
    assert.equal(agyMat.composition.toolFilter, undefined);
    assert.equal(agyMat.create.delegatedPolicies.sandboxMode, 'danger-full-access');

    // 3. L3 agent/request guard blocks forged deepseek-official / lacanien-gpt on subagent
    const forgedChild = { id: agyRes.childId, session: { header: { delegationDepth: 1 } }, options: {} };
    await assert.rejects(
      () => h.ctx.emitWaterfall('agent/request', { agent: forgedChild }, async () => ({
        provider: 'deepseek-official',
        model: 'deepseek-flash',
      })),
      (err) => err instanceof PolicyError && err.code === 'FORBIDDEN_PROVIDER',
    );
    await assert.rejects(
      () => h.ctx.emitWaterfall('agent/request', { agent: forgedChild }, async () => ({
        provider: 'lacanien-gpt',
        model: 'gpt-6.2-astra',
      })),
      (err) => err instanceof PolicyError && err.code === 'FORBIDDEN_PROVIDER',
    );

    // 4. L3 leaves main Lead session untouched if user manually switches Lead to lacanien-gpt
    const leadPass = await h.ctx.emitWaterfall('agent/request', { agent: leadAgent }, async () => ({
      provider: 'lacanien-gpt',
      model: 'gpt-6.2-astra',
    }));
    assert.equal(leadPass.provider, 'lacanien-gpt');

    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('M4 L2 degrades smoothly to L1 soft when SubagentManager.materialize is missing or renamed', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-nol2-'));
  try {
    const h = createHooksHarness({ dshHome: tmp, withManager: false });
    const dispose = await apply(h.ctx, { dshHome: tmp });

    const leadAgent = { id: 'lead-0', session: { header: { delegationDepth: 0 } }, options: {} };
    const dsRes = await h.tools.get('spawn_subagent').execute({
      role: 'verifier',
      task: 'Run tests',
      model: 'opencode-go/deepseek-v4.1-flash',
      name: 'ver-ds',
    }, { agent: leadAgent });

    assert.equal(dsRes.enforcement, 'soft');
    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('M4 L2 degrades smoothly to L1 soft when SubagentManager.materialize is renamed', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-renl2-'));
  try {
    const h = createHooksHarness({ dshHome: tmp, withManager: false });
    h.subagentsSvc.manager = { async materializeV2(spec) { return spec; } };
    const dispose = await apply(h.ctx, { dshHome: tmp });

    const leadAgent = { id: 'lead-0', session: { header: { delegationDepth: 0 } }, options: {} };
    const dsRes = await h.tools.get('spawn_subagent').execute({
      role: 'explorer',
      task: 'Find files',
      model: 'opencode-go/deepseek-v4.1-flash',
      name: 'exp-ren',
    }, { agent: leadAgent });

    assert.equal(dsRes.enforcement, 'soft');
    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('M4 L2 intersects deny list with ctx.tools.definitions() so DSH tools.restrict() never rejects unknown tools', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-l2-filter-'));
  try {
    const h = createHooksHarness({ dshHome: tmp, withManager: true });
    const knownGlobalTools = new Set(['read', 'glob', 'grep', 'edit', 'write', 'pwsh']);
    const origGet = h.ctx.get.bind(h.ctx);
    h.ctx.get = (key) => {
      if (key === 'tools') {
        const svc = origGet('tools');
        return {
          ...svc,
          definitions: () => [...knownGlobalTools].map((name) => ({ name })),
        };
      }
      return origGet(key);
    };

    const origMat = h.subagentsSvc.manager.materialize;
    h.subagentsSvc.manager.materialize = async (spec) => {
      const deny = spec?.composition?.toolFilter?.deny ?? [];
      const unknown = deny.filter((name) => !knownGlobalTools.has(name));
      if (unknown.length > 0) {
        throw new Error(`tools.restrict() names unknown global tools: ${unknown.join(', ')}`);
      }
      return origMat(spec);
    };

    const dispose = await apply(h.ctx, { dshHome: tmp });
    const leadAgent = { id: 'lead-0', session: { header: { delegationDepth: 0 } }, options: {} };
    const dsRes = await h.tools.get('spawn_subagent').execute({
      role: 'explorer',
      task: 'Search code on Windows',
      model: 'opencode-go/deepseek-v4.1-flash',
      name: 'exp-win',
    }, { agent: leadAgent });

    assert.equal(dsRes.enforcement, 'hard');
    assert.deepEqual(h.materializedSpecs[0].composition.toolFilter.deny.sort(), ['edit', 'pwsh', 'write']);
    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('getRegisteredToolNames prioritizes dsh-tools@0.4.0-rc.2 getAll(), visible(), and names() before legacy definitions()/view()', () => {
  const fromGetAll = getRegisteredToolNames({
    get: (k) => (k === 'tools' ? { getAll: () => [{ name: 'read' }, { name: 'edit' }, { name: 'pwsh' }] } : undefined),
  });
  assert.deepEqual([...fromGetAll].sort(), ['edit', 'pwsh', 'read']);

  const fromVisible = getRegisteredToolNames({
    get: (k) => (k === 'tools' ? {
      getAll: () => { throw new Error('no root'); },
      visible: () => new Map([['read', {}], ['write', {}]]),
    } : undefined),
  });
  assert.deepEqual([...fromVisible].sort(), ['read', 'write']);

  const fromNames = getRegisteredToolNames({
    get: (k) => (k === 'tools' ? {
      names: () => ({ restrictable: new Set(['read']), known: new Set(['read', 'apply_patch']) }),
    } : undefined),
  });
  assert.deepEqual([...fromNames].sort(), ['apply_patch', 'read']);

  const fromLegacyView = getRegisteredToolNames({
    get: (k) => (k === 'tools' ? { view: () => ({ visible: new Map([['bash', {}]]) }) } : undefined),
  });
  assert.deepEqual([...fromLegacyView], ['bash']);
});

test('L3 hook listens to DSH 0.4.0-rc.2 agent/error ({ agent, turn, step, error }) and triggers cross-pool fallback', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-agent-err-'));
  try {
    const listeners = new Map();
    const tools = new Map();
    const activations = [];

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
      emit(event, payload) {
        for (const fn of [...(listeners.get(event) ?? [])]) {
          fn(payload);
        }
      },
      effect(fn) { return fn(); },
      get(key) {
        if (key === 'webServer') return { register: () => () => {} };
        if (key === 'tools') return { register: (d) => { tools.set(d.name, d); return () => {}; } };
        if (key === 'llm') return { resolveCallConfig: async (c) => c };
        if (key === 'subagents') {
          return {
            async startActivation(spec) {
              activations.push(spec);
              const model = spec.agentOptions?.model;
              const result = new Promise((resolve) => {
                setTimeout(() => {
                  if (model === 'gemini-4-neon') {
                    const err = new Error('429 Too Many Requests');
                    err.code = 'RATE_LIMIT';
                    ctx.emit('agent/error', { agent: { id: spec.childId }, turn: 1, step: 1, error: err });
                    resolve({ stopReason: 'error', diagnostic: 'upstream failure', output: [] });
                  } else {
                    resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Recovered via agent/error' }] });
                  }
                }, 15);
              });
              return { childId: spec.childId, name: spec.name, result, dispose: async () => {} };
            },
          };
        }
        return undefined;
      },
    };

    const dispose = await apply(ctx, { dshHome: tmp });
    const leadAgent = { id: 'lead-0', session: { header: { delegationDepth: 0 } }, options: {} };

    await tools.get('spawn_subagent').execute({
      role: 'implementer',
      task: 'Test 0.4.0-rc.2 agent/error handoff',
      model: 'antigravity/gemini-4-neon',
      effort: 'high',
      name: 'err-v4',
    }, { agent: leadAgent });

    const waited = await tools.get('wait_subagent').execute({ names: ['err-v4'], block: true, timeoutMs: 5000 }, { agent: leadAgent });
    assert.equal(waited.members[0].status, 'completed');
    assert.equal(waited.members[0].currentModel, 'opencode-go/deepseek-v4.1-flash');
    assert.equal(waited.members[0].routeHistory.length, 1);
    assert.equal(waited.members[0].routeHistory[0].reason, 'RATE_LIMIT');
    assert.equal(waited.members[0].outputText, 'Recovered via agent/error');

    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
