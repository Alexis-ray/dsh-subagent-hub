import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../lib/index.js';

function createMemoryHarness({ dshHome, startImpl }) {
  const registeredTools = new Map();
  const registeredRoutes = [];
  const listeners = new Map();
  const activations = [];

  const mockManager = {
    async materialize(spec) {
      return spec;
    },
  };

  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      let arr = listeners.get(event);
      if (!arr) {
        arr = [];
        listeners.set(event, arr);
      }
      arr.push(fn);
      return () => {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      };
    },
    async emitWaterfall(event, payload, nextFn) {
      const fns = listeners.get(event) ?? [];
      let index = 0;
      const run = async () => {
        if (index >= fns.length) return nextFn();
        const fn = fns[index++];
        return fn(payload, run);
      };
      return run();
    },
    effect(fn) {
      return fn();
    },
    get(key) {
      if (key === 'webServer') {
        return {
          register(route) {
            registeredRoutes.push(route);
            return () => {};
          },
        };
      }
      if (key === 'tools') {
        return {
          register(def, opts) {
            registeredTools.set(def.name, { def, opts });
            return () => registeredTools.delete(def.name);
          },
        };
      }
      if (key === 'llm') {
        return {
          listProviders() {
            return [{ name: 'opencode-go' }, { name: 'antigravity' }, { name: 'lacanien-gpt' }, { name: 'deepseek-official' }];
          },
          async listModels(p) {
            if (p === 'opencode-go') return [{ id: 'deepseek-v4.1-flash' }];
            if (p === 'antigravity') return [{ id: 'gemini-4-hydrogen' }, { id: 'gemini-4-neon' }, { id: 'claude-opus-5-5' }];
            return [{ id: 'gpt-6.2-astra' }];
          },
          async resolveCallConfig(cfg) {
            return cfg;
          },
        };
      }
      if (key === 'subagents') {
        return {
          manager: mockManager,
          async startActivation(spec) {
            activations.push(spec);
            return startImpl(spec, ctx);
          },
          async sendMessage(_sender, targetId, content) {
            return `msg-to-${targetId}-${content[0]?.text?.length || 0}`;
          },
          async interrupt(targetId) {
            const act = activations.find((a) => a.childId === targetId);
            act?._deferred?.resolve({ stopReason: 'interrupted', output: [] });
          },
        };
      }
      return undefined;
    },
  };

  return { ctx, registeredTools, registeredRoutes, activations, dshHome };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('Lead-only tools visibility, flat startActivation with [role · model] label, and async completion', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-rt1-'));
  try {
    const startImpl = (spec) => {
      const def = deferred();
      spec._deferred = def;
      setTimeout(() => {
        def.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Done!' }] });
      }, 20);
      return {
        childId: spec.childId,
        name: spec.name,
        result: def.promise,
        dispose: async () => {},
      };
    };

    const h = createMemoryHarness({ dshHome: tmp, startImpl });
    const dispose = await apply(h.ctx, { dshHome: tmp });

    assert.deepEqual([...h.registeredTools.keys()], [
      'spawn_subagent',
      'list_subagents',
      'send_subagent',
      'wait_subagent',
      'stop_subagent',
    ]);

    const leadAgent = { id: 'lead-1', session: { header: { delegationDepth: 0 } }, options: {} };
    const childAgent = { id: 'child-1', session: { header: { delegationDepth: 1 } }, options: {} };

    // Lead sees tools; non-lead child does NOT see tools.
    assert.equal(h.registeredTools.get('spawn_subagent').opts.when({ agent: leadAgent }), true);
    assert.equal(h.registeredTools.get('spawn_subagent').opts.when({ agent: childAgent }), false);

    // Spawn implementer with ds -> flat spec + [implementer · ds] label
    const spawnRes = await h.registeredTools.get('spawn_subagent').def.execute({
      role: 'implementer',
      task: 'Implement helper module cleanly',
      model: 'opencode-go/deepseek-v4.1-flash',
      name: 'impl-a',
    }, { agent: leadAgent });

    assert.equal(spawnRes.name, 'impl-a');
    assert.equal(spawnRes.provider, 'opencode-go');
    assert.equal(spawnRes.model, 'deepseek-v4.1-flash');
    assert.equal(h.activations.length, 1);
    assert.equal(h.activations[0].request, undefined); // Strictly flat spec (0.2.2-rc.5)
    assert.equal(h.activations[0].delivery, 'parent');
    assert.match(h.activations[0].label, /^\[implementer · ds\] Implement helper module/);
    assert.deepEqual(h.activations[0].agentOptions, {
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
    });

    // wait_subagent with block:true resolves when child finishes
    const waited = await h.registeredTools.get('wait_subagent').def.execute({ names: ['impl-a'], block: true }, { agent: leadAgent });
    assert.equal(waited.waited, true);
    assert.equal(waited.timedOut, false);
    assert.equal(waited.members[0].status, 'completed');
    assert.equal(waited.members[0].outputText, 'Done!');

    // Default wait_subagent is a non-blocking snapshot even while the child is active
    const snapshotOnly = await h.registeredTools.get('wait_subagent').def.execute({ names: ['impl-a'] }, { agent: leadAgent });
    assert.equal(snapshotOnly.waited, false);
    assert.equal(snapshotOnly.timedOut, false);
    assert.equal(snapshotOnly.members[0].status, 'completed');

    // list_subagents excludes double-banlist models
    const listed = await h.registeredTools.get('list_subagents').def.execute({ includeModels: true }, { agent: leadAgent });
    const modelProviders = listed.availableModels.map((m) => m.provider);
    assert.equal(modelProviders.includes('lacanien-gpt'), false);
    assert.equal(modelProviders.includes('deepseek-official'), false);

    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Cross-pool bounded Handoff Fallback: Claude->Gemini->ds max 2 switches, text Gemini 0 switches, wait_subagent waits across handoff, stop cancels fallback', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-rt2-'));
  try {
    const startImpl = (spec, ctx) => {
      const def = deferred();
      spec._deferred = def;
      const model = spec.agentOptions?.model;
      setTimeout(async () => {
        if (spec.name === 'chain-test' || spec.name.startsWith('chain-test-r')) {
          if (model === 'claude-opus-5-5') {
            await ctx.emitWaterfall('agent/request-error', {
              agent: { id: spec.childId },
              failure: { code: 'QUOTA', message: 'Claude 5h quota exhausted' },
            }, async () => undefined);
            def.resolve({ stopReason: 'error', diagnostic: 'QUOTA exhausted', output: [] });
          } else if (model === 'gemini-4-neon') {
            await ctx.emitWaterfall('agent/request-error', {
              agent: { id: spec.childId },
              failure: { code: 'RATE_LIMIT', message: 'Gemini rate limited' },
            }, async () => undefined);
            def.resolve({ stopReason: 'error', diagnostic: 'RATE_LIMIT', output: [] });
          } else if (model === 'deepseek-v4.1-flash') {
            def.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Recovered on ds' }] });
          }
        } else if (spec.name === 'writer-gemini') {
          await ctx.emitWaterfall('agent/request-error', {
            agent: { id: spec.childId },
            failure: { code: 'QUOTA', message: 'Gemini quota hit' },
          }, async () => undefined);
          def.resolve({ stopReason: 'error', diagnostic: 'QUOTA', output: [] });
        }
      }, 15);
      return {
        childId: spec.childId,
        name: spec.name,
        result: def.promise,
        dispose: async () => {},
      };
    };

    const h = createMemoryHarness({ dshHome: tmp, startImpl });
    const dispose = await apply(h.ctx, { dshHome: tmp });
    const leadAgent = { id: 'lead-1', session: { header: { delegationDepth: 0 } }, options: {} };

    // 1. Claude -> Gemini -> ds (2 switches, wait_subagent waits transparently across handoffs)
    await h.registeredTools.get('spawn_subagent').def.execute({
      role: 'implementer',
      task: 'Solve hard task',
      model: 'antigravity/claude-opus-5-5',
      effort: 'high',
      name: 'chain-test',
    }, { agent: leadAgent });

    const waitedChain = await h.registeredTools.get('wait_subagent').def.execute({
      names: ['chain-test'],
      timeoutMs: 5000,
      block: true,
    }, { agent: leadAgent });

    assert.equal(waitedChain.timedOut, false);
    const m1 = waitedChain.members[0];
    assert.equal(m1.status, 'completed');
    assert.equal(m1.currentModel, 'opencode-go/deepseek-v4.1-flash');
    assert.equal(m1.routeHistory.length, 2);
    assert.equal(m1.routeHistory[0].from, 'antigravity/claude-opus-5-5');
    assert.equal(m1.routeHistory[0].to, 'antigravity/gemini-4-neon');
    assert.equal(m1.routeHistory[1].from, 'antigravity/gemini-4-neon');
    assert.equal(m1.routeHistory[1].to, 'opencode-go/deepseek-v4.1-flash');
    assert.equal(m1.outputText, 'Recovered on ds');
    assert.match(h.activations[1].label, /^\[接力 · gemini-4-neon\]/);
    assert.match(h.activations[2].label, /^\[接力 · ds\]/);

    // send_subagent routes to latest handoff childId
    const sendRes = await h.registeredTools.get('send_subagent').def.execute({
      name: 'chain-test',
      message: 'Please summarize your diff',
    }, { agent: leadAgent });
    assert.equal(sendRes.childId, m1.childId);

    // 2. Text task starting on Gemini -> 0 fallbacks (never drops to same-pool Gemini or ds)
    const countBeforeWriter = h.activations.length;
    await h.registeredTools.get('spawn_subagent').def.execute({
      role: 'writer',
      task: 'Write README section',
      model: 'antigravity/gemini-4-hydrogen',
      overrideReason: 'test gemini text fallback',
      name: 'writer-gemini',
    }, { agent: leadAgent });

    const waitedWriter = await h.registeredTools.get('wait_subagent').def.execute({
      names: ['writer-gemini'],
      timeoutMs: 5000,
      block: true,
    }, { agent: leadAgent });
    assert.equal(waitedWriter.members[0].status, 'failed');
    assert.equal(waitedWriter.members[0].routeHistory.length, 0);
    assert.equal(h.activations.length, countBeforeWriter + 1);

    // 3. stop_subagent cancels automatic fallback even if error arrives
    const countBeforeStop = h.activations.length;
    await h.registeredTools.get('spawn_subagent').def.execute({
      role: 'implementer',
      task: 'Long task',
      model: 'antigravity/claude-opus-5-5',
      name: 'stop-me',
    }, { agent: leadAgent });

    const stopped = await h.registeredTools.get('stop_subagent').def.execute({ name: 'stop-me' }, { agent: leadAgent });
    assert.equal(stopped.status, 'stopped');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(h.activations.length, countBeforeStop + 1);

    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('wait_subagent is non-blocking by default and only blocks with block:true', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-rt-wait-'));
  try {
    let childDef = null;
    const startImpl = (spec) => {
      childDef = deferred();
      spec._deferred = childDef;
      return {
        childId: spec.childId,
        name: spec.name,
        result: childDef.promise,
        dispose: async () => {},
      };
    };

    const h = createMemoryHarness({ dshHome: tmp, startImpl });
    const dispose = await apply(h.ctx, { dshHome: tmp });
    const leadAgent = { id: 'lead-1', session: { header: { delegationDepth: 0 } }, options: {} };
    const spawnTool = h.registeredTools.get('spawn_subagent').def;
    const waitTool = h.registeredTools.get('wait_subagent').def;

    const res = await spawnTool.execute({
      role: 'explorer',
      task: 'Long-running exploration',
      model: 'opencode-go/deepseek-v4.1-flash',
      name: 'long-task',
    }, { agent: leadAgent });

    // Default: immediate snapshot, no blocking even with a large timeoutMs
    const t0 = Date.now();
    const snapshot = await waitTool.execute({ names: [res.name], timeoutMs: 30000 }, { agent: leadAgent });
    const elapsed = Date.now() - t0;
    assert.equal(snapshot.waited, false);
    assert.equal(snapshot.timedOut, false);
    assert.equal(snapshot.members[0].status, 'active');
    assert.ok(elapsed < 1000, `default wait should return immediately, took ${elapsed}ms`);

    // Explicit block:true still blocks (short timeout for test speed)
    const t1 = Date.now();
    const blocked = await waitTool.execute({ names: [res.name], timeoutMs: 50, block: true }, { agent: leadAgent });
    const blockedElapsed = Date.now() - t1;
    assert.equal(blocked.waited, true);
    assert.equal(blocked.timedOut, true);
    assert.ok(blockedElapsed >= 40 && blockedElapsed < 2000, `blocking wait should honor short timeout, took ${blockedElapsed}ms`);

    childDef.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }] });
    await new Promise((r) => setTimeout(r, 10));
    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('No cumulative maxMembers cap (>32 sequential spawns succeed), while concurrency limits remain enforced', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-rt3-'));
  try {
    const activeDefs = [];
    let holdOpen = false;
    const startImpl = (spec) => {
      const def = deferred();
      spec._deferred = def;
      if (holdOpen) {
        activeDefs.push(def);
      } else {
        def.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] });
      }
      return {
        childId: spec.childId,
        name: spec.name,
        result: def.promise,
        dispose: async () => {},
      };
    };

    const h = createMemoryHarness({ dshHome: tmp, startImpl });
    const dispose = await apply(h.ctx, { dshHome: tmp });
    const leadAgent = { id: 'lead-1', session: { header: { delegationDepth: 0 } }, options: {} };
    const spawnTool = h.registeredTools.get('spawn_subagent').def;
    const waitTool = h.registeredTools.get('wait_subagent').def;

    // 1. Spawn 35 sequential members (> legacy 32 cap) without hitting MAX_MEMBERS_REACHED
    for (let i = 1; i <= 35; i += 1) {
      const res = await spawnTool.execute({
        role: 'explorer',
        task: `Sequential task #${i}`,
        model: 'opencode-go/deepseek-v4.1-flash',
      }, { agent: leadAgent });
      await waitTool.execute({ names: [res.name], timeoutMs: 2000, block: true }, { agent: leadAgent });
    }
    assert.equal(h.activations.length, 35);

    // 2. Concurrency caps remain enforced: maxConcurrentAntigravity=2, maxConcurrentTotal=4
    holdOpen = true;
    await spawnTool.execute({ role: 'explorer', task: 'agy-1', model: 'antigravity/gemini-4-hydrogen', overrideReason: 'vision' }, { agent: leadAgent });
    await spawnTool.execute({ role: 'explorer', task: 'agy-2', model: 'antigravity/gemini-4-hydrogen', overrideReason: 'vision' }, { agent: leadAgent });
    await assert.rejects(
      () => spawnTool.execute({ role: 'explorer', task: 'agy-3', model: 'antigravity/gemini-4-hydrogen', overrideReason: 'vision' }, { agent: leadAgent }),
      /Concurrent Antigravity subagent limit reached \(2\)/,
    );

    await spawnTool.execute({ role: 'explorer', task: 'ds-1', model: 'opencode-go/deepseek-v4.1-flash' }, { agent: leadAgent });
    await spawnTool.execute({ role: 'explorer', task: 'ds-2', model: 'opencode-go/deepseek-v4.1-flash' }, { agent: leadAgent });
    await assert.rejects(
      () => spawnTool.execute({ role: 'explorer', task: 'ds-3', model: 'opencode-go/deepseek-v4.1-flash' }, { agent: leadAgent }),
      /Concurrent subagent limit reached \(4\)/,
    );

    for (const d of activeDefs) {
      d.resolve({ stopReason: 'completed', output: [] });
    }
    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
