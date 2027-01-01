import fs from 'node:fs/promises';
import path from 'node:path';
import { parseModelRef, resolveDshHome } from './utils.js';

export const HARD_ALLOWED_PROVIDERS = Object.freeze(['opencode-go', 'antigravity']);
export const HARD_FORBIDDEN_PROVIDERS = Object.freeze(['deepseek-official', 'lacanien-gpt']);

export const POOL_ORDER = Object.freeze(['claude', 'gemini', 'deepseek']);
const POOL_RANK = new Map([
  ['claude', 0],
  ['gemini', 1],
  ['deepseek', 2],
]);

export const SELECTION_POLICIES = new Set(['lead-preferred', 'locked', 'role-default-fallback']);

export const KNOWN_MODEL_CATALOG = Object.freeze([
  {
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    full: 'opencode-go/deepseek-v4.1-flash',
    displayName: 'DeepSeek V4.1 Flash',
    pool: 'deepseek',
    efforts: ['max'],
    defaultEffort: 'max',
    orchestrator: false,
    note: '低成本快速代码检索/批量任务（文本编写任务禁止使用）',
  },
  {
    provider: 'antigravity',
    model: 'gemini-helium',
    full: 'antigravity/gemini-helium',
    displayName: 'Gemini Helium',
    pool: 'gemini',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    orchestrator: false,
    note: '轻量/常规文本编写、文档与多模态看图起步主力（Gemini 4 Hydrogen 上位替代）',
  },
  {
    provider: 'antigravity',
    model: 'gemini-4-hydrogen',
    full: 'antigravity/gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    pool: 'gemini',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    orchestrator: false,
    note: '轻量文本编写与多模态看图旧版兼容模型（优先使用 Gemini Helium）',
  },
  {
    provider: 'antigravity',
    model: 'gemini-4-neon',
    full: 'antigravity/gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    pool: 'gemini',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    orchestrator: false,
    note: '复杂编码、架构设计、疑难重构与高质量长文主力',
  },
  {
    provider: 'antigravity',
    model: 'gemini-4-carbon',
    full: 'antigravity/gemini-4-carbon',
    displayName: 'Gemini 4 Carbon',
    pool: 'gemini',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
    orchestrator: false,
    note: '极少数深度疑难问题备用',
  },
  {
    provider: 'antigravity',
    model: 'gemini-pro-orchestrator-neon',
    full: 'antigravity/gemini-pro-orchestrator-neon',
    displayName: 'Gemini Pro Orchestrator (Neon)',
    pool: 'gemini',
    efforts: null,
    defaultEffort: null,
    orchestrator: true,
    note: '仅极复杂且需内部二次拆解任务选用，禁传 effort',
  },
  {
    provider: 'antigravity',
    model: 'gemini-pro-orchestrator',
    full: 'antigravity/gemini-pro-orchestrator',
    displayName: 'Gemini Pro Orchestrator',
    pool: 'gemini',
    efforts: null,
    defaultEffort: null,
    orchestrator: true,
    note: '仅极复杂且需内部二次拆解任务选用，禁传 effort',
  },
  {
    provider: 'antigravity',
    model: 'gemini-pro-orchestrator-carbon',
    full: 'antigravity/gemini-pro-orchestrator-carbon',
    displayName: 'Gemini Pro Orchestrator (Carbon)',
    pool: 'gemini',
    efforts: null,
    defaultEffort: null,
    orchestrator: true,
    note: '仅极复杂且需内部二次拆解任务选用，禁传 effort',
  },
  {
    provider: 'antigravity',
    model: 'claude-sonnet-5-5',
    full: 'antigravity/claude-sonnet-5-5',
    displayName: 'Claude Sonnet 5.5',
    pool: 'claude',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    orchestrator: false,
    note: '第三族异构交叉复核（审慎使用）',
  },
  {
    provider: 'antigravity',
    model: 'claude-opus-5-5',
    full: 'antigravity/claude-opus-5-5',
    displayName: 'Claude Opus 5.5',
    pool: 'claude',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
    orchestrator: false,
    note: '高风险关键架构/代码审查（审慎使用）',
  },
]);

/**
 * Dynamically read Antigravity models discovered by dsh-agy-link from
 * `<dshHome>/agy-link/model-catalog.json`, merging metadata with KNOWN_MODEL_CATALOG
 * while strictly enforcing quota pool classification and orchestrator guardrails.
 *
 * @param {string} [dshHome]
 */
