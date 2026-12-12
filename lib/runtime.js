import { randomUUID } from 'node:crypto';
import { ensureHubInitialized, loadConfig, saveConfig } from './config.js';
import { extractHandoffSummary } from './handoff.js';
import {
  checkProviderAllowed,
  HARD_FORBIDDEN_PROVIDERS,
  KNOWN_MODEL_CATALOG,
  loadAgyCatalogModels,
  PolicyError,
  quotaPoolOf,
  resolveSpawnPolicy,
} from './policy.js';
import { RoleRegistry } from './roles.js';
import { getService, isLeadAgent, parseModelRef } from './utils.js';

const NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_HISTORY_RECORDS = 50;

export const RECOVERABLE_FAILURE_CODES = new Set([
  'QUOTA',
  'ACCOUNT_QUOTA',
  'RATE_LIMIT',
  'MODEL_UNAVAILABLE',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
  'PROVIDER_ERROR',
]);

function shortModelTag(provider, model) {
  if (provider === 'opencode-go' && model === 'deepseek-v4.1-flash') return 'ds';
  return model;
}

function formatActivationLabel(tag, provider, model, task) {
  const shortTask = String(task || '').replace(/\s+/g, ' ').trim().slice(0, 36) || 'subagent task';
  return `[${tag} · ${shortModelTag(provider, model)}] ${shortTask}`;
}

function makeFallbackActivationName(baseName, attemptIndex) {
  const suffix = `-r${attemptIndex}`;
  const maxBase = Math.max(1, 32 - suffix.length);
  return `${baseName.slice(0, maxBase)}${suffix}`;
}

function renderRoleBody(role, { task, acceptance, cwd }) {
  return String(role.body || '')
    .replace(/\{\{\s*task\s*\}\}/g, task || '')
    .replace(/\{\{\s*acceptance\s*\}\}/g, acceptance || '')
    .replace(/\{\{\s*cwd\s*\}\}/g, cwd || '')
    .replace(/\{\{\s*role\s*\}\}/g, role.id || '');
}

function buildSubagentPrompt({ role, task, acceptance, cwd, handoffText }) {
  const sections = [];
  const body = renderRoleBody(role, { task, acceptance, cwd });
  if (body) {
    sections.push(`# 角色规范：${role.title} (${role.id})\n\n${body}`);
  }
  sections.push(`# 派工任务\n\n${task}`);
  if (acceptance) {
    sections.push(`# 验收标准\n\n${acceptance}`);
  }
  if (role.mode === 'read-only') {
    sections.push('# 权限纪律\n本角色为只读角色（read-only）：严禁新建、修改或删除任何仓库文件。');
  }
  if (handoffText) {
    sections.push(handoffText);
  }
  return sections.join('\n\n');
}

