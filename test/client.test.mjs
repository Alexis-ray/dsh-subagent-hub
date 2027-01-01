import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('lib/client.js registers settings.section and settings.section.icon and renders all 3 UI sections', () => {
  const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');

  let loaded = null;
  const styleNodes = new Map();

  const fakeDocument = {
    head: {
      appendChild(el) {
        if (el.id) styleNodes.set(el.id, el);
      },
    },
    getElementById(id) {
      return styleNodes.get(id) || null;
    },
    createElement(tag) {
      const attrs = {};
      return {
        tagName: tag.toUpperCase(),
        id: '',
        textContent: '',
        parentNode: {
          removeChild(el) {
            if (el.id) styleNodes.delete(el.id);
          },
        },
        setAttribute(k, v) {
          attrs[k] = v;
        },
      };
    },
  };

  const sandbox = {
    window: {
      location: { origin: 'http://127.0.0.1:3000' },
      __ModuleLoader__: {
        load(entry) {
          loaded = entry;
        },
      },
    },
    document: fakeDocument,
    structuredClone,
    console,
  };

  vm.runInNewContext(code, sandbox);
  assert.ok(loaded);
  assert.equal(loaded.id, 'dsh-subagent-hub');

  const seededState = {
    config: {
      defaultFallbacks: { claude: [{ model: 'antigravity/gemini-4-neon' }], gemini: [{ model: 'opencode-go/deepseek-v4.1-flash' }], deepseek: [] },
      textFallbacks: { claude: [{ model: 'antigravity/gemini-4-neon' }], gemini: [] },
      roles: {
        implementer: { defaultModel: null, defaultEffort: null, selectionPolicy: 'lead-preferred', forbidDs: false, fallbackChain: null },
        writer: { defaultModel: null, defaultEffort: null, selectionPolicy: 'lead-preferred', forbidDs: true, fallbackChain: null },
      },
    },
    roles: [
      { id: 'implementer', title: '统一实现员', mode: 'write', forbidDs: false, valid: true },
      { id: 'writer', title: '统一撰写员', mode: 'write', forbidDs: true, valid: true },
    ],
    availableModels: [
      { provider: 'opencode-go', model: 'deepseek-v4.1-flash', full: 'opencode-go/deepseek-v4.1-flash', pool: 'deepseek', efforts: ['max'], orchestrator: false },
      { provider: 'antigravity', model: 'gemini-4-hydrogen', full: 'antigravity/gemini-4-hydrogen', pool: 'gemini', efforts: ['low', 'medium', 'high', 'xhigh'], orchestrator: false },
      { provider: 'antigravity', model: 'gemini-4-neon', full: 'antigravity/gemini-4-neon', pool: 'gemini', efforts: ['low', 'medium', 'high', 'xhigh'], orchestrator: false },
    ],
    members: [
      {
        name: 'impl-1',
        role: 'implementer',
        taskKind: 'code',
        forbidDs: false,
        leadModel: 'antigravity/claude-opus-5-5',
        currentModel: 'antigravity/gemini-4-neon',
        currentEffort: 'high',
        status: 'completed',
        durationMs: 3200,
        routeHistory: [{ from: 'antigravity/claude-opus-5-5', reason: 'QUOTA', to: 'antigravity/gemini-4-neon' }],
      },
    ],
    history: [],
  };

  let stateIdx = 0;
  let mode = 'initial';
  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props, children };
    },
    useState(init) {
      const idx = stateIdx++;
      if (mode === 'populated') {
        if (idx === 0) return [seededState, () => {}];
        if (idx === 1) return [seededState.config, () => {}];
        if (idx === 2) return [false, () => {}];
      }
      return [typeof init === 'function' ? init() : init, () => {}];
    },
    useCallback(fn) {
      return fn;
    },
    useEffect() {},
  };

  const exports = loaded.factory((spec) => {
    if (spec === 'react') return fakeReact;
    throw new Error(`Unexpected require: ${spec}`);
  });

  assert.deepStrictEqual([...exports.inject], ['slots']);

  const regs = [];
  const cleanups = [];
  const mockCtx = {
    effect(fn) {
      const c = fn();
      if (typeof c === 'function') cleanups.push(c);
    },
    slots: {
      inject(_name, factory) {
        return factory();
      },
      register(opts, comp) {
        regs.push({ opts, comp });
        return () => {
          opts._disposed = true;
        };
      },
    },
  };

  const dispose = exports.apply(mockCtx);
  const sectionReg = regs.find((r) => r.opts.name === 'settings.section');
  const iconReg = regs.find((r) => r.opts.name === 'settings.section.icon');
  assert.ok(sectionReg);
  assert.ok(iconReg);
  assert.equal(sectionReg.opts.id, 'subagent-hub');
  assert.equal(sectionReg.opts.label, '子代理编排');
  assert.equal(iconReg.opts.id, 'subagent-hub');
  assert.equal(styleNodes.has('dsh-subagent-hub-style'), true);

  const iconSvg = iconReg.comp({ size: 16 });
  assert.equal(iconSvg.type, 'svg');
  assert.equal(iconSvg.props.stroke, 'currentColor');

  stateIdx = 0;
  mode = 'populated';
  const rendered = JSON.stringify(sectionReg.comp({}));
  assert.match(rendered, /子代理编排/);
  assert.match(rendered, /lacanien-gpt/);
  assert.match(rendered, /deepseek-official/);
  assert.match(rendered, /impl-1/);
  assert.match(rendered, /QUOTA/);

  // Empty textFallbacks.claude state must show "+ 添加跨池兜底" button
  seededState.config.textFallbacks.claude = [];
  stateIdx = 0;
  mode = 'populated';
  const emptyTree = sectionReg.comp({});
  const findButtons = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) findButtons(item, out);
      return out;
    }
    if (node.type === 'button') out.push(node);
    if (node.children) findButtons(node.children, out);
    return out;
  };
  const addButtons = findButtons(emptyTree).filter((b) => b.children.includes('+ 添加跨池兜底'));
  // Both defaultFallbacks.claude (length 1 < 2) and textFallbacks.claude (length 0) render "+ 添加跨池兜底"
  assert.equal(addButtons.length, 2);

  dispose();
  for (const fn of cleanups) fn();
  assert.equal(sectionReg.opts._disposed, true);
  assert.equal(iconReg.opts._disposed, true);
  assert.equal(styleNodes.has('dsh-subagent-hub-style'), false);
});