export async function loadAgyCatalogModels(dshHome) {
  const home = resolveDshHome(dshHome);
  const catalogPath = path.join(home, 'agy-link', 'model-catalog.json');
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(catalogPath, 'utf8'));
  } catch {
    return [];
  }

  const knownByFull = new Map(KNOWN_MODEL_CATALOG.map((m) => [m.full, m]));
  const rawModels = [];
  if (Array.isArray(raw?.current?.models)) {
    rawModels.push(...raw.current.models);
  }
  if (raw?.accounts && typeof raw.accounts === 'object') {
    for (const acc of Object.values(raw.accounts)) {
      if (Array.isArray(acc?.models)) rawModels.push(...acc.models);
    }
  }

  const out = new Map();
  for (const item of rawModels) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id) continue;
    const pool = quotaPoolOf('antigravity', id);
    if (pool === 'unknown') continue;
    const full = `antigravity/${id}`;
    if (out.has(full)) continue;
    const known = knownByFull.get(full);
    const orch = isOrchestratorModel(id);
    const efforts = orch
      ? null
      : (Array.isArray(item.efforts) && item.efforts.length > 0 ? [...item.efforts] : (known?.efforts ?? null));
    out.set(full, {
      provider: 'antigravity',
      model: id,
      full,
      displayName: (typeof item.name === 'string' && item.name.trim()) || known?.displayName || id,
      pool,
      efforts,
      defaultEffort: orch ? null : (known?.defaultEffort ?? (efforts?.includes('high') ? 'high' : (efforts?.[0] ?? null))),
      orchestrator: orch,
      note: known?.note || '由 dsh-agy-link 动态发现',
      live: true,
    });
  }
  return [...out.values()];
}

/**
 * Deterministic policy enforcement error with stable error code.
 */
export class PolicyError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'PolicyError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Classify a (provider, model) pair into its quota pool.
 * @param {string} provider
 * @param {string} model
 * @returns {'deepseek' | 'claude' | 'gemini' | 'unknown'}
 */
export function quotaPoolOf(provider, model) {
  if (provider === 'opencode-go') return 'deepseek';
  if (provider === 'antigravity') {
    const m = String(model || '').trim().toLowerCase();
    if (m.startsWith('claude-')) return 'claude';
    if (m.startsWith('gemini-')) return 'gemini';
  }
  return 'unknown';
}

/**
 * Whether a model is an Antigravity orchestrator variant (which accepts no reasoningEffort).
 * @param {string} model
 * @returns {boolean}
 */
export function isOrchestratorModel(model) {
  return /^gemini-pro-orchestrator(?:$|-)/i.test(String(model || '').trim());
}

/**
 * Check whether a provider is allowed for subagents under both hard and config guardrails.
 * @param {string} provider
 * @param {any} [config]
 * @returns {{ allowed: true } | { allowed: false, code: string, message: string }}
 */
export function checkProviderAllowed(provider, config) {
  const p = String(provider || '').trim();
  const forbiddenSet = new Set([
    ...HARD_FORBIDDEN_PROVIDERS,
    ...(Array.isArray(config?.forbiddenProviders) ? config.forbiddenProviders : []),
  ]);
  if (forbiddenSet.has(p)) {
    return {
      allowed: false,
      code: 'FORBIDDEN_PROVIDER',
      message: `Provider "${p}" is strictly forbidden in subagent and fallback routes`,
    };
  }
  const configuredAllow = Array.isArray(config?.allowedProviders)
    ? config.allowedProviders
    : HARD_ALLOWED_PROVIDERS;
  if (!HARD_ALLOWED_PROVIDERS.includes(p) || !configuredAllow.includes(p)) {
    return {
      allowed: false,
      code: 'PROVIDER_NOT_ALLOWED',
      message: `Provider "${p}" is not in the subagent allowlist (${HARD_ALLOWED_PROVIDERS.join(', ')})`,
    };
  }
  return { allowed: true };
}

