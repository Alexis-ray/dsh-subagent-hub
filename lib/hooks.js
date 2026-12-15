import { checkProviderAllowed, PolicyError, quotaPoolOf } from './policy.js';
import { getService, isLeadAgent } from './utils.js';

export const READ_ONLY_DENIED_TOOLS = Object.freeze([
  'write',
  'edit',
  'apply_patch',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'bash',
  'pwsh',
  'bash_persistent',
  'pwsh_persistent',
  'terminal',
]);

function getRegisteredToolNames(ctx) {
  const toolsSvc = getService(ctx, 'tools');
  if (!toolsSvc) return null;
  if (typeof toolsSvc.definitions === 'function') {
    try {
      const defs = toolsSvc.definitions();
      if (Array.isArray(defs) && defs.length > 0) {
        return new Set(defs.map((d) => d?.name).filter((n) => typeof n === 'string' && n.length > 0));
      }
    } catch {
      /* fall through */
    }
  }
  if (typeof toolsSvc.view === 'function') {
    try {
      const view = toolsSvc.view();
      if (view?.visible && typeof view.visible.keys === 'function') {
        const names = [...view.visible.keys()].filter((n) => typeof n === 'string' && n.length > 0);
        if (names.length > 0) return new Set(names);
      }
    } catch {
      /* fall through */
    }
  }
  return null;
}

/**
 * M4 L2 Hook: wrap SubagentManager.materialize to enforce hard read-only
 * toolFilter and sandboxMode for read-only roles on API providers ONLY
 * (never cripples antigravity teammates). Smoothly degrades to L1 soft if
 * manager/materialize is unavailable or renamed.
 * @param {{ ctx: any, runtime: import('./runtime.js').CrewRuntime, logger?: any }} params
 */
export function installL2ReadOnlyHook({ ctx, runtime, logger = console }) {
  const subagentsSvc = getService(ctx, 'subagents');
  const manager = subagentsSvc?.manager;

  if (!manager || typeof manager.materialize !== 'function') {
    runtime.setL2HookInstalled(false);
    logger?.info?.('[dsh-subagent-hub] L2 materialize hook unavailable; degrading gracefully to L1 soft enforcement');
    return {
      installed: false,
      dispose: () => {},
    };
  }

  const originalMaterialize = manager.materialize;
  const wrappedMaterialize = async function patchedMaterialize(spec, ...rest) {
    const l2 = runtime.consumePendingL2(spec?.childId);
    if (!l2 || l2.mode !== 'read-only' || l2.provider === 'antigravity') {
      return originalMaterialize.call(this, spec, ...rest);
    }

    const existingDeny = Array.isArray(spec?.composition?.toolFilter?.deny)
      ? spec.composition.toolFilter.deny
      : [];
    const registeredNames = getRegisteredToolNames(ctx);
    const effectiveDenied = registeredNames
      ? READ_ONLY_DENIED_TOOLS.filter((name) => registeredNames.has(name))
      : READ_ONLY_DENIED_TOOLS;
    const mergedDeny = [...new Set([...existingDeny, ...effectiveDenied])];

    const patchedSpec = {
      ...spec,
      composition: {
        ...(spec.composition || {}),
        ...(mergedDeny.length > 0
          ? {
            toolFilter: {
              ...(spec.composition?.toolFilter || {}),
              deny: mergedDeny,
            },
          }
          : {}),
      },
      create: spec.create
        ? {
          ...spec.create,
          delegatedPolicies: {
            ...(spec.create.delegatedPolicies || {}),
            sandboxMode: 'read-only',
          },
        }
        : spec.create,
    };

    return originalMaterialize.call(this, patchedSpec, ...rest);
  };

  manager.materialize = wrappedMaterialize;
  runtime.setL2HookInstalled(true);

  return {
    installed: true,
    dispose: () => {
      if (manager.materialize === wrappedMaterialize) {
        manager.materialize = originalMaterialize;
      }
      runtime.setL2HookInstalled(false);
    },
  };
}

/**
 * M4 L3 Hook: waterfall guard on agent/request blocking deepseek-official /
 * lacanien-gpt (and text-forbid-ds violations) for any subagent while leaving
 * the user's main Lead session completely untouched.
 * Also observes agent/request-error and subagent/end for Handoff Fallback.
 * @param {{ ctx: any, runtime: import('./runtime.js').CrewRuntime }} params
 * @returns {() => void}
 */
export function installL3GuardHook({ ctx, runtime }) {
  if (!ctx || typeof ctx.on !== 'function') {
    return () => {};
  }

  const offRequest = ctx.on('agent/request', async (payload, next) => {
    const agent = payload?.agent;
    const agentId = agent?.id;
    const isSubagent = Boolean(agent && (!isLeadAgent(agent) || runtime.isTrackedChild(agentId)));

    if (!isSubagent) {
      return next();
    }

    const callConfig = await next();
    const provider = callConfig?.provider;
    const model = callConfig?.model;

    const check = checkProviderAllowed(provider, runtime.config);
    if (!check.allowed) {
      throw new PolicyError(
        check.code,
        `[L3 Guard] ${check.message}`,
        { provider, model, agentId },
      );
    }

    const member = runtime.getMemberByChildId(agentId);
    if (member?.forbidDs && quotaPoolOf(provider, model) === 'deepseek') {
      throw new PolicyError(
        'DS_FORBIDDEN_FOR_TEXT',
        `[L3 Guard] Text-writing subagent "${member.name}" cannot call opencode-go (${model})`,
        { provider, model, agentId, member: member.name },
      );
    }

    return callConfig;
  });

  const offRequestError = ctx.on('agent/request-error', async (payload, next) => {
    runtime.recordRequestError(payload?.agent?.id, payload?.failure);
    return next();
  });

  const offSubagentEnd = ctx.on('subagent/end', (info) => {
    runtime.handleSubagentEndEvent(info);
  });

  return () => {
    if (typeof offSubagentEnd === 'function') offSubagentEnd();
    if (typeof offRequestError === 'function') offRequestError();
    if (typeof offRequest === 'function') offRequest();
  };
}
