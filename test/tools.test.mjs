import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply, HUB_TOOL_NAMES, PolicyError } from '../lib/index.js';

function createToolsHarness({ dshHome, existingAgents = [] }) {
  const registeredTools = new Map();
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
    emit(event, payload) {
      for (const fn of [...(listeners.get(event) ?? [])]) {
        fn(payload);
      }
    },
    effect(fn) {
      return fn();
    },
    get(key) {
      if (key === 'webServer') return { register: () => () => {} };
      if (key === 'tools') {
        return {
          // Simulate dsh-tools@0.4.0-rc.2: single-arg register(tool), ignoring legacy 2nd arg.
          register(tool) {
            registeredTools.set(tool.name, tool);
            return () => registeredTools.delete(tool.name);
          },
        };
      }
      if (key === 'agents') {
        return { list: () => existingAgents };
      }
      if (key === 'llm') {
        return {
          listProviders: () => [{ name: 'opencode-go' }, { name: 'antigravity' }],
          listModels: async (p) => (p === 'opencode-go'
            ? [{ id: 'deepseek-v4.1-flash' }]
            : [{ id: 'gemini-helium' }, { id: 'gemini-4-neon' }]),
          resolveCallConfig: async (cfg) => cfg,
        };
      }
      if (key === 'subagents') {
        return {
          async startActivation(spec) {
            return {
              childId: spec.childId,
              name: spec.name,
              result: Promise.resolve({
                stopReason: 'completed',
                output: [{ type: 'text', text: 'A'.repeat(700) }],
              }),
              dispose: async () => {},
            };
          },
        };
      }
      return undefined;
    },
  };

  return { ctx, registeredTools };
}