function validateModelSpec({ provider, model, effort, config, isText, contextLabel }) {
  const provCheck = checkProviderAllowed(provider, config);
  if (!provCheck.allowed) {
    throw new PolicyError(provCheck.code, `${provCheck.message} [${contextLabel}]`, {
      provider,
      model,
      contextLabel,
    });
  }

  const pool = quotaPoolOf(provider, model);
  if (pool === 'unknown') {
    throw new PolicyError(
      'PROVIDER_NOT_ALLOWED',
      `Model "${provider}/${model}" does not belong to a known allowed quota pool [${contextLabel}]`,
      { provider, model, contextLabel },
    );
  }

  if (isText && pool === 'deepseek') {
    throw new PolicyError(
      'DS_FORBIDDEN_FOR_TEXT',
      `Text-writing tasks/roles forbid opencode-go (deepseek); use at least antigravity/gemini-helium [${contextLabel}]`,
      { provider, model, pool, contextLabel },
    );
  }

  const trimmedEffort = effort === undefined || effort === null ? '' : String(effort).trim();
  if (isOrchestratorModel(model) && trimmedEffort !== '') {
    throw new PolicyError(
      'EFFORT_NOT_SUPPORTED',
      `Model "${model}" does not support reasoningEffort (got "${trimmedEffort}") [${contextLabel}]`,
      { provider, model, effort: trimmedEffort, contextLabel },
    );
  }

  return {
    provider,
    model,
    full: `${provider}/${model}`,
    pool,
    effort: isOrchestratorModel(model) || trimmedEffort === '' ? undefined : trimmedEffort,
  };
}

/**
 * Normalize a single fallback item from string or { model, effort? } / { provider, model, effort? }.
 * @param {unknown} item
 */
export function normalizeFallbackItem(item) {
  if (typeof item === 'string') {
    const parsed = parseModelRef(item);
    if (!parsed) {
      throw new PolicyError('INVALID_FALLBACK_CHAIN', `Invalid fallback model reference: ${JSON.stringify(item)}`);
    }
    return { ...parsed, effort: undefined };
  }
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const parsed = item.provider && item.model
      ? parseModelRef({ provider: item.provider, model: item.model })
      : parseModelRef(item.model);
    if (!parsed) {
      throw new PolicyError('INVALID_FALLBACK_CHAIN', `Invalid fallback entry: ${JSON.stringify(item)}`);
    }
    const effort = item.effort === undefined || item.effort === null ? undefined : String(item.effort).trim() || undefined;
    return { ...parsed, effort };
  }
  throw new PolicyError('INVALID_FALLBACK_CHAIN', `Unsupported fallback entry type: ${typeof item}`);
}

/**
 * Validate a fallback chain against allowlist, forbid-ds, no-same-pool, and claude->gemini->deepseek ordering.
 */
export function validateFallbackChain({ primaryPool, chain, config, isText, contextLabel }) {
  if (!Array.isArray(chain)) {
    throw new PolicyError('INVALID_FALLBACK_CHAIN', `fallbackChain must be an array [${contextLabel}]`);
  }

  const seenPools = new Set();
  let prevRank = -1;
  if (primaryPool) {
    seenPools.add(primaryPool);
    prevRank = POOL_RANK.get(primaryPool) ?? -1;
  }

  const normalized = [];
  for (let i = 0; i < chain.length; i += 1) {
    const entry = normalizeFallbackItem(chain[i]);
    const validated = validateModelSpec({
      provider: entry.provider,
      model: entry.model,
      effort: entry.effort,
      config,
      isText,
      contextLabel: `${contextLabel}[${i}]`,
    });

    if (seenPools.has(validated.pool)) {
      throw new PolicyError(
        'SAME_POOL_FALLBACK',
        `Same-pool fallback is strictly forbidden: pool "${validated.pool}" already used by ${primaryPool === validated.pool ? 'primary model' : 'an earlier fallback'} (${validated.full}) [${contextLabel}]`,
        { pool: validated.pool, candidate: validated.full, primaryPool, contextLabel },
      );
    }

    const rank = POOL_RANK.get(validated.pool);
    if (rank === undefined || rank <= prevRank) {
      throw new PolicyError(
        'INVALID_FALLBACK_CHAIN',
        `Cross-pool fallback must follow claude -> gemini -> deepseek; cannot transition to "${validated.pool}" (${validated.full}) [${contextLabel}]`,
        { pool: validated.pool, prevRank, candidate: validated.full, contextLabel },
      );
    }

    seenPools.add(validated.pool);
    prevRank = rank;
    normalized.push({
      provider: validated.provider,
      model: validated.model,
      full: validated.full,
      pool: validated.pool,
      ...(validated.effort ? { effort: validated.effort } : {}),
    });
  }

  return normalized;
}

