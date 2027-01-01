import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cloneDefaultConfig,
  DEFAULT_CONFIG,
  ensureHubInitialized,
  loadConfig,
  saveConfig,
} from '../lib/config.js';
import {
  isOrchestratorModel,
  KNOWN_MODEL_CATALOG,
  loadAgyCatalogModels,
  PolicyError,
  quotaPoolOf,
  resolveSpawnPolicy,
  validateConfig,
} from '../lib/policy.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const writerRole = { id: 'writer', mode: 'write', forbidDs: true, valid: true };
const implementerRole = { id: 'implementer', mode: 'write', forbidDs: false, valid: true };
const brokenRole = { id: 'broken', mode: 'read-only', forbidDs: false, valid: false, errors: ['bad yaml'] };

test('DEFAULT_CONFIG has 6 roles with v0.5.1 routing defaults and enforces allowlist/banlist', () => {
  const roleIds = Object.keys(DEFAULT_CONFIG.roles);
  assert.deepEqual(roleIds, ['explorer', 'implementer', 'verifier', 'reviewer', 'architect', 'writer']);

  assert.deepEqual(DEFAULT_CONFIG.roles.explorer, {
    defaultModel: 'opencode-go/deepseek-v4.1-flash',
    defaultEffort: 'max',
    selectionPolicy: 'role-default-fallback',
    forbidDs: false,
    fallbackChain: null,
  });
  assert.deepEqual(DEFAULT_CONFIG.roles.verifier, {
    defaultModel: 'opencode-go/deepseek-v4.1-flash',
    defaultEffort: 'max',
    selectionPolicy: 'role-default-fallback',
    forbidDs: false,
    fallbackChain: null,
  });
  assert.deepEqual(DEFAULT_CONFIG.roles.reviewer, {
    defaultModel: 'antigravity/claude-sonnet-5-5',
    defaultEffort: 'high',
    selectionPolicy: 'role-default-fallback',
    forbidDs: false,
    fallbackChain: null,
  });
  assert.deepEqual(DEFAULT_CONFIG.roles.writer, {
    defaultModel: 'antigravity/gemini-helium',
    defaultEffort: 'high',
    selectionPolicy: 'role-default-fallback',
    forbidDs: true,
    fallbackChain: null,
  });
  assert.deepEqual(DEFAULT_CONFIG.roles.implementer, {
    defaultModel: null,
    defaultEffort: null,
    selectionPolicy: 'lead-preferred',
    forbidDs: false,
    fallbackChain: null,
  });
  assert.deepEqual(DEFAULT_CONFIG.roles.architect, {
    defaultModel: null,
    defaultEffort: null,
    selectionPolicy: 'lead-preferred',
    forbidDs: true,
    fallbackChain: null,
  });

  assert.deepEqual(DEFAULT_CONFIG.allowedProviders, ['opencode-go', 'antigravity']);
  assert.deepEqual(DEFAULT_CONFIG.forbiddenProviders, ['deepseek-official', 'lacanien-gpt']);
  assert.deepEqual(DEFAULT_CONFIG.limits, { maxConcurrentTotal: 4, maxConcurrentAntigravity: 2 });
  assert.ok(validateConfig(cloneDefaultConfig()));

  // Legacy maxMembers in old configs is ignored without error and stripped from normalized limits
  const legacyCfg = cloneDefaultConfig();
  legacyCfg.limits.maxMembers = 999;
  const normalizedLegacy = validateConfig(legacyCfg);
  assert.deepEqual(normalizedLegacy.limits, { maxConcurrentTotal: 4, maxConcurrentAntigravity: 2 });
  assert.equal('maxMembers' in normalizedLegacy.limits, false);

  // Concurrency bounds remain enforced
  const badTotal = cloneDefaultConfig();
  badTotal.limits.maxConcurrentTotal = 0;
  assert.throws(() => validateConfig(badTotal), (e) => e.code === 'INVALID_CONFIG');

  const badAgy = cloneDefaultConfig();
  badAgy.limits.maxConcurrentAntigravity = 17;
  assert.throws(() => validateConfig(badAgy), (e) => e.code === 'INVALID_CONFIG');
});