test('list_subagents and wait_subagent output.render include full member details, routeHistory, errors, truncated outputText, roles, and models', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-tools-render-'));
  try {
    const h = createToolsHarness({ dshHome: tmp });
    const dispose = await apply(h.ctx, { dshHome: tmp });

    const listTool = h.registeredTools.get('list_subagents');
    const waitTool = h.registeredTools.get('wait_subagent');

    const longOutput = 'line one summary ' + 'X'.repeat(800);
    const sampleMembers = [
      {
        name: 'exp-1',
        role: 'explorer',
        status: 'completed',
        currentModel: 'opencode-go/deepseek-v4.1-flash',
        currentEffort: 'max',
        durationMs: 4321,
        routeHistory: [
          { from: 'antigravity/gemini-4-neon', reason: 'RATE_LIMIT', to: 'opencode-go/deepseek-v4.1-flash' },
        ],
        outputText: longOutput,
        errorCode: null,
        errorMessage: null,
      },
      {
        name: 'rev-1',
        role: 'reviewer',
        status: 'failed',
        currentModel: 'antigravity/gemini-4-neon',
        currentEffort: 'high',
        durationMs: 1200,
        routeHistory: [],
        outputText: '',
        errorCode: 'QUOTA',
        errorMessage: '5h quota exhausted',
      },
    ];

    const listRendered = listTool.output.render({}, {
      members: sampleMembers,
      roles: [
        { id: 'explorer', title: '统一探索员', mode: 'read-only', forbidDs: false, when: '代码检索', valid: true },
        { id: 'writer', title: '统一撰写员', mode: 'write', forbidDs: true, when: '文档撰写', valid: true },
      ],
      availableModels: [
        { full: 'opencode-go/deepseek-v4.1-flash', pool: 'deepseek', efforts: ['max'], live: true },
        { full: 'antigravity/gemini-pro-orchestrator-carbon', pool: 'gemini', efforts: null, live: false },
      ],
    });
    assert.equal(listRendered.length, 1);
    const listText = listRendered[0].text;
    const listLines = listText.split('\n');
    assert.match(listLines[0], /^subagents: 2 tracked, 2 roles, 2 allowlisted models$/);
    assert.ok(listText.includes('exp-1'));
    assert.ok(listText.includes('explorer'));
    assert.ok(listText.includes('status=completed'));
    assert.ok(listText.includes('opencode-go/deepseek-v4.1-flash @ max'));
    assert.ok(listText.includes('4321ms'));
    assert.ok(listText.includes('antigravity/gemini-4-neon[RATE_LIMIT]->opencode-go/deepseek-v4.1-flash'));
    assert.ok(listText.includes('truncated'));
    assert.ok(listText.includes('rev-1'));
    assert.ok(listText.includes('error=QUOTA: 5h quota exhausted'));
    assert.ok(listText.includes('roles:'));
    assert.ok(listText.includes('writer (write, forbidDs)'));
    assert.ok(listText.includes('availableModels:'));
    assert.ok(listText.includes('antigravity/gemini-pro-orchestrator-carbon [gemini] (no-effort) (catalog)'));

    const waitRendered = waitTool.output.render({}, {
      waited: false,
      timedOut: false,
      members: sampleMembers,
    });
    assert.equal(waitRendered.length, 1);
    const waitText = waitRendered[0].text;
    const waitLines = waitText.split('\n');
    assert.match(waitLines[0], /^wait_subagent waited=false, timedOut=false, count=2（仅状态快照，未阻塞）$/);
    assert.ok(waitText.includes('exp-1'));
    assert.ok(waitText.includes('opencode-go/deepseek-v4.1-flash @ max'));
    assert.ok(waitText.includes('4321ms'));
    assert.ok(waitText.includes('antigravity/gemini-4-neon[RATE_LIMIT]->opencode-go/deepseek-v4.1-flash'));
    assert.ok(waitText.includes('error=QUOTA: 5h quota exhausted'));
    assert.ok(waitText.includes('line one summary'));
    assert.ok(waitText.includes('truncated'));

    dispose();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Lead-only tools stay globally registered for Lead/MCP, are restricted on subagents via agent.ctx.tools.restrict, cleaned up on agent/disposed, and guarded in execute', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-tools-iso-'));
  try {
    const existingRestrictions = [];
    let existingLifted = false;
    const existingChild = {
      id: 'existing-child',
      session: { header: { delegationDepth: 1 } },
      ctx: {
        tools: {
          restrict(filter) {
            existingRestrictions.push(filter);
            return () => { existingLifted = true; };
          },
        },
      },
    };

    const h = createToolsHarness({ dshHome: tmp, existingAgents: [existingChild] });
    const dispose = await apply(h.ctx, { dshHome: tmp });

    // All 5 tools remain registered on root ctx.tools (required for Lead + dsh-agy-link MCP bridge)
    assert.deepEqual([...h.registeredTools.keys()], [...HUB_TOOL_NAMES]);

    // Pre-existing non-Lead agent was restricted immediately
    assert.equal(existingRestrictions.length, 1);
    assert.deepEqual(existingRestrictions[0].deny, [...HUB_TOOL_NAMES]);

    // Lead created -> NOT restricted
    let leadRestricted = false;
    const leadAgent = {
      id: 'lead-0',
      session: { header: { delegationDepth: 0 } },
      ctx: {
        get(k) {
          if (k === 'tools') return { restrict: () => { leadRestricted = true; return () => {}; } };
          return undefined;
        },
      },
    };
    h.ctx.emit('agent/created', { agent: leadAgent });
    assert.equal(leadRestricted, false);

    // Child created -> restricted via agent.ctx.tools.restrict({ deny: HUB_TOOL_NAMES })
    const childRestrictions = [];
    let childLifted = false;
    const childAgent = {
      id: 'child-1',
      session: { header: { delegationDepth: 1 } },
      ctx: {
        get(k) {
          if (k === 'tools') {
            return {
              restrict(filter) {
                childRestrictions.push(filter);
                return () => { childLifted = true; };
              },
            };
          }
          return undefined;
        },
      },
    };
    h.ctx.emit('agent/created', { agent: childAgent });
    assert.equal(childRestrictions.length, 1);
    assert.deepEqual(childRestrictions[0].deny, [...HUB_TOOL_NAMES]);

    // Subagent disposal lifts restriction cleanly without throwing
    h.ctx.emit('agent/disposed', { agent: childAgent });
    assert.equal(childLifted, true);

    // Defense-in-depth: all 5 execute() handlers reject non-Lead callers with PolicyError('LEAD_ONLY')
    for (const toolName of HUB_TOOL_NAMES) {
      const tool = h.registeredTools.get(toolName);
      await assert.rejects(
        () => tool.execute({ role: 'explorer', task: 'x', name: 'x', message: 'hi' }, { agent: childAgent }),
        (err) => err instanceof PolicyError && err.code === 'LEAD_ONLY',
        `${toolName} must reject non-Lead callers`,
      );
    }

    // Plugin dispose cleans up any remaining masks
    dispose();
    assert.equal(existingLifted, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