/**
 * Validate and normalize an entire config.json document before saving or applying.
 * Rejects any forbidden provider, same-pool fallback, text-role ds assignment, or orchestrator effort.
 * @param {any} rawConfig
 */
export function validateConfig(rawConfig) {
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    throw new PolicyError('INVALID_CONFIG', 'Config root must be a plain object');
  }

  const allowedProviders = Array.isArray(rawConfig.allowedProviders)
    ? [...new Set(rawConfig.allowedProviders.map((p) => String(p).trim()).filter(Boolean))]
    : [...HARD_ALLOWED_PROVIDERS];
  if (allowedProviders.length === 0) {
    throw new PolicyError('PROVIDER_NOT_ALLOWED', 'allowedProviders cannot be empty');
  }
  for (const p of allowedProviders) {
    if (HARD_FORBIDDEN_PROVIDERS.includes(p)) {
      throw new PolicyError('FORBIDDEN_PROVIDER', `Forbidden provider "${p}" cannot be placed in allowedProviders`);
    }
    if (!HARD_ALLOWED_PROVIDERS.includes(p)) {
      throw new PolicyError('PROVIDER_NOT_ALLOWED', `Provider "${p}" is outside the supported subagent allowlist`);
    }
  }

  const forbiddenProviders = Array.isArray(rawConfig.forbiddenProviders)
    ? [...new Set(rawConfig.forbiddenProviders.map((p) => String(p).trim()).filter(Boolean))]
    : [...HARD_FORBIDDEN_PROVIDERS];
  for (const reqForbidden of HARD_FORBIDDEN_PROVIDERS) {
    if (!forbiddenProviders.includes(reqForbidden)) {
      throw new PolicyError('FORBIDDEN_PROVIDER', `"${reqForbidden}" must remain in forbiddenProviders`);
    }
  }

  const rawLimits = rawConfig.limits && typeof rawConfig.limits === 'object' ? rawConfig.limits : {};
  const maxConcurrentTotal = Number.isInteger(rawLimits.maxConcurrentTotal) ? rawLimits.maxConcurrentTotal : 4;
  const maxConcurrentAntigravity = Number.isInteger(rawLimits.maxConcurrentAntigravity) ? rawLimits.maxConcurrentAntigravity : 2;
  if (maxConcurrentTotal < 1 || maxConcurrentTotal > 16 || maxConcurrentAntigravity < 1 || maxConcurrentAntigravity > 16) {
    throw new PolicyError('INVALID_CONFIG', 'limits values out of valid bounds');
  }

  const baseConfig = {
    version: Number.isInteger(rawConfig.version) ? rawConfig.version : 1,
    allowedProviders,
    forbiddenProviders,
    limits: {
      maxConcurrentTotal,
      maxConcurrentAntigravity,
    },
    defaultFallbacks: {},
    textFallbacks: {},
    roles: {},
  };

  const rawDefFb = rawConfig.defaultFallbacks && typeof rawConfig.defaultFallbacks === 'object' ? rawConfig.defaultFallbacks : {};
  for (const pool of POOL_ORDER) {
    const chain = rawDefFb[pool] ?? [];
    const normalized = validateFallbackChain({
      primaryPool: pool,
      chain,
      config: baseConfig,
      isText: false,
      contextLabel: `defaultFallbacks.${pool}`,
    });
    baseConfig.defaultFallbacks[pool] = normalized.map((c) => ({
      model: c.full,
      ...(c.effort ? { effort: c.effort } : {}),
    }));
  }

  const rawTextFb = rawConfig.textFallbacks && typeof rawConfig.textFallbacks === 'object' ? rawConfig.textFallbacks : {};
  if (Array.isArray(rawTextFb.deepseek) && rawTextFb.deepseek.length > 0) {
    throw new PolicyError('DS_FORBIDDEN_FOR_TEXT', 'textFallbacks.deepseek cannot define fallback chains');
  }
  for (const pool of ['claude', 'gemini']) {
    const chain = rawTextFb[pool] ?? [];
    const normalized = validateFallbackChain({
      primaryPool: pool,
      chain,
      config: baseConfig,
      isText: true,
      contextLabel: `textFallbacks.${pool}`,
    });
    baseConfig.textFallbacks[pool] = normalized.map((c) => ({
      model: c.full,
      ...(c.effort ? { effort: c.effort } : {}),
    }));
  }

  const rawRoles = rawConfig.roles && typeof rawConfig.roles === 'object' ? rawConfig.roles : {};
  for (const [roleId, rc] of Object.entries(rawRoles)) {
    if (!rc || typeof rc !== 'object' || Array.isArray(rc)) {
      throw new PolicyError('INVALID_CONFIG', `roles.${roleId} must be an object`);
    }
    const selectionPolicy = rc.selectionPolicy ?? 'lead-preferred';
    if (!SELECTION_POLICIES.has(selectionPolicy)) {
      throw new PolicyError('INVALID_CONFIG', `roles.${roleId}.selectionPolicy invalid: ${selectionPolicy}`);
    }
    const forbidDs = Boolean(rc.forbidDs);
    let defaultModel = null;
    let defaultEffort = null;
    let primaryPool = null;

    if (rc.defaultModel !== null && rc.defaultModel !== undefined && String(rc.defaultModel).trim() !== '') {
      const parsed = parseModelRef(rc.defaultModel);
      if (!parsed) {
        throw new PolicyError('INVALID_CONFIG', `roles.${roleId}.defaultModel must be "provider/model"`);
      }
      const validated = validateModelSpec({
        provider: parsed.provider,
        model: parsed.model,
        effort: rc.defaultEffort,
        config: baseConfig,
        isText: forbidDs,
        contextLabel: `roles.${roleId}.defaultModel`,
      });
      defaultModel = validated.full;
      defaultEffort = validated.effort ?? null;
      primaryPool = validated.pool;
    } else if (rc.defaultEffort !== null && rc.defaultEffort !== undefined && String(rc.defaultEffort).trim() !== '') {
      defaultEffort = String(rc.defaultEffort).trim();
    }

    if (selectionPolicy === 'locked' && !defaultModel) {
      throw new PolicyError('MODEL_REQUIRED', `roles.${roleId} uses selectionPolicy "locked" and requires a defaultModel`);
    }

    let fallbackChain = null;
    if (rc.fallbackChain !== null && rc.fallbackChain !== undefined) {
      const normalized = validateFallbackChain({
        primaryPool,
        chain: rc.fallbackChain,
        config: baseConfig,
        isText: forbidDs,
        contextLabel: `roles.${roleId}.fallbackChain`,
      });
      fallbackChain = normalized.map((c) => ({
        model: c.full,
        ...(c.effort ? { effort: c.effort } : {}),
      }));
    }

    baseConfig.roles[roleId] = {
      defaultModel,
      defaultEffort,
      selectionPolicy,
      forbidDs,
      fallbackChain,
    };
  }

  return baseConfig;
}

