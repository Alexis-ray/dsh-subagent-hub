import { HARD_ALLOWED_PROVIDERS, HARD_FORBIDDEN_PROVIDERS } from './policy.js';
import { getService, isLeadAgent } from './utils.js';

export const LEAD_GUIDANCE_SECTION_NAME = 'subagent-hub:lead-guidance';
export const LEAD_GUIDANCE_SECTION_ORDER = 420;

const FALLBACK_ROLE_SUMMARIES = Object.freeze([
  { id: 'explorer', mode: 'read-only', forbidDs: false, title: '只读调研/代码检索/配置日志巡检/根因定位/多模态检查（默认 ds，禁止浪费 neon；看图带 overrideReason 用 helium）' },
  { id: 'implementer', mode: 'write', forbidDs: false, title: '代码实现/重构/修复/脚本编写（Lead 按复杂度选模）' },
  { id: 'verifier', mode: 'read-only', forbidDs: false, title: '独立测试/构建/核对 diff/安检（默认 ds，PASS/FAIL/BLOCKED）' },
  { id: 'reviewer', mode: 'read-only', forbidDs: false, title: '高风险代码与计划独立审查（默认 claude-sonnet-5-5 @ high，额度用尽再用 gemini-4-neon，[OKAY]/[REJECT]）' },
  { id: 'architect', mode: 'read-only', forbidDs: true, title: '架构设计/需求澄清/实施计划（文本禁 ds，Lead 灵活选模）' },
  { id: 'writer', mode: 'write', forbidDs: true, title: 'README/技术文档/报告/中文文案（文本禁 ds，默认 helium）' },
]);

/**
 * Strip undeclared mustache braces so @deepseek-ai/dsh-system-prompt never throws.
 * @param {string} text
 * @returns {string}
 */
export function sanitizePromptTemplateText(text) {
  return String(text || '').replace(/\{\{/g, '{ {').replace(/\}\}/g, '} }');
}

/**
 * Build concise, high-signal Lead orchestration guidance injected into
 * `agent.ctx.systemPrompt` so both API models and bridged Antigravity models
 * know when and how to delegate via `dsh-subagent-hub` while keeping native abilities.
 *
 * @param {{ config?: any, roles?: Array<any> }} [options]
 * @returns {string}
 */
