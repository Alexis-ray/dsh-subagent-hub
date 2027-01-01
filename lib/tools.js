import { PolicyError } from './policy.js';
import { getService, isLeadAgent } from './utils.js';

export const HUB_TOOL_NAMES = Object.freeze([
  'spawn_subagent',
  'list_subagents',
  'send_subagent',
  'wait_subagent',
  'stop_subagent',
]);

const LEAD_ONLY_OPTION = {
  when: ({ agent }) => isLeadAgent(agent),
};

function assertLeadCaller(exec, toolName) {
  if (exec?.agent && !isLeadAgent(exec.agent)) {
    throw new PolicyError('LEAD_ONLY', `Only the root Lead agent may call ${toolName}`);
  }
}

function truncateRenderText(text, maxChars) {
  const clean = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}... [truncated, ${clean.length} chars]`;
}

function formatRouteHistory(routeHistory) {
  if (!Array.isArray(routeHistory) || routeHistory.length === 0) return '';
  return routeHistory
    .map((hop) => `${hop?.from || '?'}[${hop?.reason || 'FALLBACK'}]->${hop?.to || '?'}`)
    .join(' | ');
}

function formatMemberSummary(member, { maxOutputChars = 400 } = {}) {
  const effort = member?.currentEffort ?? member?.effort;
  const modelText = member?.currentModel
    ? `${member.currentModel}${effort ? ` @ ${effort}` : ''}`
    : 'unknown';
  const durationText = typeof member?.durationMs === 'number' && Number.isFinite(member.durationMs)
    ? `${member.durationMs}ms`
    : 'n/a';

  const parts = [
    `- ${member?.name || 'unknown'} (${member?.role || 'unknown'}) status=${member?.status || 'unknown'}`,
    `model=${modelText}`,
    `duration=${durationText}`,
  ];

  const routeText = formatRouteHistory(member?.routeHistory);
  if (routeText) {
    parts.push(`routeHistory=${routeText}`);
  }

  if (member?.errorCode || member?.errorMessage) {
    const errMsg = member?.errorMessage
      ? `: ${truncateRenderText(String(member.errorMessage).replace(/\s+/g, ' '), 240)}`
      : '';
    parts.push(`error=${member?.errorCode || 'ERROR'}${errMsg}`);
  }

  const lines = [parts.join(' | ')];
  const rawOutput = typeof member?.outputText === 'string' ? member.outputText.trim() : '';
  if (rawOutput) {
    const snippet = truncateRenderText(rawOutput.replace(/\s+/g, ' '), maxOutputChars);
    lines.push(`  output: ${snippet}`);
  }
  return lines.join('\n');
}

function renderListSubagents(_args, value) {
  const members = Array.isArray(value?.members) ? value.members : [];
  const history = Array.isArray(value?.history) ? value.history : [];
  const roles = Array.isArray(value?.roles) ? value.roles : null;
  const models = Array.isArray(value?.availableModels) ? value.availableModels : null;

  const header = `subagents: ${members.length} tracked`
    + (history.length > 0 ? `, ${history.length} history` : '')
    + (roles ? `, ${roles.length} roles` : '')
    + (models ? `, ${models.length} allowlisted models` : '');

  const lines = [header];

  for (const member of members) {
    lines.push(formatMemberSummary(member, { maxOutputChars: 360 }));
  }

  if (history.length > 0) {
    lines.push('history:');
    for (const item of history) {
      lines.push(formatMemberSummary(item, { maxOutputChars: 240 }));
    }
  }

  if (roles && roles.length > 0) {
    lines.push('roles:');
    for (const role of roles) {
      const flags = [role.mode || 'read-only'];
      if (role.forbidDs) flags.push('forbidDs');
      if (role.valid === false) flags.push('INVALID');
      const when = role.when
        ? ` — ${truncateRenderText(String(role.when).replace(/\s+/g, ' '), 120)}`
        : '';
      lines.push(`- ${role.id} (${flags.join(', ')}): ${role.title || role.id}${when}`);
    }
  }

  if (models && models.length > 0) {
    lines.push('availableModels:');
    for (const model of models) {
      const efforts = Array.isArray(model.efforts) && model.efforts.length > 0
        ? ` efforts=${model.efforts.join('/')}`
        : ' (no-effort)';
      const liveTag = model.live === false ? ' (catalog)' : '';
      lines.push(`- ${model.full || `${model.provider}/${model.model}`} [${model.pool || 'unknown'}]${efforts}${liveTag}`);
    }
  }

  return [{ type: 'text', text: lines.join('\n') }];
}

function renderWaitSubagent(_args, value) {
  const members = Array.isArray(value?.members) ? value.members : [];
  const header = `wait_subagent waited=${value?.waited ? 'true' : 'false'}, timedOut=${Boolean(value?.timedOut)}, count=${members.length}`
    + (value?.waited ? '' : '（仅状态快照，未阻塞）');

  const lines = [header];
  for (const member of members) {
    lines.push(formatMemberSummary(member, { maxOutputChars: 600 }));
  }

  return [{ type: 'text', text: lines.join('\n') }];
}

/**
 * Register the 5 Lead-only orchestration tools on ctx.tools.
 * All schemas adhere strictly to @deepseek-ai/dsh-tools json-schema subset.
 * @param {any} ctx
 * @param {import('./runtime.js').CrewRuntime} runtime
 * @returns {() => void} disposer
 */
export function registerHubTools(ctx, runtime) {
  const toolsSvc = getService(ctx, 'tools');
  if (!toolsSvc || typeof toolsSvc.register !== 'function') {
    throw new Error('dsh-subagent-hub: tools service is unavailable');
  }

  const spawnTool = {
    name: 'spawn_subagent',
    description:
      'Spawn an asynchronous role-based subagent (explorer, implementer, verifier, reviewer, architect, writer) '
      + 'with Lead-selected model/effort and bounded cross-pool handoff fallback. Returns immediately without blocking the turn.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['role', 'task'],
      properties: {
        role: {
          type: 'string',
          description: 'Unified role id: explorer | implementer | verifier | reviewer | architect | writer',
        },
        task: {
          type: 'string',
          description: 'Self-contained task prompt including scope, target paths, and context.',
        },
        model: {
          type: 'string',
          description: 'Optional "provider/model" from opencode-go or antigravity. Text tasks forbid opencode-go (ds).',
        },
        effort: {
          type: 'string',
          description: 'Optional reasoning effort (low|medium|high|xhigh|max). Forbidden on gemini-pro-orchestrator*.',
        },
        taskKind: {
          type: 'string',
          enum: ['code', 'text', 'review', 'general'],
          description: 'Task kind; "text" strictly forbids opencode-go (ds).',
        },
        context: {
          type: 'string',
          enum: ['fresh', 'fork'],
          description: 'Context mode; defaults to the role defaultContext.',
        },
        name: {
          type: 'string',
          description: 'Optional lowercase kebab member name (1-32 chars, not "lead").',
        },
        acceptance: {
          type: 'string',
          description: 'Explicit verification criteria and required evidence.',
        },
        fallbackChain: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional bounded cross-pool fallback list (e.g. ["antigravity/gemini-4-neon"]).',
        },
        overrideReason: {
          type: 'string',
          description: 'Reason when overriding a role-default-fallback model.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'childId', 'role', 'provider', 'model', 'effort', 'pool', 'taskKind', 'forbidDs', 'fallbackChain', 'enforcement'],
        properties: {
          name: { type: 'string' },
          childId: { type: 'string' },
          role: { type: 'string' },
          provider: { type: 'string' },
          model: { type: 'string' },
          effort: { type: 'string' },
          pool: { type: 'string' },
          taskKind: { type: 'string' },
          forbidDs: { type: 'boolean' },
          fallbackChain: { type: 'array', items: { type: 'string' } },
          enforcement: { type: 'string', enum: ['hard', 'soft'] },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `spawned ${value.name} (${value.role} -> ${value.provider}/${value.model}${value.effort ? ` @ ${value.effort}` : ''}, fallback=[${value.fallbackChain.join(', ')}], enforcement=${value.enforcement}). `
          + '已异步派出：请立即结束本轮，不要调用 wait_subagent；子代理完成通知会自动唤醒你。',
      }],
    },
    async execute(args, exec) {
      const cwd = exec?.agent?.cwd || exec?.agent?.session?.header?.cwd || '';
      return runtime.spawnSubagent(args, {
        parentAgent: exec?.agent,
        cwd,
        signal: exec?.signal,
      });
    },
  };

  const listTool = {
    name: 'list_subagents',
    description:
      'List all active and historical subagents (Lead model vs actual current model, routeHistory), '
      + 'plus available unified roles and allowlisted models.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        includeRoles: { type: 'boolean' },
        includeModels: { type: 'boolean' },
        includeHistory: { type: 'boolean' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        required: ['members'],
        properties: {
          members: { type: 'array', items: { type: 'object', additionalProperties: true } },
          history: { type: 'array', items: { type: 'object', additionalProperties: true } },
          roles: { type: 'array', items: { type: 'object', additionalProperties: true } },
          availableModels: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: renderListSubagents,
    },
    async execute(args = {}, exec) {
      assertLeadCaller(exec, 'list_subagents');
      const cwd = exec?.agent?.cwd || exec?.agent?.session?.header?.cwd || '';
      return runtime.listSubagentsSnapshot({
        includeRoles: args.includeRoles ?? true,
        includeModels: args.includeModels ?? false,
        includeHistory: args.includeHistory ?? true,
        cwd,
      });
    },
  };

  const sendTool = {
    name: 'send_subagent',
    description: 'Send a follow-up message to a subagent by name (automatically routes to its latest handoff childId).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'message'],
      properties: {
        name: { type: 'string' },
        message: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'childId', 'routedBy', 'currentModel'],
        properties: {
          name: { type: 'string' },
          childId: { type: 'string' },
          messageId: { type: 'string' },
          routedBy: { type: 'string' },
          currentModel: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `delivered message to ${value.name} (${value.currentModel}) via ${value.routedBy}`,
      }],
    },
    async execute(args, exec) {
      assertLeadCaller(exec, 'send_subagent');
      return runtime.sendSubagent({
        name: args.name,
        message: args.message,
        sender: exec?.agent,
        signal: exec?.signal,
      });
    },
  };

  const waitTool = {
    name: 'wait_subagent',
    description:
      'Read subagent status. Non-blocking by default: returns the current snapshot immediately. '
      + 'Do NOT use it to poll after spawn_subagent — end the turn and let completion notices wake you. '
      + 'Only set block:true when the user explicitly asks to wait for completion; blocking is capped at 60s.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        names: {
          type: 'array',
          items: { type: 'string' },
        },
        timeoutMs: {
          type: 'integer',
          description: 'Max wait milliseconds when block:true (default and hard cap 60000).',
        },
        block: {
          type: 'boolean',
          description: 'Default false: immediate status snapshot. Use true only when the user explicitly asks to block until completion.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['waited', 'timedOut', 'members'],
        properties: {
          waited: { type: 'boolean' },
          timedOut: { type: 'boolean' },
          members: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: renderWaitSubagent,
    },
    async execute(args = {}, exec) {
      assertLeadCaller(exec, 'wait_subagent');
      return runtime.waitSubagent({
        names: args.names,
        timeoutMs: args.timeoutMs ?? 60000,
        block: Boolean(args.block),
        signal: exec?.signal,
      });
    },
  };

  const stopTool = {
    name: 'stop_subagent',
    description: 'Interrupt a running subagent and cancel automatic fallback for it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        required: ['name', 'status'],
        properties: {
          name: { type: 'string' },
          status: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `stopped ${value.name} (fallback cancelled)`,
      }],
    },
    async execute(args, exec) {
      assertLeadCaller(exec, 'stop_subagent');
      const authority = exec?.agent
        ? { kind: 'ancestor', agent: exec.agent }
        : { kind: 'user' };
      return runtime.stopSubagent({ name: args.name, authority });
    },
  };

  const disposers = [
    toolsSvc.register(spawnTool, LEAD_ONLY_OPTION),
    toolsSvc.register(listTool, LEAD_ONLY_OPTION),
    toolsSvc.register(sendTool, LEAD_ONLY_OPTION),
    toolsSvc.register(waitTool, LEAD_ONLY_OPTION),
    toolsSvc.register(stopTool, LEAD_ONLY_OPTION),
  ];

  // DSH 0.4.0-rc.2 dsh-tools register(tool) ignores the legacy 2nd `{ when }` argument.
  // Keep global registration on root ctx.tools (so Lead and dsh-agy-link MCP bridge see all 5 tools),
  // and restrict these 5 tools on every non-Lead child agent via scoped agent.ctx.tools.restrict().
  const masks = new Map();
  const restrictSubagentTools = (agent) => {
    if (!agent || isLeadAgent(agent) || masks.has(agent)) return;
    const agentTools = getService(agent?.ctx, 'tools') ?? agent?.ctx?.tools;
    if (!agentTools || typeof agentTools.restrict !== 'function') return;
    try {
      const lift = agentTools.restrict({ deny: [...HUB_TOOL_NAMES] });
      masks.set(agent, lift);
    } catch {
      // Degrade gracefully if scoped restrict() is unavailable; execute() still guards with isLeadAgent().
    }
  };

  const agentsSvc = getService(ctx, 'agents');
  if (agentsSvc && typeof agentsSvc.list === 'function') {
    try {
      for (const existing of agentsSvc.list() ?? []) {
        restrictSubagentTools(existing);
      }
    } catch {
      // Ignore startup agent list errors.
    }
  }

  const offCreated = typeof ctx?.on === 'function'
    ? ctx.on('agent/created', ({ agent } = {}) => {
      restrictSubagentTools(agent);
    }, { global: true })
    : null;

  const offDisposed = typeof ctx?.on === 'function'
    ? ctx.on('agent/disposed', ({ agent } = {}) => {
      const lift = masks.get(agent);
      masks.delete(agent);
      if (typeof lift === 'function') lift();
    }, { global: true })
    : null;

  return () => {
    if (typeof offDisposed === 'function') offDisposed();
    if (typeof offCreated === 'function') offCreated();
    for (const lift of masks.values()) {
      if (typeof lift === 'function') lift();
    }
    masks.clear();
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose();
    }
  };
}