/**
 * Execute the 7-step deterministic spawn policy check and preflight.
 * Zero side effects on failure.
 * @param {{
 *   role: any,
 *   request: { model?: string, effort?: string, taskKind?: string, fallbackChain?: unknown[], overrideReason?: string },
 *   config: any,
 *   llm?: { resolveCallConfig?: Function },
 *   signal?: AbortSignal,
 * }} params
 */
export async function resolveSpawnPolicy({ role, request = {}, config, llm, signal }) {
  // 1. Role existence & validity.
  if (!role) {
    throw new PolicyError('ROLE_NOT_FOUND', `Unknown subagent role "${request.role || ''}"`);
  }
  if (role.valid === false) {
    throw new PolicyError(
      'ROLE_INVALID',
      `Role "${role.id}" is invalid: ${role.errors?.join('; ') || 'malformed role definition'}`,
      { roleId: role.id, errors: role.errors },
    );
  }

  const rc = config?.roles?.[role.id] ?? {};
  const selectionPolicy = rc.selectionPolicy || 'lead-preferred';

  // 2. Model arbitration based on selectionPolicy.
  const leadModel = request.model !== undefined && request.model !== null && String(request.model).trim() !== ''
    ? request.model
    : null;
  const leadEffort = request.effort !== undefined && request.effort !== null && String(request.effort).trim() !== ''
    ? String(request.effort).trim()
    : undefined;
  const roleDefaultModel = rc.defaultModel || null;
  const roleDefaultEffort = rc.defaultEffort || undefined;

  let chosenModelRaw = null;
  let chosenEffort = undefined;

  if (selectionPolicy === 'locked') {
    chosenModelRaw = roleDefaultModel;
    chosenEffort = roleDefaultEffort;
  } else if (selectionPolicy === 'role-default-fallback') {
    const hasOverride = Boolean(request.overrideReason && String(request.overrideReason).trim() && leadModel);
    if (hasOverride) {
      chosenModelRaw = leadModel;
      chosenEffort = leadEffort ?? roleDefaultEffort;
    } else if (roleDefaultModel) {
      chosenModelRaw = roleDefaultModel;
      chosenEffort = roleDefaultEffort ?? leadEffort;
    } else {
      chosenModelRaw = leadModel;
      chosenEffort = leadEffort;
    }
  } else {
    // 'lead-preferred'
    if (leadModel) {
      chosenModelRaw = leadModel;
      chosenEffort = leadEffort ?? (roleDefaultModel === leadModel ? roleDefaultEffort : undefined);
    } else {
      chosenModelRaw = roleDefaultModel;
      chosenEffort = leadEffort ?? roleDefaultEffort;
    }
  }

  if (!chosenModelRaw) {
    throw new PolicyError(
      'MODEL_REQUIRED',
      `No model selected for role "${role.id}" (defaultModel is unset and Lead provided no model)`,
      { roleId: role.id, selectionPolicy },
    );
  }

  const parsedTarget = parseModelRef(chosenModelRaw);
  if (!parsedTarget) {
    throw new PolicyError(
      'MODEL_REQUIRED',
      `Model must be formatted as "provider/model", received ${JSON.stringify(chosenModelRaw)}`,
      { roleId: role.id, model: chosenModelRaw },
    );
  }

  // 3, 4, 5. Allowlist, double banlist, text-forbid-ds, orchestrator effort guard.
  const taskKind = request.taskKind || (role.forbidDs || rc.forbidDs ? 'text' : 'general');
  const isText = Boolean(role.forbidDs || rc.forbidDs || taskKind === 'text');

  const primary = validateModelSpec({
    provider: parsedTarget.provider,
    model: parsedTarget.model,
    effort: chosenEffort,
    config,
    isText,
    contextLabel: `spawn:${role.id}`,
  });

  // 6. Fallback chain resolution & validation.
  let rawChain;
  if (request.fallbackChain !== undefined && request.fallbackChain !== null) {
    rawChain = request.fallbackChain;
  } else if (Array.isArray(rc.fallbackChain)) {
    rawChain = rc.fallbackChain;
  } else if (isText) {
    rawChain = config?.textFallbacks?.[primary.pool] ?? [];
  } else {
    rawChain = config?.defaultFallbacks?.[primary.pool] ?? [];
  }

  const fallbackChain = validateFallbackChain({
    primaryPool: primary.pool,
    chain: rawChain,
    config,
    isText,
    contextLabel: `spawn:${role.id}:fallback`,
  });

  // 7. Live route existence preflight via ctx.llm.resolveCallConfig.
  if (llm && typeof llm.resolveCallConfig === 'function') {
    const candidatesToPreflight = [
      { provider: primary.provider, model: primary.model, ...(primary.effort ? { reasoningEffort: primary.effort } : {}) },
      ...fallbackChain.map((fb) => ({
        provider: fb.provider,
        model: fb.model,
        ...(fb.effort ? { reasoningEffort: fb.effort } : {}),
      })),
    ];

    for (const candidate of candidatesToPreflight) {
      try {
        await llm.resolveCallConfig(candidate, signal);
      } catch (err) {
        throw new PolicyError(
          'MODEL_UNAVAILABLE',
          `Model route "${candidate.provider}/${candidate.model}" unavailable in runtime: ${err?.message || String(err)}`,
          { provider: candidate.provider, model: candidate.model, cause: err?.message || String(err) },
        );
      }
    }
  }

  return {
    roleId: role.id,
    provider: primary.provider,
    model: primary.model,
    fullModel: primary.full,
    effort: primary.effort,
    pool: primary.pool,
    taskKind,
    forbidDs: isText,
    fallbackChain,
    selectionPolicy,
  };
}