export function buildLeadGuidance({ config, roles } = {}) {
  const limits = config?.limits || {};
  const maxTotal = Number.isInteger(limits.maxConcurrentTotal) ? limits.maxConcurrentTotal : 4;
  const maxAgy = Number.isInteger(limits.maxConcurrentAntigravity) ? limits.maxConcurrentAntigravity : 2;
  const allowed = Array.isArray(config?.allowedProviders) && config.allowedProviders.length > 0
    ? config.allowedProviders
    : [...HARD_ALLOWED_PROVIDERS];
  const forbidden = Array.isArray(config?.forbiddenProviders) && config.forbiddenProviders.length > 0
    ? config.forbiddenProviders
    : [...HARD_FORBIDDEN_PROVIDERS];

  const validRoles = Array.isArray(roles) ? roles.filter((r) => r && r.valid !== false && r.id) : [];
  const roleList = validRoles.length > 0
    ? validRoles.map((r) => ({
      id: r.id,
      mode: r.mode || 'read-only',
      forbidDs: Boolean(r.forbidDs),
      title: r.when || r.description || r.title || r.id,
    }))
    : FALLBACK_ROLE_SUMMARIES;

  const roleLines = roleList.map((r) => {
    const modeTag = r.mode === 'write' ? '写' : '只读';
    const dsTag = r.forbidDs ? '，硬禁 ds' : '';
    return `- \`${r.id}\`（${modeTag}${dsTag}）：${r.title}`;
  });

  const raw = [
    '## DSH 主控派工中心（dsh-subagent-hub）',
    '',
    '你是当前会话的 **DSH 全能主控（Lead）**。',
    '- **默认派工原则**：仅亲自直做特别简单的小任务（纯问答、只读查状态、单文件阅读、单一文件内几行极简微调，或用户明确要求你自己改）；凡涉及**功能实现、多文件修改、代码重构、复杂排错与深度调研、架构设计、文档撰写、测试构建与独立审查**，必须主动拆解并通过 DSH 工具 `spawn_subagent` 委派给子代理协作完成，不要在主会话大包大揽硬写。',
    '- **保留 Antigravity 原生能力 + 明确分工**：在 Antigravity（Gemini / Claude）会话中，你可以继续自由使用原生文件/终端/多模态读图、原生生图（`image-generator`）或专项浏览器能力；但凡涉及 **DSH 角色化多任务分工与跨模型/跨池编排**，优先调用 DSH MCP 服务（`dsh-tools-*`）上的 `spawn_subagent` 等 5 个工具，而非原生通用子代理，以便接入统一角色、双禁区/文本禁 ds 护栏、跨池有界 Fallback 与 DSH 顶部「子智能体」状态面板。',
    '',
    '### 5 个 Lead 编排工具（Antigravity 会话通过 `dsh-tools-*` MCP 调用）',
    '- `spawn_subagent({ role, task, model?, effort?, taskKind?, context?, name?, acceptance?, fallbackChain?, overrideReason? })`：异步启动角色化子代理并立刻返回，不阻塞主对话；`task` 与 `acceptance` 必须写清目标背景、有界写集、验收标准与允许/禁止范围。',
    '- `list_subagents({ includeRoles?, includeModels?, includeHistory? })`：查看成员状态、选定模型 vs 实际模型、接力轨迹与可用角色/白名单模型。',
    '- `send_subagent({ name, message })`：向指定成员续派消息（自动路由至跨池接力后的最新实例）。',
    '- `wait_subagent({ names?, timeoutMs?, block? })`：默认只返回状态快照、**不阻塞**；禁止在 spawn 后同轮调用或轮询。正常流程是派出后立刻简短汇报并结束本轮，子代理完成通知会自动唤醒你。只有用户明确要求「阻塞等它完成再继续」时才传 `block: true`（上限 60s）。',
    '- `stop_subagent({ name })`：中断子代理并取消其自动 Fallback。',
    '',
    '### 统一角色目录',
    ...roleLines,
    '',
    '### 路由、禁区与并发纪律',
    `- **派工白名单**：仅允许 \`${allowed.join('` / `')}\`；**硬禁区**：\`${forbidden.join('` / `')}\` 绝对禁止用于任何子代理或 Fallback。`,
    '- **默认路由表与额度纪律**：',
    '  - `explorer` / `verifier` 默认 `opencode-go/deepseek-v4.1-flash`（max，`role-default-fallback`）：纯代码/配置/日志巡检、测试构建验收一律默认 ds，**禁止浪费 neon**；仅多模态看图/PDF 读图才为 `explorer` 带 `overrideReason` 选用 `antigravity/gemini-helium`。',
    '  - `reviewer` 默认 `antigravity/claude-sonnet-5-5`（high，`role-default-fallback`）：Claude 额度用尽时跨池自动降级（首跳 `antigravity/gemini-4-neon`）或手动切换 `antigravity/gemini-4-neon`；普通低风险审查也可带 `overrideReason` 降级 `antigravity/gemini-4-neon`；仅按需在高风险代码/架构/方案审查时调用。',
    '  - **文本编写禁 ds**：`architect` / `writer` 及所有 `taskKind: "text"`（文档、报告、方案、润色）严禁使用 `opencode-go`（ds），至少选用 `antigravity/gemini-helium`（`hydrogen` 上位替代）；`writer` 默认 `antigravity/gemini-helium`（high，`role-default-fallback`），常规文档/报告/润色直接用默认、无需指定 model，仅高质量长文/复杂综合改写才带 `overrideReason` 升 `antigravity/gemini-4-neon`（缺 `overrideReason` 策略会忽略指定 model、仍按默认 helium）。',
    '  - `implementer` / `architect` 保持 `lead-preferred`：简单代码小改可用 `opencode-go/deepseek-v4.1-flash`；复杂编码/架构设计/疑难重构仍用 `antigravity/gemini-4-neon`（`helium` 不可替代 `neon`）。',
    `- **并发与验收**：同一批总并发上限 \`${maxTotal}\`（Antigravity 上限 \`${maxAgy}\`），写集不相交才并发；子代理不可再派子代理；任何写入任务完成后必须跟一跳 \`verifier\` 或由 Lead 只读核对并跑验收命令。`,
  ].join('\n');

  return sanitizePromptTemplateText(raw);
}

/**
 * Attach Lead-only orchestration guidance to `agent.ctx.systemPrompt` on `agent/created`.
 * Subagents (`delegationDepth > 0`) are skipped so they never attempt recursive delegation.
 *
 * @param {{ ctx: any, runtime: import('./runtime.js').CrewRuntime, logger?: any }} params
 * @returns {() => void}
 */
export function installLeadGuidanceHook({ ctx, runtime, logger = console }) {
  if (!ctx || typeof ctx.on !== 'function') {
    return () => {};
  }

  return ctx.on('agent/created', async ({ agent, signal }) => {
    try {
      if (!isLeadAgent(agent)) return undefined;
      const systemPromptSvc = getService(agent?.ctx, 'systemPrompt') ?? agent?.ctx?.systemPrompt;
      if (!systemPromptSvc || typeof systemPromptSvc.section !== 'function') {
        return undefined;
      }

      let cwd = agent?.cwd || agent?.session?.header?.cwd || '';
      if (!cwd) {
        const wdSvc = getService(ctx, 'workingDirectory');
        if (wdSvc && typeof wdSvc.ensure === 'function') {
          try {
            cwd = (await wdSvc.ensure(agent, signal)) || '';
          } catch {
            cwd = '';
          }
        }
      }

      let roles = [];
      try {
        if (runtime?.roleRegistry && typeof runtime.roleRegistry.load === 'function') {
          const loaded = await runtime.roleRegistry.load({
            dshHome: runtime.dshHome,
            cwd,
            defaultsDir: runtime.defaultsDir,
            fallbackToDefaults: true,
          });
          if (Array.isArray(loaded?.roles)) {
            roles = loaded.roles;
          }
        }
      } catch {
        roles = [];
      }

      const text = buildLeadGuidance({ config: runtime?.config, roles });
      if (text) {
        systemPromptSvc.section({
          name: LEAD_GUIDANCE_SECTION_NAME,
          order: LEAD_GUIDANCE_SECTION_ORDER,
          text,
        });
      }
    } catch (err) {
      logger?.warn?.(`[dsh-subagent-hub] failed to attach lead guidance section: ${err?.message || String(err)}`);
    }
    return undefined;
  });
}
