import { cloneDefaultConfig, ensureHubInitialized, loadConfig, saveConfig, DEFAULT_CONFIG } from './config.js';
import {
  buildLeadGuidance,
  installLeadGuidanceHook,
  LEAD_GUIDANCE_SECTION_NAME,
  LEAD_GUIDANCE_SECTION_ORDER,
  sanitizePromptTemplateText,
} from './guidance.js';
import { decodeSessionLogBuffer, extractHandoffSummary, findSessionLogFile, readSessionRequestHeaders, stripThinkingToText } from './handoff.js';
import { getRegisteredToolNames, installL2ReadOnlyHook, installL3GuardHook, READ_ONLY_DENIED_TOOLS } from './hooks.js';
import {
  checkProviderAllowed,
  HARD_ALLOWED_PROVIDERS,
  HARD_FORBIDDEN_PROVIDERS,
  isOrchestratorModel,
  KNOWN_MODEL_CATALOG,
  loadAgyCatalogModels,
  PolicyError,
  quotaPoolOf,
  resolveSpawnPolicy,
  validateConfig,
} from './policy.js';
import { loadRoles, parseRoleMarkdown, RoleRegistry } from './roles.js';
import { CrewRuntime } from './runtime.js';
import { HUB_TOOL_NAMES, registerHubTools } from './tools.js';
import { BASE_PATH, createHubHandler, isAllowedOrigin, registerHubRoutes } from './web-route.js';

export const name = 'subagent-hub';
export const inject = ['webServer', 'subagents', 'tools', 'llm'];

export {
  BASE_PATH,
  buildLeadGuidance,
  checkProviderAllowed,
  cloneDefaultConfig,
  createHubHandler,
  CrewRuntime,
  DEFAULT_CONFIG,
  decodeSessionLogBuffer,
  ensureHubInitialized,
  extractHandoffSummary,
  findSessionLogFile,
  getRegisteredToolNames,
  HARD_ALLOWED_PROVIDERS,
  HARD_FORBIDDEN_PROVIDERS,
  HUB_TOOL_NAMES,
  installL2ReadOnlyHook,
  installL3GuardHook,
  installLeadGuidanceHook,
  isAllowedOrigin,
  isOrchestratorModel,
  KNOWN_MODEL_CATALOG,
  LEAD_GUIDANCE_SECTION_NAME,
  LEAD_GUIDANCE_SECTION_ORDER,
  loadAgyCatalogModels,
  loadConfig,
  loadRoles,
  parseRoleMarkdown,
  PolicyError,
  quotaPoolOf,
  READ_ONLY_DENIED_TOOLS,
  readSessionRequestHeaders,
  registerHubRoutes,
  registerHubTools,
  resolveSpawnPolicy,
  RoleRegistry,
  sanitizePromptTemplateText,
  saveConfig,
  stripThinkingToText,
  validateConfig,
};

/**
 * Cordis host plugin entrypoint for dsh-subagent-hub.
 * @param {any} ctx
 * @param {object} [config]
 */
export async function apply(ctx, config = {}) {
  const runtime = new CrewRuntime({
    ctx,
    dshHome: config.dshHome,
    configPath: config.configPath,
    defaultsDir: config.defaultsDir,
  });

  await runtime.init();

  const mountAll = () => {
    const l2 = installL2ReadOnlyHook({ ctx, runtime, logger: ctx?.logger });
    const disposeL3 = installL3GuardHook({ ctx, runtime });
    const disposeGuidance = installLeadGuidanceHook({ ctx, runtime, logger: ctx?.logger });
    const disposeTools = registerHubTools(ctx, runtime);
    const disposeRoutes = registerHubRoutes(ctx, runtime);

    return () => {
      disposeRoutes();
      disposeTools();
      disposeGuidance();
      disposeL3();
      l2.dispose();
    };
  };

  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mountAll, 'dsh-subagent-hub: runtime');
  }
  return mountAll();
}

export default { name, inject, apply };
