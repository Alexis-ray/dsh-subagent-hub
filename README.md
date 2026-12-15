# dsh-subagent-hub

DSH 统一角色子代理编排中心（适配 `DSH NEXT 2.0.24-next` / `@deepseek-ai/dsh* 0.2.2-rc.5`）。

## 核心特性

1. **6 个统一角色（默认模型初始留空，由 Lead 按任务灵活选模）**：
   - `explorer`（只读）：代码检索、文档查证、根因定位、多模态检查
   - `implementer`（写）：代码实现、前端样式、重构、按计划逐步实施
   - `verifier`（只读）：独立测试/构建验收与高风险变更安检
   - `reviewer`（只读）：高风险代码与方案跨族独立审查
   - `architect`（只读，`forbidDs: true`）：复杂架构设计、需求分析与实施计划撰写
   - `writer`（写，`forbidDs: true`）：文档、README、报告、中文文案编写润色
2. **三层硬红线守卫**：
   - **白名单与双禁区**：仅允许 `opencode-go` 与 `antigravity`；`deepseek-official` 与 `lacanien-gpt` 绝不进入任何子代理或 Fallback 链（主会话不干涉，用户手动切换自由使用）；
   - **文本编写禁 ds**：`forbidDs: true` 角色或 `taskKind: 'text'` 严禁使用 `opencode-go`（ds），至少选用 `antigravity/gemini-4-hydrogen`；
   - **Orchestrator 无 effort**：`gemini-pro-orchestrator*` 禁传 `reasoningEffort`。
3. **跨池有界 Handoff Fallback**：
   - 严禁同配额池互兜（绝不 Gemini 兜 Gemini 或 Claude 兜 Claude）；
   - 仅允许按 `Claude → Gemini → ds` 跨池顺次接力（文本起手 Gemini 链为空 `[]`），接力前读取子会话 JSONL/`.jsonl.zstd` 彻底剥离 `thinking` / `reasoning` 块防回放崩溃；
   - `stop_subagent` 立即取消后续兜底；`wait_subagent` 默认仅返回状态快照、不阻塞主对话，显式 `block: true` 才等待（上限 60s，`handing_off` 期间透明等待接力收敛）。
4. **Lead-only 5 工具 & 设置页 UI**：
   - 指挥工具：`spawn_subagent`、`list_subagents`、`send_subagent`、`wait_subagent`、`stop_subagent`（仅根 Lead 可见）；
   - 自动向根 Lead 注入派工引导提示词（`subagent-hub:lead-guidance`），子代理不注入递归派工提示；
   - 设置页 **「子代理编排」** 分栏：角色默认模型/策略编辑（热生效）、全局跨池 Fallback 与双禁区面板、子代理实时模型监视器与手动改模。
5. **M4 分层约束 & 动态模型目录**：
   - L2 硬只读（`toolFilter` + `sandboxMode`）仅作用于 API provider（如 `opencode-go`），完整保留 `antigravity` 原生能力；`toolFilter.deny` 与当前已注册工具取交集，避免被 DSH 拒绝未知工具；
   - L3 `agent/request` 瀑布流守门兜底拦截任何伪造的双禁区子代理请求；
   - 动态融合 `ctx.llm` 与 `~/.dsh/agy-link/model-catalog.json` 实时发现新模型（静态 `KNOWN_MODEL_CATALOG` 仅作离线兜底）。
6. **数量限制**：仅保留并发上限（`maxConcurrentTotal: 4`、`maxConcurrentAntigravity: 2`）；不限制累计成员总数与历史记录条数（旧配置残留的 `limits.maxMembers` 会被平滑忽略）。

## 本地挂载与一键回滚（Desktop Profile）

1. 在 `C:\Users\a\.dsh\profiles\desktop\package.json` 的 `dependencies` 与 `dsh.profile.bundles` 中添加 `"dsh-subagent-hub": "link:C:/DSH_workplace/dsh-subagent-hub"`；
2. 建立目录联接 `C:\Users\a\.dsh\profiles\desktop\node_modules\dsh-subagent-hub` → `C:\DSH_workplace\dsh-subagent-hub`；
3. 重启 DSH NEXT。

**回滚**：从桌面 profile 的 `package.json`（及 `pnpm-lock.yaml`）移除 `"dsh-subagent-hub"` 并删除对应联接目录即可。

## 测试与离线校验 CLI

```bash
# 运行全部单元测试
node --test "test/*.test.mjs"

# 校验 ~/.dsh/subagent-hub/config.json 与 roles/*.md
node bin/lint-roles.mjs

# 核验真实子会话 JSONL/.jsonl.zstd 的 request/header 模型路由
node bin/e2e-verify.mjs --session <childId> --expect-provider opencode-go --expect-model deepseek-v4.1-flash
```
