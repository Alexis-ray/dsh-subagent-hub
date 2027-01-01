import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig } from './policy.js';
import { atomicWriteJson, resolveHubDir, stripBom } from './utils.js';

const PACKAGE_DEFAULTS_ROLES_DIR = fileURLToPath(new URL('../defaults/roles', import.meta.url));

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  allowedProviders: ['opencode-go', 'antigravity'],
  forbiddenProviders: ['deepseek-official', 'lacanien-gpt'],
  limits: {
    maxConcurrentTotal: 4,
    maxConcurrentAntigravity: 2,
  },
  defaultFallbacks: {
    claude: [
      { model: 'antigravity/gemini-4-neon', effort: 'high' },
      { model: 'opencode-go/deepseek-v4.1-flash', effort: 'max' },
    ],
    gemini: [
      { model: 'opencode-go/deepseek-v4.1-flash', effort: 'max' },
    ],
    deepseek: [],
  },
  textFallbacks: {
    claude: [
      { model: 'antigravity/gemini-4-neon', effort: 'high' },
    ],
    gemini: [],
  },
  roles: {
    explorer: { defaultModel: 'opencode-go/deepseek-v4.1-flash', defaultEffort: 'max', selectionPolicy: 'role-default-fallback', forbidDs: false, fallbackChain: null },
    implementer: { defaultModel: null, defaultEffort: null, selectionPolicy: 'lead-preferred', forbidDs: false, fallbackChain: null },
    verifier: { defaultModel: 'opencode-go/deepseek-v4.1-flash', defaultEffort: 'max', selectionPolicy: 'role-default-fallback', forbidDs: false, fallbackChain: null },
    reviewer: { defaultModel: 'antigravity/claude-sonnet-5-5', defaultEffort: 'high', selectionPolicy: 'role-default-fallback', forbidDs: false, fallbackChain: null },
    architect: { defaultModel: null, defaultEffort: null, selectionPolicy: 'lead-preferred', forbidDs: true, fallbackChain: null },
    writer: { defaultModel: 'antigravity/gemini-helium', defaultEffort: 'high', selectionPolicy: 'role-default-fallback', forbidDs: true, fallbackChain: null },
  },
});

export function cloneDefaultConfig() {
  return structuredClone(DEFAULT_CONFIG);
}

export function resolveConfigPath({ dshHome, configPath } = {}) {
  if (typeof configPath === 'string' && configPath.trim() !== '') {
    return path.resolve(configPath.trim());
  }
  return path.join(resolveHubDir(dshHome), 'config.json');
}

async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensure ~/.dsh/subagent-hub/config.json and roles/*.md defaults exist without
 * ever overwriting user-customized files.
 * @param {{ dshHome?: string, configPath?: string, defaultsDir?: string }} [options]
 */
export async function ensureHubInitialized(options = {}) {
  const { dshHome, configPath, defaultsDir = PACKAGE_DEFAULTS_ROLES_DIR } = options;
  const resolvedConfigPath = resolveConfigPath({ dshHome, configPath });
  const hubDir = path.dirname(resolvedConfigPath);
  const rolesDir = path.join(hubDir, 'roles');

  await mkdir(rolesDir, { recursive: true });

  let createdConfig = false;
  if (!(await pathExists(resolvedConfigPath))) {
    await atomicWriteJson(resolvedConfigPath, cloneDefaultConfig());
    createdConfig = true;
  }

  const copiedRoles = [];
  let defaultFiles = [];
  try {
    defaultFiles = await readdir(defaultsDir, { withFileTypes: true });
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }

  for (const entry of defaultFiles) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const src = path.join(defaultsDir, entry.name);
    const dst = path.join(rolesDir, entry.name);
    if (!(await pathExists(dst))) {
      await copyFile(src, dst);
      copiedRoles.push(entry.name);
    }
  }

  return { configPath: resolvedConfigPath, rolesDir, createdConfig, copiedRoles };
}

/**
 * Read and validate config.json (falling back to DEFAULT_CONFIG if absent).
 * @param {{ dshHome?: string, configPath?: string }} [options]
 */
export async function loadConfig(options = {}) {
  const target = resolveConfigPath(options);
  try {
    const raw = await readFile(target, 'utf8');
    const parsed = JSON.parse(stripBom(raw));
    return validateConfig(parsed);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return validateConfig(cloneDefaultConfig());
    }
    throw err;
  }
}

/**
 * Validate config via policy engine and atomically persist as UTF-8 without BOM.
 * @param {{ config: unknown, dshHome?: string, configPath?: string }} options
 */
export async function saveConfig({ config, dshHome, configPath }) {
  const validated = validateConfig(config);
  const target = resolveConfigPath({ dshHome, configPath });
  await atomicWriteJson(target, validated);
  return validated;
}