function contentToPlainText(blocks) {
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

function inferFailureCode(rawDiagnostic, recordedFailure) {
  if (recordedFailure?.code && RECOVERABLE_FAILURE_CODES.has(recordedFailure.code)) {
    return recordedFailure.code;
  }
  const text = `${recordedFailure?.code || ''} ${recordedFailure?.message || ''} ${rawDiagnostic || ''}`.toUpperCase();
  for (const code of RECOVERABLE_FAILURE_CODES) {
    if (text.includes(code)) return code;
  }
  if (text.includes('429') || text.includes('TOO MANY REQUESTS')) return 'RATE_LIMIT';
  if (text.includes('ETIMEDOUT') || text.includes('TIMED OUT')) return 'TIMEOUT';
  if (text.includes('502') || text.includes('503') || text.includes('504')) return 'SERVER';
  return recordedFailure?.code || 'ERROR';
}

export class CrewRuntime {
  /**
   * @param {{
   *   ctx?: any,
   *   dshHome?: string,
   *   configPath?: string,
   *   defaultsDir?: string,
   *   logger?: { info?: Function, warn?: Function, error?: Function },
   * }} [options]
   */
  constructor(options = {}) {
    this.ctx = options.ctx;
    this.dshHome = options.dshHome;
    this.configPath = options.configPath;
    this.defaultsDir = options.defaultsDir;
    this.logger = options.logger ?? options.ctx?.logger ?? console;
    this.roleRegistry = new RoleRegistry();

    /** @type {any} */
    this.config = null;
    /** @type {Map<string, any>} */
    this.members = new Map();
    /** @type {any[]} */
    this.history = [];
    /** @type {Map<string, string>} */
    this.childToMember = new Map();
    /** @type {Map<string, { code: string, message: string, at: number }>} */
    this.childErrors = new Map();
    /** @type {Map<string, { provider: string, mode: string, roleId: string }>} */
    this.pendingL2 = new Map();
    /** @type {Set<string>} */
    this.settledChildren = new Set();
    /** @type {Set<() => void>} */
    this.waiters = new Set();
    this.nameSeq = 0;
    this.provisionalSlots = 0;
    this.provisionalAgySlots = 0;
    this.initialized = false;
    this.l2HookInstalled = false;
  }

  setL2HookInstalled(installed) {
    this.l2HookInstalled = Boolean(installed);
  }

  getMemberByChildId(childId) {
    const name = this.childToMember.get(childId);
    return name ? this.members.get(name) : undefined;
  }

  async init() {
    if (!this.initialized) {
      await ensureHubInitialized({
        dshHome: this.dshHome,
        configPath: this.configPath,
        defaultsDir: this.defaultsDir,
      });
      this.config = await loadConfig({ dshHome: this.dshHome, configPath: this.configPath });
      this.initialized = true;
    }
    return this.config;
  }

  async reloadConfig() {
    this.config = await loadConfig({ dshHome: this.dshHome, configPath: this.configPath });
    return this.config;
  }

  async updateConfig(nextConfig) {
    this.config = await saveConfig({
      config: nextConfig,
      dshHome: this.dshHome,
      configPath: this.configPath,
    });
    return this.config;
  }

  async getRoles(cwd) {
    await this.init();
    return this.roleRegistry.load({
      dshHome: this.dshHome,
      cwd,
      defaultsDir: this.defaultsDir,
      fallbackToDefaults: true,
    });
  }

  notifyWaiters() {
    for (const fn of [...this.waiters]) {
      try {
        fn();
      } catch {
        // Ignore waiter errors.
      }
    }
  }

  recordRequestError(childId, failure) {
    if (!childId || !failure) return;
    this.childErrors.set(childId, {
      code: String(failure.code || 'ERROR'),
      message: String(failure.message || failure.code || 'Request error'),
      at: Date.now(),
    });
  }

  isTrackedChild(childId) {
    return Boolean(childId && (this.childToMember.has(childId) || this.pendingL2.has(childId)));
  }

  consumePendingL2(childId) {
    if (!childId) return null;
    const entry = this.pendingL2.get(childId);
    if (entry) this.pendingL2.delete(childId);
    return entry ?? null;
  }

  allocateMemberName(requestedName, roleId) {
    if (requestedName !== undefined && requestedName !== null && String(requestedName).trim() !== '') {
      const candidate = String(requestedName).trim();
      if (!NAME_PATTERN.test(candidate) || candidate === 'lead') {
        throw new PolicyError(
          'INVALID_MEMBER_NAME',
          `Subagent name "${candidate}" must match ${String(NAME_PATTERN)} and cannot be "lead"`,
        );
      }
      if (this.members.has(candidate)) {
        throw new PolicyError('NAME_IN_USE', `Subagent name "${candidate}" is already reserved in this session`);
      }
      return candidate;
    }

    while (true) {
      this.nameSeq += 1;
      const suffix = `-${this.nameSeq}`;
      const base = roleId.slice(0, Math.max(1, 32 - suffix.length));
      const candidate = `${base}${suffix}`;
      if (!this.members.has(candidate) && candidate !== 'lead') {
        return candidate;
      }
    }
  }

  checkCapacity(provider) {
    const limits = this.config?.limits ?? { maxMembers: 32, maxConcurrentTotal: 4, maxConcurrentAntigravity: 2 };
    if (this.members.size >= limits.maxMembers) {
      throw new PolicyError('MAX_MEMBERS_REACHED', `Member cap reached (${limits.maxMembers})`);
    }
    const activeMembers = [...this.members.values()].filter(
      (m) => m.status === 'active' || m.status === 'handing_off',
    );
    const totalInFlight = activeMembers.length + this.provisionalSlots;
    if (totalInFlight >= limits.maxConcurrentTotal) {
      throw new PolicyError(
        'CONCURRENCY_LIMIT_REACHED',
        `Concurrent subagent limit reached (${limits.maxConcurrentTotal})`,
      );
    }
    if (provider === 'antigravity') {
      const agyInFlight = activeMembers.filter((m) => m.currentProvider === 'antigravity').length + this.provisionalAgySlots;
      if (agyInFlight >= limits.maxConcurrentAntigravity) {
        throw new PolicyError(
          'ANTIGRAVITY_CONCURRENCY_LIMIT',
          `Concurrent Antigravity subagent limit reached (${limits.maxConcurrentAntigravity})`,
        );
      }
    }
  }

  snapshotMember(member) {
    return {
      name: member.name,
      childId: member.childId,
      role: member.roleId,
      roleTitle: member.roleTitle,
      mode: member.mode,
      task: member.task,
      taskKind: member.taskKind,
      forbidDs: member.forbidDs,
      context: member.context,
      status: member.status,
      leadModel: member.leadModel,
      currentProvider: member.currentProvider,
      currentModel: member.currentModel,
      currentEffort: member.currentEffort ?? null,
      currentPool: member.currentPool,
      fallbackChain: member.fallbackChain.map((c) => c.full),
      attemptIndex: member.attemptIndex,
      routeHistory: [...member.routeHistory],
      overrideModel: member.overrideModel ?? null,
      overrideEffort: member.overrideEffort ?? null,
      enforcement: member.enforcement,
      createdAt: member.createdAt,
      updatedAt: member.updatedAt,
      completedAt: member.completedAt ?? null,
      durationMs: member.completedAt
        ? Math.max(0, Date.parse(member.completedAt) - Date.parse(member.createdAt))
        : Math.max(0, Date.now() - Date.parse(member.createdAt)),
      outputText: member.outputText ?? '',
      errorCode: member.errorCode ?? null,
      errorMessage: member.errorMessage ?? null,
    };
  }

  pushHistory(member) {
    const snap = this.snapshotMember(member);
    const idx = this.history.findIndex((h) => h.name === snap.name);
    if (idx >= 0) this.history.splice(idx, 1);
    this.history.unshift(snap);
    if (this.history.length > MAX_HISTORY_RECORDS) {
      this.history.length = MAX_HISTORY_RECORDS;
    }
  }

  /**
   * Enumerate allowlisted models dynamically via ctx.llm (merging with catalog metadata),
   * strictly excluding deepseek-official and lacanien-gpt.
   */
  async listAllowedModels() {
    await this.init();
    const llm = getService(this.ctx, 'llm');
    const catalogByFull = new Map(KNOWN_MODEL_CATALOG.map((m) => [m.full, m]));
    const discovered = new Map();

    if (llm && typeof llm.listProviders === 'function' && typeof llm.listModels === 'function') {
      try {
        const providers = llm.listProviders();
        for (const pInfo of Array.isArray(providers) ? providers : []) {
          const pName = typeof pInfo === 'string' ? pInfo : pInfo?.name || pInfo?.id;
          if (!pName || !checkProviderAllowed(pName, this.config).allowed) continue;
          const models = await llm.listModels(pName).catch(() => []);
          for (const mInfo of Array.isArray(models) ? models : []) {
            const mId = typeof mInfo === 'string' ? mInfo : mInfo?.id || mInfo?.model;
            if (!mId) continue;
            const pool = quotaPoolOf(pName, mId);
            if (pool === 'unknown') continue;
            const full = `${pName}/${mId}`;
            const known = catalogByFull.get(full);
            discovered.set(full, {
              provider: pName,
              model: mId,
              full,
              displayName: mInfo?.name || known?.displayName || mId,
              pool,
              efforts: known ? known.efforts : (mInfo?.reasoningEfforts ? Object.keys(mInfo.reasoningEfforts) : null),
              defaultEffort: known?.defaultEffort ?? null,
              orchestrator: known?.orchestrator ?? /^gemini-pro-orchestrator(?:$|-)/i.test(mId),
              note: known?.note || '',
              live: true,
            });
          }
        }
      } catch {
        // Fall back to known allowlisted catalog below.
      }
    }

    if (checkProviderAllowed('antigravity', this.config).allowed) {
      const agyDiskModels = await loadAgyCatalogModels(this.dshHome);
      for (const item of agyDiskModels) {
        if (!discovered.has(item.full)) {
          discovered.set(item.full, item);
        }
      }
    }

    for (const item of KNOWN_MODEL_CATALOG) {
      if (!checkProviderAllowed(item.provider, this.config).allowed) continue;
      if (!discovered.has(item.full)) {
        discovered.set(item.full, { ...item, live: false });
      }
    }

    // Final hard belt-and-suspenders filter against double banlist.
    return [...discovered.values()].filter((m) => !HARD_FORBIDDEN_PROVIDERS.includes(m.provider));
  }

  /**
   * Spawn a subagent via DSH 0.2.2-rc.5 flat ctx.subagents.startActivation.
   */
  async spawnSubagent(request, execContext = {}) {
    await this.init();
    const { parentAgent, cwd, signal } = execContext;
    if (!parentAgent) {
      throw new PolicyError('PARENT_REQUIRED', 'spawn_subagent requires a calling Lead agent');
    }
    if (!isLeadAgent(parentAgent)) {
      throw new PolicyError('LEAD_ONLY', 'Only the root Lead agent may delegate subagents');
    }

    const subagentsSvc = getService(this.ctx, 'subagents');
    if (!subagentsSvc || typeof subagentsSvc.startActivation !== 'function') {
      throw new PolicyError('SUBAGENTS_UNAVAILABLE', 'ctx.subagents.startActivation service is unavailable');
    }

    const roleResult = await this.getRoles(cwd);
    const role = roleResult.byId.get(request.role);
    const llm = getService(this.ctx, 'llm');

    const resolved = await resolveSpawnPolicy({
      role,
      request,
      config: this.config,
      llm,
      signal,
    });

    const memberName = this.allocateMemberName(request.name, role.id);
    this.checkCapacity(resolved.provider);

    const contextMode = request.context === 'fork' || request.context === 'fresh'
      ? request.context
      : role.defaultContext;

    const childId = randomUUID();
    const fullPrompt = buildSubagentPrompt({
      role,
      task: request.task,
      acceptance: request.acceptance,
      cwd: cwd || '',
    });

    const canL2 = this.l2HookInstalled
      && role.mode === 'read-only'
      && resolved.provider !== 'antigravity'
      && Boolean(subagentsSvc?.manager && typeof subagentsSvc.manager.materialize === 'function');
    const enforcement = role.mode === 'read-only' ? (canL2 ? 'hard' : 'soft') : 'soft';

    const nowIso = new Date().toISOString();
    const member = {
      name: memberName,
      childId,
      roleId: role.id,
      roleTitle: role.title,
      roleRecord: role,
      mode: role.mode,
      task: request.task,
      acceptance: request.acceptance || '',
      cwd: cwd || '',
      taskKind: resolved.taskKind,
      forbidDs: resolved.forbidDs,
      context: contextMode,
      status: 'active',
      leadModel: resolved.fullModel,
      currentProvider: resolved.provider,
      currentModel: resolved.fullModel,
      currentEffort: resolved.effort,
      currentPool: resolved.pool,
      fallbackChain: resolved.fallbackChain,
      attemptIndex: 0,
      routeHistory: [],
      overrideModel: null,
      overrideEffort: null,
      fallbackCancelled: false,
      enforcement,
      parentAgent,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
      outputText: '',
      errorCode: null,
      errorMessage: null,
    };

    const agentOptions = {
      provider: resolved.provider,
      model: resolved.model,
      ...(resolved.effort ? { reasoningEffort: resolved.effort } : {}),
    };

    this.provisionalSlots += 1;
    if (resolved.provider === 'antigravity') this.provisionalAgySlots += 1;

    try {
      this.members.set(memberName, member);
      this.childToMember.set(childId, memberName);
      if (canL2) {
        this.pendingL2.set(childId, {
          provider: resolved.provider,
          mode: role.mode,
          roleId: role.id,
        });
      }

      const activation = await subagentsSvc.startActivation({
        provider: contextMode === 'fork' ? 'fork' : 'spawn',
        label: formatActivationLabel(role.id, resolved.provider, resolved.model, request.task),
        name: memberName,
        prompt: [{ type: 'text', text: fullPrompt }],
        parent: parentAgent,
        agentOptions,
        maxDepth: 1,
        childId,
        signal: signal ?? new AbortController().signal,
        delivery: 'parent',
      });

      if (activation?.childId && activation.childId !== childId) {
        this.childToMember.delete(childId);
        this.pendingL2.delete(childId);
        member.childId = activation.childId;
        this.childToMember.set(activation.childId, memberName);
        if (canL2) {
          this.pendingL2.set(activation.childId, {
            provider: resolved.provider,
            mode: role.mode,
            roleId: role.id,
          });
        }
      }

      this.observeActivation(member, activation);
    } catch (err) {
      this.members.delete(memberName);
      this.childToMember.delete(member.childId);
      this.pendingL2.delete(member.childId);
      throw err;
    } finally {
      this.provisionalSlots -= 1;
      if (resolved.provider === 'antigravity') this.provisionalAgySlots -= 1;
    }

    this.notifyWaiters();

    return {
      name: member.name,
      childId: member.childId,
      role: member.roleId,
      provider: resolved.provider,
      model: resolved.model,
      effort: resolved.effort ?? '',
      pool: resolved.pool,
      taskKind: resolved.taskKind,
      forbidDs: resolved.forbidDs,
      fallbackChain: resolved.fallbackChain.map((c) => c.full),
      enforcement: member.enforcement,
    };
  }

  observeActivation(member, activation) {
    const activeChildId = member.childId;
    if (!activation || !activation.result || typeof activation.result.then !== 'function') {
      return;
    }
    activation.result.then(
      (result) => this.handleAttemptSettled(member.name, activeChildId, result, null),
      (err) => this.handleAttemptSettled(member.name, activeChildId, null, err),
    );
  }

  /**
   * Handle subagent/end Cordis event (supplements activation.result settlement).
   */
  handleSubagentEndEvent(info) {
    if (!info || !info.id) return;
    const memberName = this.childToMember.get(info.id);
    if (!memberName) return;
    const result = {
      stopReason: info.stopReason || 'completed',
      output: info.lastAssistantMessage ?? [],
      diagnostic: info.diagnostic,
    };
    void this.handleAttemptSettled(memberName, info.id, result, null);
  }

  async handleAttemptSettled(memberName, childId, result, thrownError) {
    if (this.settledChildren.has(childId)) return;
    this.settledChildren.add(childId);

    const member = this.members.get(memberName);
    if (!member || member.childId !== childId) return;

    const stopReason = result?.stopReason ?? (thrownError ? 'error' : 'completed');
    const outputText = contentToPlainText(result?.output);
    const recordedErr = this.childErrors.get(childId);

    if (stopReason === 'completed' && !thrownError) {
      member.status = 'completed';
      member.outputText = outputText;
      member.updatedAt = new Date().toISOString();
      member.completedAt = member.updatedAt;
      this.pushHistory(member);
      this.notifyWaiters();
      return;
    }

    if (
      member.fallbackCancelled
      || stopReason === 'aborted'
      || stopReason === 'interrupted'
      || stopReason === 'cancelled'
    ) {
      member.status = 'stopped';
      member.outputText = outputText;
      member.errorCode = 'STOPPED';
      member.errorMessage = 'Stopped by Lead';
      member.updatedAt = new Date().toISOString();
      member.completedAt = member.updatedAt;
      this.pushHistory(member);
      this.notifyWaiters();
      return;
    }

    const rawDiag = result?.diagnostic || thrownError?.message || recordedErr?.message || 'Subagent execution error';
    const failureCode = inferFailureCode(rawDiag, recordedErr);
    const canFallback = RECOVERABLE_FAILURE_CODES.has(failureCode)
      && member.attemptIndex < member.fallbackChain.length;

    if (!canFallback) {
      member.status = 'failed';
      member.outputText = outputText;
      member.errorCode = failureCode;
      member.errorMessage = rawDiag;
      member.updatedAt = new Date().toISOString();
      member.completedAt = member.updatedAt;
      this.pushHistory(member);
      this.notifyWaiters();
      return;
    }

    // Cross-pool bounded Handoff transition.
    member.status = 'handing_off';
    member.updatedAt = new Date().toISOString();
    this.notifyWaiters();

    const nextCandidate = member.fallbackChain[member.attemptIndex];
    try {
      const handoff = await extractHandoffSummary({
        childId,
        dshHome: this.dshHome,
        sessionPersistence: getService(this.ctx, 'sessionPersistence'),
        failureReason: `${failureCode}: ${rawDiag}`,
        originalTask: member.task,
        fromModel: member.currentModel,
        toModel: nextCandidate.full,
      });

      if (member.fallbackCancelled) {
        member.status = 'stopped';
        member.updatedAt = new Date().toISOString();
        member.completedAt = member.updatedAt;
        this.pushHistory(member);
        this.notifyWaiters();
        return;
      }

      await this.launchHandoffChild(member, nextCandidate, handoff.summaryText, failureCode);
    } catch (handoffErr) {
      member.status = 'failed';
      member.errorCode = failureCode;
      member.errorMessage = `${rawDiag} (handoff failed: ${handoffErr?.message || String(handoffErr)})`;
      member.updatedAt = new Date().toISOString();
      member.completedAt = member.updatedAt;
      this.pushHistory(member);
      this.notifyWaiters();
    }
  }

  async launchHandoffChild(member, candidate, handoffText, reasonCode) {
    const subagentsSvc = getService(this.ctx, 'subagents');
    if (!subagentsSvc || typeof subagentsSvc.startActivation !== 'function') {
      throw new Error('ctx.subagents.startActivation unavailable during handoff');
    }

    const newChildId = randomUUID();
    const attemptNum = member.attemptIndex + 1;
    const activationName = makeFallbackActivationName(member.name, attemptNum);
    const fullPrompt = buildSubagentPrompt({
      role: member.roleRecord,
      task: member.task,
      acceptance: member.acceptance,
      cwd: member.cwd,
      handoffText,
    });

    const canL2 = this.l2HookInstalled
      && member.mode === 'read-only'
      && candidate.provider !== 'antigravity'
      && Boolean(subagentsSvc?.manager && typeof subagentsSvc.manager.materialize === 'function');

    member.routeHistory.push({
      from: member.currentModel,
      reason: reasonCode,
      to: candidate.full,
      at: new Date().toISOString(),
    });
    member.attemptIndex = attemptNum;
    member.childId = newChildId;
    member.currentProvider = candidate.provider;
    member.currentModel = candidate.full;
    member.currentEffort = candidate.effort;
    member.currentPool = candidate.pool;
    member.enforcement = member.mode === 'read-only' ? (canL2 ? 'hard' : 'soft') : 'soft';
    member.status = 'active';
    member.updatedAt = new Date().toISOString();

    this.childToMember.set(newChildId, member.name);
    if (canL2) {
      this.pendingL2.set(newChildId, {
        provider: candidate.provider,
        mode: member.mode,
        roleId: member.roleId,
      });
    }

    const activation = await subagentsSvc.startActivation({
      provider: 'spawn',
      label: formatActivationLabel('接力', candidate.provider, candidate.model, member.task),
      name: activationName,
      prompt: [{ type: 'text', text: fullPrompt }],
      parent: member.parentAgent,
      agentOptions: {
        provider: candidate.provider,
        model: candidate.model,
        ...(candidate.effort ? { reasoningEffort: candidate.effort } : {}),
      },
      maxDepth: 1,
      childId: newChildId,
      signal: new AbortController().signal,
      delivery: 'parent',
    });

    if (activation?.childId && activation.childId !== newChildId) {
      this.childToMember.delete(newChildId);
      this.pendingL2.delete(newChildId);
      member.childId = activation.childId;
      this.childToMember.set(activation.childId, member.name);
      if (canL2) {
        this.pendingL2.set(activation.childId, {
          provider: candidate.provider,
          mode: member.mode,
          roleId: member.roleId,
        });
      }
    }

    this.observeActivation(member, activation);
    this.notifyWaiters();
  }

  /**
   * Send a follow-up message to a member, automatically routing to its latest
   * handoff childId (or launching a handoff if a UI model override was set while idle).
   */
  async sendSubagent({ name, message, sender, signal }) {
    const member = this.members.get(name);
    if (!member) {
      throw new PolicyError('MEMBER_NOT_FOUND', `No subagent named "${name}"`);
    }

    if (member.status === 'handing_off') {
      await this.waitSubagent({ names: [name], timeoutMs: 15000, signal });
    }

    const subagentsSvc = getService(this.ctx, 'subagents');
    if (!subagentsSvc) {
      throw new PolicyError('SUBAGENTS_UNAVAILABLE', 'ctx.subagents unavailable');
    }

    if (member.overrideModel && member.status !== 'active') {
      const parsed = parseModelRef(member.overrideModel);
      if (!parsed) {
        throw new PolicyError('INVALID_MODEL', `Invalid override model "${member.overrideModel}"`);
      }
      const handoff = await extractHandoffSummary({
        childId: member.childId,
        dshHome: this.dshHome,
        sessionPersistence: getService(this.ctx, 'sessionPersistence'),
        originalTask: `${member.task}\n\n## Lead 续派指示\n${message}`,
        fromModel: member.currentModel,
        toModel: parsed.full,
      });
      const candidate = {
        provider: parsed.provider,
        model: parsed.model,
        full: parsed.full,
        pool: quotaPoolOf(parsed.provider, parsed.model),
        ...(member.overrideEffort ? { effort: member.overrideEffort } : {}),
      };
      member.overrideModel = null;
      member.overrideEffort = null;
      member.fallbackCancelled = false;
      member.completedAt = null;
      await this.launchHandoffChild(member, candidate, handoff.summaryText, 'USER_OVERRIDE');
      return { name: member.name, childId: member.childId, routedBy: 'override-handoff', currentModel: member.currentModel };
    }

    if (typeof subagentsSvc.sendMessage !== 'function') {
      throw new PolicyError('SUBAGENTS_UNAVAILABLE', 'ctx.subagents.sendMessage unavailable');
    }

    const msgId = await subagentsSvc.sendMessage(
      sender ?? member.parentAgent,
      member.childId,
      [{ type: 'text', text: message }],
      { signal: signal ?? new AbortController().signal },
    );

    if (member.status !== 'active') {
      member.status = 'active';
      member.completedAt = null;
      member.updatedAt = new Date().toISOString();
      this.notifyWaiters();
    }

    return {
      name: member.name,
      childId: member.childId,
      messageId: msgId || '',
      routedBy: 'sendMessage',
      currentModel: member.currentModel,
    };
  }

  /**
   * Wait transparently for specified (or all in-flight) subagents.
   * Never reports early failure while a member is in 'handing_off'.
   */
  async waitSubagent({ names, timeoutMs = 60000, signal } = {}) {
    const targetNames = Array.isArray(names) && names.length > 0
      ? names
      : [...this.members.values()]
        .filter((m) => m.status === 'active' || m.status === 'handing_off')
        .map((m) => m.name);

    for (const name of targetNames) {
      if (!this.members.has(name)) {
        throw new PolicyError('MEMBER_NOT_FOUND', `No subagent named "${name}"`);
      }
    }

    const isSettled = () => targetNames.every((n) => {
      const m = this.members.get(n);
      return !m || (m.status !== 'active' && m.status !== 'handing_off');
    });

    if (isSettled() || targetNames.length === 0) {
      return {
        timedOut: false,
        members: targetNames.map((n) => this.snapshotMember(this.members.get(n))),
      };
    }

    const boundedTimeout = Math.max(10, Math.min(Number(timeoutMs) || 60000, 300000));

    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        this.waiters.delete(check);
        if (timer) clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      };
      const check = () => {
        if (isSettled()) {
          cleanup();
          resolve({
            timedOut: false,
            members: targetNames.map((n) => this.snapshotMember(this.members.get(n))),
          });
        }
      };
      const onAbort = () => {
        cleanup();
        reject(signal.reason instanceof Error ? signal.reason : new Error('wait_subagent aborted'));
      };

      if (signal?.aborted) {
        onAbort();
        return;
      }

      this.waiters.add(check);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => {
        cleanup();
        resolve({
          timedOut: true,
          members: targetNames.map((n) => this.snapshotMember(this.members.get(n))),
        });
      }, boundedTimeout);
    });
  }

  /**
   * Stop a running subagent and permanently cancel automatic fallback for it.
   */
  async stopSubagent({ name, authority }) {
    const member = this.members.get(name);
    if (!member) {
      throw new PolicyError('MEMBER_NOT_FOUND', `No subagent named "${name}"`);
    }

    member.fallbackCancelled = true;
    const subagentsSvc = getService(this.ctx, 'subagents');
    if (subagentsSvc && typeof subagentsSvc.interrupt === 'function') {
      try {
        await subagentsSvc.interrupt(member.childId, authority ?? { kind: 'user' });
      } catch {
        // Still mark stopped so fallback is cancelled even if child already wound down.
      }
    }

    member.status = 'stopped';
    member.errorCode = 'STOPPED';
    member.errorMessage = 'Stopped by Lead';
    member.updatedAt = new Date().toISOString();
    member.completedAt = member.updatedAt;
    this.pushHistory(member);
    this.notifyWaiters();

    return this.snapshotMember(member);
  }

  /**
   * Override next model for a non-active member via Settings UI.
   */
  async overrideMemberModel(name, { model, effort }) {
    await this.init();
    const member = this.members.get(name);
    if (!member) {
      throw new PolicyError('MEMBER_NOT_FOUND', `No subagent named "${name}"`);
    }
    if (member.status === 'active' || member.status === 'handing_off') {
      throw new PolicyError('MEMBER_ACTIVE', `Cannot override model while "${name}" is ${member.status}`);
    }

    const validated = await resolveSpawnPolicy({
      role: member.roleRecord ?? { id: member.roleId, mode: member.mode, forbidDs: member.forbidDs, valid: true },
      request: {
        role: member.roleId,
        model,
        effort,
        taskKind: member.taskKind,
        overrideReason: 'ui-override',
      },
      config: {
        ...this.config,
        roles: {
          ...this.config.roles,
          [member.roleId]: {
            ...(this.config.roles?.[member.roleId] ?? {}),
            selectionPolicy: 'lead-preferred',
          },
        },
      },
      llm: getService(this.ctx, 'llm'),
    });

    member.overrideModel = validated.fullModel;
    member.overrideEffort = validated.effort ?? null;
    member.updatedAt = new Date().toISOString();
    this.pushHistory(member);
    this.notifyWaiters();
    return this.snapshotMember(member);
  }

  async listSubagentsSnapshot({ includeRoles = true, includeModels = false, includeHistory = true, cwd } = {}) {
    await this.init();
    const activeAndRecent = [...this.members.values()].map((m) => this.snapshotMember(m));
    const activeNames = new Set(activeAndRecent.map((m) => m.name));
    const historicalOnly = includeHistory
      ? this.history.filter((h) => !activeNames.has(h.name))
      : [];

    let roles;
    if (includeRoles) {
      const r = await this.getRoles(cwd);
      roles = r.roles.map((item) => ({
        id: item.id,
        title: item.title,
        mode: item.mode,
        forbidDs: item.forbidDs,
        defaultContext: item.defaultContext,
        when: item.when,
        scope: item.scope,
        valid: item.valid,
        errors: item.errors,
      }));
    }

    let availableModels;
    if (includeModels) {
      availableModels = await this.listAllowedModels();
    }

    return {
      members: activeAndRecent,
      ...(includeHistory ? { history: historicalOnly } : {}),
      ...(roles !== undefined ? { roles } : {}),
      ...(availableModels !== undefined ? { availableModels } : {}),
    };
  }
}
