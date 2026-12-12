import { getService, isLeadAgent } from './utils.js';

const LEAD_ONLY_OPTION = {
  when: ({ agent }) => isLeadAgent(agent),
};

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
        text: `spawned ${value.name} (${value.role} -> ${value.provider}/${value.model}${value.effort ? ` @ ${value.effort}` : ''}, fallback=[${value.fallbackChain.join(', ')}], enforcement=${value.enforcement})`,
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
      render: (_args, value) => [{
        type: 'text',
        text: `subagents: ${value.members.length} tracked`
          + (value.roles ? `, ${value.roles.length} roles` : '')
          + (value.availableModels ? `, ${value.availableModels.length} allowlisted models` : ''),
      }],
    },
    async execute(args = {}, exec) {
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
      'Wait for subagents to finish (transparently waits across handing_off transitions without reporting premature failure).',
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
          description: 'Max wait milliseconds (default 60000).',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['timedOut', 'members'],
        properties: {
          timedOut: { type: 'boolean' },
          members: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `wait_subagent timedOut=${value.timedOut}, count=${value.members.length}`,
      }],
    },
    async execute(args = {}, exec) {
      return runtime.waitSubagent({
        names: args.names,
        timeoutMs: args.timeoutMs ?? 60000,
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

  return () => {
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose();
    }
  };
}