test('quotaPoolOf and isOrchestratorModel classify providers and orchestrator variants accurately', () => {
  assert.equal(quotaPoolOf('opencode-go', 'deepseek-v4.1-flash'), 'deepseek');
  assert.equal(quotaPoolOf('antigravity', 'gemini-helium'), 'gemini');
  assert.equal(quotaPoolOf('antigravity', 'gemini-4-neon'), 'gemini');
  assert.equal(quotaPoolOf('antigravity', 'gemini-pro-orchestrator-neon'), 'gemini');
  assert.equal(quotaPoolOf('antigravity', 'claude-opus-5-5'), 'claude');
  assert.equal(quotaPoolOf('lacanien-gpt', 'gpt-6.2-astra'), 'unknown');

  assert.equal(isOrchestratorModel('gemini-pro-orchestrator'), true);
  assert.equal(isOrchestratorModel('gemini-pro-orchestrator-neon'), true);
  assert.equal(isOrchestratorModel('gemini-pro-orchestrator-carbon'), true);
  assert.equal(isOrchestratorModel('gemini-helium'), false);
  assert.equal(isOrchestratorModel('gemini-4-neon'), false);
});

test('KNOWN_MODEL_CATALOG aligns orchestrator variants with dsh-agy-link (carbon replaces argon) and prioritizes gemini-helium ahead of legacy gemini-4-hydrogen', () => {
  const heliumIdx = KNOWN_MODEL_CATALOG.findIndex((m) => m.full === 'antigravity/gemini-helium');
  const hydrogenIdx = KNOWN_MODEL_CATALOG.findIndex((m) => m.full === 'antigravity/gemini-4-hydrogen');
  assert.ok(heliumIdx >= 0, 'antigravity/gemini-helium must exist in KNOWN_MODEL_CATALOG');
  assert.ok(hydrogenIdx >= 0, 'antigravity/gemini-4-hydrogen must be preserved for compatibility');
  assert.ok(heliumIdx < hydrogenIdx, 'gemini-helium must precede gemini-4-hydrogen in KNOWN_MODEL_CATALOG');

  assert.equal(KNOWN_MODEL_CATALOG.some((m) => m.full === 'antigravity/gemini-pro-orchestrator-argon'), false);
  assert.equal(KNOWN_MODEL_CATALOG.some((m) => m.full === 'antigravity/gemini-pro-orchestrator-carbon'), true);
  assert.equal(KNOWN_MODEL_CATALOG.some((m) => m.full === 'antigravity/gemini-pro-orchestrator-neon'), true);
  assert.equal(KNOWN_MODEL_CATALOG.some((m) => m.full === 'antigravity/gemini-pro-orchestrator'), true);

  const helium = KNOWN_MODEL_CATALOG[heliumIdx];
  assert.equal(helium.provider, 'antigravity');
  assert.equal(helium.model, 'gemini-helium');
  assert.equal(helium.displayName, 'Gemini Helium');
  assert.equal(helium.pool, 'gemini');
  assert.deepEqual(helium.efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(helium.defaultEffort, 'high');
  assert.equal(helium.orchestrator, false);
});

test('resolveSpawnPolicy enforces double banlist, text-forbid-ds, no same-pool fallback, and orchestrator effort ban', async () => {
  const config = cloneDefaultConfig();

  // 1. Double banlist hard rejections
  for (const forbidden of ['deepseek-official/deepseek-flash', 'lacanien-gpt/gpt-6.2-astra', 'lacanien-gpt/gpt-6.2-sol']) {
    await assert.rejects(
      () => resolveSpawnPolicy({ role: implementerRole, request: { model: forbidden }, config }),
      (err) => err instanceof PolicyError && err.code === 'FORBIDDEN_PROVIDER',
    );
  }

  // Banlist inside fallbackChain
  await assert.rejects(
    () => resolveSpawnPolicy({
      role: implementerRole,
      request: {
        model: 'antigravity/gemini-4-neon',
        fallbackChain: ['lacanien-gpt/gpt-6.2-astra'],
      },
      config,
    }),
    (err) => err instanceof PolicyError && err.code === 'FORBIDDEN_PROVIDER',
  );

  // Unknown provider outside allowlist
  await assert.rejects(
    () => resolveSpawnPolicy({ role: implementerRole, request: { model: 'openai/gpt-5' }, config }),
    (err) => err instanceof PolicyError && err.code === 'PROVIDER_NOT_ALLOWED',
  );

  // 2. Text writing forbidDs guard (role-level and taskKind-level)
  await assert.rejects(
    () => resolveSpawnPolicy({
      role: writerRole,
      request: { model: 'opencode-go/deepseek-v4.1-flash', overrideReason: 'test forbidDs' },
      config,
    }),
    (err) => err instanceof PolicyError
      && err.code === 'DS_FORBIDDEN_FOR_TEXT'
      && err.message.includes('use at least antigravity/gemini-helium'),
  );

  await assert.rejects(
    () => resolveSpawnPolicy({
      role: implementerRole,
      request: { model: 'opencode-go/deepseek-v4.1-flash', taskKind: 'text' },
      config,
    }),
    (err) => err instanceof PolicyError
      && err.code === 'DS_FORBIDDEN_FOR_TEXT'
      && err.message.includes('use at least antigravity/gemini-helium'),
  );

  // Writer defaults to Gemini Helium @ high with empty fallbackChain [] (0 switches)
  const writerHelium = await resolveSpawnPolicy({
    role: writerRole,
    request: {},
    config,
  });
  assert.equal(writerHelium.fullModel, 'antigravity/gemini-helium');
  assert.equal(writerHelium.pool, 'gemini');
  assert.equal(writerHelium.effort, 'high');
  assert.equal(writerHelium.forbidDs, true);
  assert.deepEqual(writerHelium.fallbackChain, []);

  // Writer starting on legacy Gemini 4 Hydrogen (via overrideReason) -> still allowed for compatibility, empty fallbackChain []
  const writerGemini = await resolveSpawnPolicy({
    role: writerRole,
    request: { model: 'antigravity/gemini-4-hydrogen', effort: 'medium', overrideReason: 'legacy compat' },
    config,
  });
  assert.equal(writerGemini.fullModel, 'antigravity/gemini-4-hydrogen');
  assert.equal(writerGemini.forbidDs, true);
  assert.deepEqual(writerGemini.fallbackChain, []);

  // Writer starting on Claude (via overrideReason) -> Gemini only (1 switch, never ds)
  const writerClaude = await resolveSpawnPolicy({
    role: writerRole,
    request: { model: 'antigravity/claude-opus-5-5', effort: 'high', overrideReason: 'high-stakes doc' },
    config,
  });
  assert.deepEqual(writerClaude.fallbackChain.map((c) => c.full), ['antigravity/gemini-4-neon']);

  // v0.5.1 routing defaults: explorer & verifier default to ds without wasting neon; reviewer defaults to claude-sonnet-5-5 (high) and falls back to gemini-4-neon when Claude quota is exhausted
  const explorerDefault = await resolveSpawnPolicy({
    role: { id: 'explorer', mode: 'read-only', forbidDs: false, valid: true },
    request: { model: 'antigravity/gemini-4-neon' }, // ignored without overrideReason
    config,
  });
  assert.equal(explorerDefault.fullModel, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(explorerDefault.effort, 'max');

  const explorerVision = await resolveSpawnPolicy({
    role: { id: 'explorer', mode: 'read-only', forbidDs: false, valid: true },
    request: { model: 'antigravity/gemini-helium', overrideReason: 'multimodal PDF screenshots' },
    config,
  });
  assert.equal(explorerVision.fullModel, 'antigravity/gemini-helium');

  const reviewerDefault = await resolveSpawnPolicy({
    role: { id: 'reviewer', mode: 'read-only', forbidDs: false, valid: true },
    request: { model: 'antigravity/gemini-4-neon' }, // ignored without overrideReason
    config,
  });
  assert.equal(reviewerDefault.fullModel, 'antigravity/claude-sonnet-5-5');
  assert.equal(reviewerDefault.effort, 'high');
  assert.deepEqual(reviewerDefault.fallbackChain.map((c) => c.full), [
    'antigravity/gemini-4-neon',
    'opencode-go/deepseek-v4.1-flash',
  ]);

  // Reviewer may downgrade to gemini-4-neon with overrideReason (low-risk review)
  const reviewerGemini = await resolveSpawnPolicy({
    role: { id: 'reviewer', mode: 'read-only', forbidDs: false, valid: true },
    request: { model: 'antigravity/gemini-4-neon', overrideReason: 'low-risk review' },
    config,
  });
  assert.equal(reviewerGemini.fullModel, 'antigravity/gemini-4-neon');
  assert.equal(reviewerGemini.effort, 'high');
  assert.deepEqual(reviewerGemini.fallbackChain.map((c) => c.full), ['opencode-go/deepseek-v4.1-flash']);

  // Code starting on Claude -> Gemini -> ds (2 switches)
  const codeClaude = await resolveSpawnPolicy({
    role: implementerRole,
    request: { model: 'antigravity/claude-sonnet-5-5' },
    config,
  });
  assert.deepEqual(codeClaude.fallbackChain.map((c) => c.full), [
    'antigravity/gemini-4-neon',
    'opencode-go/deepseek-v4.1-flash',
  ]);

  // 3. Same-pool fallback hard rejection
  await assert.rejects(
    () => resolveSpawnPolicy({
      role: implementerRole,
      request: {
        model: 'antigravity/gemini-4-neon',
        fallbackChain: ['antigravity/gemini-helium'],
      },
      config,
    }),
    (err) => err instanceof PolicyError && err.code === 'SAME_POOL_FALLBACK',
  );

  await assert.rejects(
    () => resolveSpawnPolicy({
      role: implementerRole,
      request: {
        model: 'antigravity/gemini-4-neon',
        fallbackChain: ['antigravity/gemini-4-hydrogen'],
      },
      config,
    }),
    (err) => err instanceof PolicyError && err.code === 'SAME_POOL_FALLBACK',
  );

  await assert.rejects(
    () => resolveSpawnPolicy({
      role: implementerRole,
      request: {
        model: 'antigravity/claude-opus-5-5',
        fallbackChain: ['antigravity/claude-sonnet-5-5'],
      },
      config,
    }),
    (err) => err instanceof PolicyError && err.code === 'SAME_POOL_FALLBACK',
  );

  // Wrong progression order (deepseek -> gemini)
  await assert.rejects(
    () => resolveSpawnPolicy({
      role: implementerRole,
      request: {
        model: 'opencode-go/deepseek-v4.1-flash',
        fallbackChain: ['antigravity/gemini-4-neon'],
      },
      config,
    }),
    (err) => err instanceof PolicyError && err.code === 'INVALID_FALLBACK_CHAIN',
  );

  // 4. Orchestrator effort guard
  await assert.rejects(
    () => resolveSpawnPolicy({
      role: implementerRole,
      request: { model: 'antigravity/gemini-pro-orchestrator-neon', effort: 'high' },
      config,
    }),
    (err) => err instanceof PolicyError && err.code === 'EFFORT_NOT_SUPPORTED',
  );

  const orchOk = await resolveSpawnPolicy({
    role: implementerRole,
    request: { model: 'antigravity/gemini-pro-orchestrator-neon' },
    config,
  });
  assert.equal(orchOk.effort, undefined);

  // 5. Missing model & invalid/missing role
  await assert.rejects(
    () => resolveSpawnPolicy({ role: implementerRole, request: {}, config }),
    (err) => err instanceof PolicyError && err.code === 'MODEL_REQUIRED',
  );
  await assert.rejects(
    () => resolveSpawnPolicy({ role: null, request: { role: 'ghost', model: 'opencode-go/deepseek-v4.1-flash' }, config }),
    (err) => err instanceof PolicyError && err.code === 'ROLE_NOT_FOUND',
  );
  await assert.rejects(
    () => resolveSpawnPolicy({ role: brokenRole, request: { model: 'opencode-go/deepseek-v4.1-flash' }, config }),
    (err) => err instanceof PolicyError && err.code === 'ROLE_INVALID',
  );
});

test('selectionPolicy arbitration and llm.resolveCallConfig preflight behave deterministically', async () => {
  const lockedConfig = cloneDefaultConfig();
  lockedConfig.roles.implementer = {
    defaultModel: 'opencode-go/deepseek-v4.1-flash',
    defaultEffort: 'max',
    selectionPolicy: 'locked',
    forbidDs: false,
    fallbackChain: null,
  };

  const lockedResolved = await resolveSpawnPolicy({
    role: implementerRole,
    request: { model: 'antigravity/gemini-4-neon', effort: 'low' },
    config: lockedConfig,
  });
  assert.equal(lockedResolved.fullModel, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(lockedResolved.effort, 'max');

  const fallbackConfig = cloneDefaultConfig();
  fallbackConfig.roles.implementer = {
    defaultModel: 'opencode-go/deepseek-v4.1-flash',
    defaultEffort: 'max',
    selectionPolicy: 'role-default-fallback',
    forbidDs: false,
    fallbackChain: null,
  };

  // Without overrideReason -> stays on role default
  const noOverride = await resolveSpawnPolicy({
    role: implementerRole,
    request: { model: 'antigravity/gemini-4-neon' },
    config: fallbackConfig,
  });
  assert.equal(noOverride.fullModel, 'opencode-go/deepseek-v4.1-flash');

  // With overrideReason -> uses Lead choice
  const withOverride = await resolveSpawnPolicy({
    role: implementerRole,
    request: { model: 'antigravity/gemini-4-neon', overrideReason: 'complex refactor' },
    config: fallbackConfig,
  });
  assert.equal(withOverride.fullModel, 'antigravity/gemini-4-neon');

  // Preflight unavailable model
  const mockLlm = {
    async resolveCallConfig(cfg) {
      if (cfg.model === 'gemini-4-neon') {
        throw new Error('model not found');
      }
      return cfg;
    },
  };
  await assert.rejects(
    () => resolveSpawnPolicy({
      role: implementerRole,
      request: { model: 'antigravity/gemini-4-neon' },
      config: cloneDefaultConfig(),
      llm: mockLlm,
    }),
    (err) => err instanceof PolicyError && err.code === 'MODEL_UNAVAILABLE',
  );
});

test('validateConfig rejects tampered configs and ensureHubInitialized/saveConfig preserve UTF-8 without BOM', async () => {
  const badConfig1 = cloneDefaultConfig();
  badConfig1.roles.writer.defaultModel = 'opencode-go/deepseek-v4.1-flash';
  assert.throws(() => validateConfig(badConfig1), (e) => e.code === 'DS_FORBIDDEN_FOR_TEXT');

  const badConfig2 = cloneDefaultConfig();
  badConfig2.defaultFallbacks.gemini = [{ model: 'antigravity/gemini-4-hydrogen' }];
  assert.throws(() => validateConfig(badConfig2), (e) => e.code === 'SAME_POOL_FALLBACK');

  const badConfig3 = cloneDefaultConfig();
  badConfig3.forbiddenProviders = ['deepseek-official'];
  assert.throws(() => validateConfig(badConfig3), (e) => e.code === 'FORBIDDEN_PROVIDER');

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-cfg-'));
  try {
    const init1 = await ensureHubInitialized({ dshHome: tmp });
    assert.equal(init1.createdConfig, true);
    assert.equal(init1.copiedRoles.length, 6);

    const cfgBuf = readFileSync(init1.configPath);
    assert.equal(cfgBuf[0] === 0xEF && cfgBuf[1] === 0xBB && cfgBuf[2] === 0xBF, false);

    // Customizing a role file must not be overwritten on subsequent initialization
    const writerPath = path.join(init1.rolesDir, 'writer.md');
    writeFileSync(writerPath, readFileSync(writerPath, 'utf8') + '\n<!-- custom -->\n', 'utf8');
    const init2 = await ensureHubInitialized({ dshHome: tmp });
    assert.equal(init2.createdConfig, false);
    assert.equal(init2.copiedRoles.length, 0);
    assert.match(readFileSync(writerPath, 'utf8'), /<!-- custom -->/);

    const nextCfg = await loadConfig({ dshHome: tmp });
    nextCfg.limits.maxConcurrentTotal = 3;
    const saved = await saveConfig({ config: nextCfg, dshHome: tmp });
    assert.equal(saved.limits.maxConcurrentTotal, 3);
    assert.equal((await loadConfig({ dshHome: tmp })).limits.maxConcurrentTotal, 3);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('loadAgyCatalogModels dynamically discovers new Antigravity models and enforces orchestrator effort ban', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-cat-'));
  try {
    assert.deepEqual(await loadAgyCatalogModels(tmp), []);

    mkdirSync(path.join(tmp, 'agy-link'), { recursive: true });
    writeFileSync(
      path.join(tmp, 'agy-link', 'model-catalog.json'),
      JSON.stringify({
        version: 1,
        current: {
          models: [
            { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
            { id: 'gemini-5-helium', name: 'Gemini 5 Helium', efforts: ['low', 'high'] },
            { id: 'claude-sonnet-6', name: 'Claude Sonnet 6', efforts: ['low', 'medium', 'high'] },
            { id: 'gemini-pro-orchestrator-next', name: 'Orchestrator Next', efforts: null },
            { id: 'unknown-vendor-model', name: 'Unknown', efforts: ['low'] },
          ],
        },
      }),
      'utf8',
    );

    const discovered = await loadAgyCatalogModels(tmp);
    assert.equal(discovered.length, 4);
    const helium = discovered.find((m) => m.full === 'antigravity/gemini-5-helium');
    assert.equal(helium?.pool, 'gemini');
    assert.deepEqual(helium?.efforts, ['low', 'high']);
    assert.equal(helium?.live, true);

    const claude6 = discovered.find((m) => m.full === 'antigravity/claude-sonnet-6');
    assert.equal(claude6?.pool, 'claude');

    const orchNext = discovered.find((m) => m.full === 'antigravity/gemini-pro-orchestrator-next');
    assert.equal(orchNext?.orchestrator, true);
    assert.equal(orchNext?.efforts, null);
    assert.equal(orchNext?.defaultEffort, null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
