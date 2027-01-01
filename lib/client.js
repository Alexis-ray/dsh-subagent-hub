window.__ModuleLoader__.load({
  id: 'dsh-subagent-hub',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const React = require('react');
    const h = React.createElement;

    const STYLE_ID = 'dsh-subagent-hub-style';
    const BASE_PATH = '/plugins/subagent-hub';

    const PANEL_CSS = `
.dsh-hub-root {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--dsw-alias-label-primary, #e6edf3);
  font-size: 13px;
  line-height: 1.5;
}
.dsh-hub-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 10px;
}
.dsh-hub-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.dsh-hub-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary, #8b949e);
}
.dsh-hub-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}
.dsh-hub-btn {
  height: 30px;
  padding: 0 12px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.35));
  background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,0.1));
  color: var(--dsw-alias-label-primary, #e6edf3);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.dsh-hub-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.22));
}
.dsh-hub-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.dsh-hub-btn-primary {
  border-color: var(--dsw-alias-state-business-primary, #4f8cff);
  color: var(--dsw-alias-state-business-primary, #60a5fa);
}
.dsh-hub-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-module-platform, rgba(128,128,128,0.06));
}
.dsh-hub-section-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.dsh-hub-ban-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid rgba(239, 68, 68, 0.45);
  background: rgba(239, 68, 68, 0.08);
  font-size: 12px;
}
.dsh-hub-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3));
  color: var(--dsw-alias-label-secondary, #9ea7b3);
}
.dsh-hub-tag-danger {
  border-color: rgba(239, 68, 68, 0.55);
  color: #f87171;
}
.dsh-hub-tag-warn {
  border-color: rgba(245, 158, 11, 0.55);
  color: #fbbf24;
}
.dsh-hub-tag-ok {
  border-color: rgba(34, 197, 94, 0.5);
  color: #4ade80;
}
.dsh-hub-tag-accent {
  border-color: rgba(79, 140, 255, 0.5);
  color: #60a5fa;
}
.dsh-hub-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.dsh-hub-table th, .dsh-hub-table td {
  text-align: left;
  padding: 8px 6px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  vertical-align: top;
}
.dsh-hub-table th {
  color: var(--dsw-alias-label-tertiary, #8b949e);
  font-weight: 500;
}
.dsh-hub-select, .dsh-hub-input {
  height: 28px;
  padding: 0 7px;
  border-radius: 6px;
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.35));
  background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,0.1));
  color: var(--dsw-alias-label-primary, #e6edf3);
  font: inherit;
  font-size: 12px;
}
.dsh-hub-row-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}
.dsh-hub-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dsh-hub-label {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #8b949e);
}
.dsh-hub-error {
  padding: 8px 10px;
  border-radius: 6px;
  border: 0.5px solid rgba(239, 68, 68, 0.5);
  background: rgba(239, 68, 68, 0.12);
  color: #fca5a5;
  font-size: 12px;
}
.dsh-hub-ok {
  padding: 8px 10px;
  border-radius: 6px;
  border: 0.5px solid rgba(34, 197, 94, 0.5);
  background: rgba(34, 197, 94, 0.12);
  color: #86efac;
  font-size: 12px;
}
.dsh-hub-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}
.dsh-hub-muted {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #8b949e);
}
`;

    function getApiOrigin() {
      if (typeof window !== 'undefined' && window.location?.origin) {
        const o = window.location.origin;
        if (o && o !== 'null' && o !== 'file://') return o;
      }
      return '';
    }

    async function apiRequest(subPath, options = {}) {
      const res = await fetch(`${getApiOrigin()}${BASE_PATH}${subPath}`, {
        cache: 'no-store',
        ...options,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      return data;
    }

    function ensureStyleTag() {
      if (typeof document === 'undefined' || !document.head) return () => {};
      let styleEl = document.getElementById(STYLE_ID);
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.setAttribute('data-plugin', 'dsh-subagent-hub');
        styleEl.textContent = PANEL_CSS;
        document.head.appendChild(styleEl);
      }
      return () => {
        const existing = document.getElementById(STYLE_ID);
        if (existing?.parentNode) existing.parentNode.removeChild(existing);
      };
    }

    function quotaPoolOf(fullModel) {
      if (!fullModel) return '';
      if (fullModel.startsWith('opencode-go/')) return 'deepseek';
      if (fullModel.startsWith('antigravity/claude-')) return 'claude';
      if (fullModel.startsWith('antigravity/gemini-')) return 'gemini';
      return '';
    }

    function statusTagClass(status) {
      if (status === 'completed') return 'dsh-hub-tag dsh-hub-tag-ok';
      if (status === 'active') return 'dsh-hub-tag dsh-hub-tag-accent';
      if (status === 'handing_off') return 'dsh-hub-tag dsh-hub-tag-warn';
      if (status === 'failed') return 'dsh-hub-tag dsh-hub-tag-danger';
      return 'dsh-hub-tag';
    }

    function statusText(status) {
      if (status === 'active') return '运行中';
      if (status === 'handing_off') return '接力中';
      if (status === 'completed') return '已完成';
      if (status === 'stopped') return '已停止';
      if (status === 'failed') return '失败';
      return status || '未知';
    }

    function SubagentHubIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg',
        'aria-hidden': 'true',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
      h('circle', { cx: 8, cy: 3.2, r: 1.6 }),
      h('circle', { cx: 3.4, cy: 12.2, r: 1.5 }),
      h('circle', { cx: 12.6, cy: 12.2, r: 1.5 }),
      h('path', { d: 'M 7.1 4.6 L 4.2 10.8' }),
      h('path', { d: 'M 8.9 4.6 L 11.8 10.8' }),
      h('path', { d: 'M 4.9 12.2 L 11.1 12.2' }));
    }

    function createHubSectionComponent() {
      return function SubagentHubSection() {
        const [state, setState] = React.useState(null);
        const [draftConfig, setDraftConfig] = React.useState(null);
        const [loading, setLoading] = React.useState(true);
        const [saving, setSaving] = React.useState(false);
        const [error, setError] = React.useState('');
        const [notice, setNotice] = React.useState('');
        const [overrideTarget, setOverrideTarget] = React.useState({});

        const loadState = React.useCallback(async () => {
          setLoading(true);
          setError('');
          try {
            const data = await apiRequest('/state');
            setState(data);
            setDraftConfig(structuredClone(data.config));
          } catch (err) {
            setError(err?.message || String(err));
          } finally {
            setLoading(false);
          }
        }, []);

        React.useEffect(() => {
          loadState();
        }, [loadState]);

        const models = state?.availableModels ?? [];
        const modelByFull = new Map(models.map((m) => [m.full, m]));
        const roles = state?.roles ?? [];

        const groupedModels = [
          { pool: 'deepseek', label: 'DeepSeek (opencode-go)', items: models.filter((m) => m.pool === 'deepseek') },
          { pool: 'gemini', label: 'Gemini (antigravity)', items: models.filter((m) => m.pool === 'gemini') },
          { pool: 'claude', label: 'Claude (antigravity)', items: models.filter((m) => m.pool === 'claude') },
        ].filter((g) => g.items.length > 0);

        const updateRoleDraft = (roleId, patch) => {
          setNotice('');
          setError('');
          setDraftConfig((prev) => {
            const next = structuredClone(prev);
            next.roles = next.roles || {};
            next.roles[roleId] = {
              defaultModel: null,
              defaultEffort: null,
              selectionPolicy: 'lead-preferred',
              forbidDs: false,
              fallbackChain: null,
              ...(next.roles[roleId] || {}),
              ...patch,
            };
            return next;
          });
        };

        const updatePoolFallbackDraft = (kind, pool, idx, modelFull) => {
          setNotice('');
          setError('');
          setDraftConfig((prev) => {
            const next = structuredClone(prev);
            const bucket = kind === 'text' ? next.textFallbacks : next.defaultFallbacks;
            const list = [...(bucket[pool] || [])];
            if (!modelFull) {
              list.splice(idx, 1);
            } else {
              const info = modelByFull.get(modelFull);
              list[idx] = {
                model: modelFull,
                ...(info?.defaultEffort ? { effort: info.defaultEffort } : {}),
              };
            }
            bucket[pool] = list;
            return next;
          });
        };

        const addPoolFallbackSlot = (kind, pool, defaultFull) => {
          setDraftConfig((prev) => {
            const next = structuredClone(prev);
            const bucket = kind === 'text' ? next.textFallbacks : next.defaultFallbacks;
            const list = [...(bucket[pool] || [])];
            const info = modelByFull.get(defaultFull);
            list.push({
              model: defaultFull,
              ...(info?.defaultEffort ? { effort: info.defaultEffort } : {}),
            });
            bucket[pool] = list;
            return next;
          });
        };

        const handleSaveConfig = async () => {
          if (!draftConfig) return;
          setSaving(true);
          setError('');
          setNotice('');
          try {
            const res = await apiRequest('/config', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(draftConfig),
            });
            setDraftConfig(structuredClone(res.config));
            setState((prev) => (prev ? { ...prev, config: res.config } : prev));
            setNotice('配置已校验并保存，热生效于下一次 spawn_subagent。');
          } catch (err) {
            setError(`保存被策略拦截：${err?.message || String(err)}`);
          } finally {
            setSaving(false);
          }
        };

        const handleOverrideMember = async (memberName) => {
          const picked = overrideTarget[memberName];
          if (!picked?.model) return;
          setError('');
          setNotice('');
          try {
            const res = await apiRequest(`/members/${encodeURIComponent(memberName)}/override`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: picked.model, effort: picked.effort || undefined }),
            });
            setNotice(`已为 ${memberName} 预设下次续聊模型：${res.member?.overrideModel}`);
            await loadState();
          } catch (err) {
            setError(`改模被拦截：${err?.message || String(err)}`);
          }
        };

        const allMembers = [...(state?.members ?? []), ...(state?.history ?? [])];

        return h('div', { className: 'dsh-hub-root' },
          h('div', { className: 'dsh-hub-header' },
            h('div', null,
              h('h2', { className: 'dsh-hub-title' }, '子代理编排 (Subagent Hub)'),
              h('p', { className: 'dsh-hub-subtitle' },
                '统一 6 角色模型策略、跨池有界 Handoff 兜底与子代理实时模型监视器。')),
            h('div', { className: 'dsh-hub-actions' },
              h('button', {
                type: 'button',
                className: 'dsh-hub-btn',
                onClick: loadState,
                disabled: loading,
              }, loading ? '刷新中...' : '刷新状态'),
              h('button', {
                type: 'button',
                className: 'dsh-hub-btn dsh-hub-btn-primary',
                onClick: handleSaveConfig,
                disabled: saving || !draftConfig,
              }, saving ? '校验保存中...' : '保存配置'))),

          error && h('div', { className: 'dsh-hub-error' }, error),
          notice && h('div', { className: 'dsh-hub-ok' }, notice),

          // Block 1: Role defaults & policies table
          draftConfig && h('section', { className: 'dsh-hub-card' },
            h('h3', { className: 'dsh-hub-section-title' }, '1. 角色默认模型与选模策略'),
            h('p', { className: 'dsh-hub-muted', style: { margin: 0 } },
              '默认模型留空时由 Lead 按任务梯度灵活指定；文本角色（architect / writer）硬禁 opencode-go (ds)。'),
            h('table', { className: 'dsh-hub-table' },
              h('thead', null,
                h('tr', null,
                  h('th', null, '角色'),
                  h('th', null, '默认模型'),
                  h('th', null, 'Effort'),
                  h('th', null, '决策策略'),
                  h('th', null, '禁 ds'),
                  h('th', null, '自定义 Fallback'))),
              h('tbody', null,
                roles.map((role) => {
                  const rc = draftConfig.roles?.[role.id] || {
                    defaultModel: null,
                    defaultEffort: null,
                    selectionPolicy: 'lead-preferred',
                    forbidDs: role.forbidDs,
                    fallbackChain: null,
                  };
                  const modelMeta = rc.defaultModel ? modelByFull.get(rc.defaultModel) : null;
                  const effortChoices = modelMeta?.efforts || [];
                  const orchestrator = Boolean(modelMeta?.orchestrator);
                  return h('tr', { key: role.id },
                    h('td', null,
                      h('div', { style: { fontWeight: 600 } }, role.id),
                      h('div', { className: 'dsh-hub-muted' }, `${role.title} · ${role.mode}`),
                      !role.valid && h('span', { className: 'dsh-hub-tag dsh-hub-tag-danger' }, '模板异常')),
                    h('td', null,
                      h('select', {
                        className: 'dsh-hub-select',
                        value: rc.defaultModel || '',
                        onChange: (e) => {
                          const val = e.target.value || null;
                          const nextMeta = val ? modelByFull.get(val) : null;
                          updateRoleDraft(role.id, {
                            defaultModel: val,
                            defaultEffort: nextMeta?.orchestrator ? null : (nextMeta?.defaultEffort ?? null),
                          });
                        },
                      },
                      h('option', { value: '' }, '留空：由 Lead 决定'),
                      groupedModels.map((grp) =>
                        h('optgroup', { key: grp.pool, label: grp.label },
                          grp.items
                            .filter((m) => !(rc.forbidDs && m.pool === 'deepseek'))
                            .map((m) => h('option', { key: m.full, value: m.full }, m.full)))))),
                    h('td', null,
                      h('select', {
                        className: 'dsh-hub-select',
                        disabled: !rc.defaultModel || orchestrator,
                        value: orchestrator ? '' : (rc.defaultEffort || ''),
                        onChange: (e) => updateRoleDraft(role.id, { defaultEffort: e.target.value || null }),
                      },
                      h('option', { value: '' }, orchestrator ? '不支持' : '默认'),
                      effortChoices.map((eff) => h('option', { key: eff, value: eff }, eff)))),
                    h('td', null,
                      h('select', {
                        className: 'dsh-hub-select',
                        value: rc.selectionPolicy || 'lead-preferred',
                        onChange: (e) => updateRoleDraft(role.id, { selectionPolicy: e.target.value }),
                      },
                      h('option', { value: 'lead-preferred' }, 'Lead 灵活决定'),
                      h('option', { value: 'role-default-fallback' }, '优先默认'),
                      h('option', { value: 'locked' }, '用户锁定'))),
                    h('td', null,
                      h('input', {
                        type: 'checkbox',
                        checked: Boolean(rc.forbidDs),
                        onChange: (e) => updateRoleDraft(role.id, { forbidDs: Boolean(e.target.checked) }),
                      })),
                    h('td', null,
                      h('input', {
                        type: 'text',
                        className: 'dsh-hub-input',
                        style: { width: '165px' },
                        placeholder: '留空用全局跨池链',
                        value: Array.isArray(rc.fallbackChain) ? rc.fallbackChain.map((c) => c.model || c).join(', ') : '',
                        onChange: (e) => {
                          const raw = e.target.value.trim();
                          if (!raw) {
                            updateRoleDraft(role.id, { fallbackChain: null });
                          } else {
                            const items = raw.split(',').map((s) => s.trim()).filter(Boolean).map((m) => ({ model: m }));
                            updateRoleDraft(role.id, { fallbackChain: items });
                          }
                        },
                      })));
                })))),

          // Block 2: Global Cross-Pool Fallback & Redlines
          draftConfig && h('section', { className: 'dsh-hub-card' },
            h('h3', { className: 'dsh-hub-section-title' }, '2. 全局跨池 Fallback 与硬红线'),
            h('div', { className: 'dsh-hub-ban-bar' },
              h('span', { className: 'dsh-hub-tag dsh-hub-tag-danger' }, '⛔ deepseek-official (仅搜/抓)'),
              h('span', { className: 'dsh-hub-tag dsh-hub-tag-danger' }, '⛔ lacanien-gpt (仅主会话手动 /model)'),
              h('span', { className: 'dsh-hub-tag dsh-hub-tag-warn' }, '铁律：严禁同池互兜 · 文本任务禁 ds · 仅允许 Claude → Gemini → ds')),
            h('div', { className: 'dsh-hub-row-grid' },
              h('div', { className: 'dsh-hub-field' },
                h('span', { className: 'dsh-hub-label' }, '代码/通用：Claude 池兜底链'),
                (draftConfig.defaultFallbacks?.claude || []).map((item, idx) =>
                  h('select', {
                    key: idx,
                    className: 'dsh-hub-select',
                    value: item.model || '',
                    onChange: (e) => updatePoolFallbackDraft('default', 'claude', idx, e.target.value),
                  },
                  h('option', { value: '' }, '移除此项'),
                  models.filter((m) => m.pool !== 'claude').map((m) => h('option', { key: m.full, value: m.full }, m.full)))),
                (draftConfig.defaultFallbacks?.claude || []).length < 2 && h('button', {
                  type: 'button',
                  className: 'dsh-hub-btn',
                  onClick: () => addPoolFallbackSlot('default', 'claude', 'antigravity/gemini-4-neon'),
                }, '+ 添加跨池兜底')),
              h('div', { className: 'dsh-hub-field' },
                h('span', { className: 'dsh-hub-label' }, '代码/通用：Gemini 池兜底链'),
                (draftConfig.defaultFallbacks?.gemini || []).map((item, idx) =>
                  h('select', {
                    key: idx,
                    className: 'dsh-hub-select',
                    value: item.model || '',
                    onChange: (e) => updatePoolFallbackDraft('default', 'gemini', idx, e.target.value),
                  },
                  h('option', { value: '' }, '移除此项'),
                  models.filter((m) => m.pool === 'deepseek').map((m) => h('option', { key: m.full, value: m.full }, m.full)))),
                (draftConfig.defaultFallbacks?.gemini || []).length === 0 && h('button', {
                  type: 'button',
                  className: 'dsh-hub-btn',
                  onClick: () => addPoolFallbackSlot('default', 'gemini', 'opencode-go/deepseek-v4.1-flash'),
                }, '+ 设为 ds 兜底')),
              h('div', { className: 'dsh-hub-field' },
                h('span', { className: 'dsh-hub-label' }, '文本编写：Claude 池兜底（Gemini 起手恒为 []）'),
                (draftConfig.textFallbacks?.claude || []).map((item, idx) =>
                  h('select', {
                    key: idx,
                    className: 'dsh-hub-select',
                    value: item.model || '',
                    onChange: (e) => updatePoolFallbackDraft('text', 'claude', idx, e.target.value),
                  },
                  h('option', { value: '' }, '移除此项'),
                  models.filter((m) => m.pool === 'gemini').map((m) => h('option', { key: m.full, value: m.full }, m.full)))),
                (draftConfig.textFallbacks?.claude || []).length === 0 && h('button', {
                  type: 'button',
                  className: 'dsh-hub-btn',
                  onClick: () => addPoolFallbackSlot('text', 'claude', 'antigravity/gemini-4-neon'),
                }, '+ 添加跨池兜底')))),

          // Block 3: Live & Historical Subagent Monitor
          h('section', { className: 'dsh-hub-card' },
            h('h3', { className: 'dsh-hub-section-title' }, `3. 子代理模型监视器 (${allMembers.length})`),
            allMembers.length === 0
              ? h('div', { className: 'dsh-hub-muted' }, '当前会话尚未派发子代理。')
              : h('table', { className: 'dsh-hub-table' },
                h('thead', null,
                  h('tr', null,
                    h('th', null, '成员 / 角色'),
                    h('th', null, 'Lead 选模 → 当前模型'),
                    h('th', null, '接力轨迹 (routeHistory)'),
                    h('th', null, '状态 / 耗时'),
                    h('th', null, '改模干预'))),
                h('tbody', null,
                  allMembers.map((m) => {
                    const isBusy = m.status === 'active' || m.status === 'handing_off';
                    const pick = overrideTarget[m.name]?.model || m.overrideModel || m.currentModel;
                    return h('tr', { key: m.name },
                      h('td', null,
                        h('div', { style: { fontWeight: 600 } }, m.name),
                        h('div', { className: 'dsh-hub-muted' }, `${m.role} · ${m.taskKind}${m.forbidDs ? ' · 禁ds' : ''}`)),
                      h('td', { className: 'dsh-hub-mono' },
                        h('div', null, `Lead: ${m.leadModel}`),
                        h('div', null, `当前: ${m.currentModel}${m.currentEffort ? ` (${m.currentEffort})` : ''}`),
                        m.overrideModel && h('span', { className: 'dsh-hub-tag dsh-hub-tag-accent' }, `预设下次: ${m.overrideModel}`)),
                      h('td', null,
                        (m.routeHistory || []).length === 0
                          ? h('span', { className: 'dsh-hub-muted' }, '无切换')
                          : m.routeHistory.map((hop, idx) =>
                            h('div', { key: idx, className: 'dsh-hub-tag dsh-hub-tag-warn', style: { marginBottom: '3px' } },
                              `${hop.from} [${hop.reason}] → ${hop.to}`))),
                      h('td', null,
                        h('span', { className: statusTagClass(m.status) }, statusText(m.status)),
                        h('div', { className: 'dsh-hub-muted' }, `${Math.round((m.durationMs || 0) / 1000)}s`)),
                      h('td', null,
                        !isBusy && h('div', { style: { display: 'flex', gap: '4px', alignItems: 'center' } },
                          h('select', {
                            className: 'dsh-hub-select',
                            value: pick,
                            onChange: (e) => setOverrideTarget((prev) => ({
                              ...prev,
                              [m.name]: { ...(prev[m.name] || {}), model: e.target.value },
                            })),
                          }, models
                            .filter((mod) => !(m.forbidDs && mod.pool === 'deepseek'))
                            .map((mod) => h('option', { key: mod.full, value: mod.full }, mod.full))),
                          h('button', {
                            type: 'button',
                            className: 'dsh-hub-btn',
                            onClick: () => handleOverrideMember(m.name),
                          }, '应用'))));
                  })))));
      };
    }

    function apply(ctx) {
      let fallbackDisposeStyle = null;
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => ensureStyleTag(), 'dsh-subagent-hub: style');
      } else {
        fallbackDisposeStyle = ensureStyleTag();
      }

      const Component = createHubSectionComponent();

      const disposeSlot = ctx.slots.inject('settings.section', () => {
        return ctx.slots.register({
          name: 'settings.section',
          id: 'subagent-hub',
          order: 62,
          label: '子代理编排',
        }, Component);
      });

      const disposeIcon = ctx.slots.inject('settings.section.icon', () => {
        return ctx.slots.register({
          name: 'settings.section.icon',
          id: 'subagent-hub',
        }, SubagentHubIcon);
      });

      return () => {
        if (typeof disposeIcon === 'function') disposeIcon();
        if (typeof disposeSlot === 'function') disposeSlot();
        if (typeof fallbackDisposeStyle === 'function') fallbackDisposeStyle();
      };
    }

    exports.name = 'dsh-subagent-hub-client';
    exports.inject = ['slots'];
    exports.apply = apply;
    return module.exports;
  },
});
