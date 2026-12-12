import { mkdir, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Safely retrieve an optional Cordis service without throwing on undeclared
 * property access in Cordis 4.1+.
 * @param {unknown} ctx
 * @param {string} key
 * @returns {any}
 */
export function getService(ctx, key) {
  if (!ctx || typeof ctx !== 'object') return undefined;
  if (typeof ctx.get === 'function') {
    try {
      return ctx.get(key);
    } catch {
      return undefined;
    }
  }
  try {
    return ctx[key];
  } catch {
    return undefined;
  }
}

/**
 * Resolve DSH home directory (~/.dsh or DSH_HOME).
 * @param {string} [dshHome]
 * @returns {string}
 */
export function resolveDshHome(dshHome) {
  if (typeof dshHome === 'string' && dshHome.trim() !== '') {
    return path.resolve(dshHome.trim());
  }
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '') {
    return path.resolve(process.env.DSH_HOME.trim());
  }
  return path.join(os.homedir(), '.dsh');
}

/**
 * Resolve the subagent-hub state directory (~/.dsh/subagent-hub).
 * @param {string} [dshHome]
 * @returns {string}
 */
export function resolveHubDir(dshHome) {
  return path.join(resolveDshHome(dshHome), 'subagent-hub');
}

/**
 * Strip a leading UTF-8 BOM (U+FEFF) if present.
 * @param {string} text
 * @returns {string}
 */
export function stripBom(text) {
  if (typeof text !== 'string') return '';
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
}

/**
 * Canonical filesystem comparison path (case-insensitive on Windows).
 * @param {string | undefined | null} targetPath
 * @returns {string}
 */
export function normalizeFsPath(targetPath) {
  if (typeof targetPath !== 'string' || targetPath.trim() === '') return '';
  const resolved = path.resolve(targetPath.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Atomically write JSON as UTF-8 without BOM via temp file + rename.
 * @param {string} filePath
 * @param {unknown} data
 */
export async function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  await writeFile(tmpPath, payload, 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * Atomically write UTF-8 text without BOM via temp file + rename.
 * @param {string} filePath
 * @param {string} text
 */
export async function atomicWriteText(filePath, text) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  await writeFile(tmpPath, stripBom(text), 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * Determine whether an agent handle is the root Lead agent (delegationDepth === 0).
 * Matches @deepseek-ai/dsh-subagent/depth semantics.
 * @param {any} agent
 * @returns {boolean}
 */
export function isLeadAgent(agent) {
  if (!agent || typeof agent !== 'object') return false;
  const headerDepth = agent?.session?.header?.delegationDepth;
  const optionDepth = agent?.options?.subagentDepth;
  const depth = Math.max(
    typeof headerDepth === 'number' && Number.isFinite(headerDepth) ? headerDepth : 0,
    typeof optionDepth === 'number' && Number.isFinite(optionDepth) ? optionDepth : 0,
  );
  return depth === 0;
}

/**
 * Parse a "provider/model" reference or { provider, model } object.
 * @param {unknown} ref
 * @returns {{ provider: string, model: string, full: string } | null}
 */
export function parseModelRef(ref) {
  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    const slash = trimmed.indexOf('/');
    if (slash <= 0 || slash === trimmed.length - 1) return null;
    const provider = trimmed.slice(0, slash).trim();
    const model = trimmed.slice(slash + 1).trim();
    if (!provider || !model) return null;
    return { provider, model, full: `${provider}/${model}` };
  }
  if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
    const provider = typeof ref.provider === 'string' ? ref.provider.trim() : '';
    const model = typeof ref.model === 'string' ? ref.model.trim() : '';
    if (!provider || !model) return null;
    return { provider, model, full: `${provider}/${model}` };
  }
  return null;
}

/**
 * Safe UTF-8 truncation without splitting surrogate pairs.
 * @param {string} text
 * @param {number} maxBytes
 * @returns {{ content: string, bytes: number, totalBytes: number, truncated: boolean }}
 */
export function truncateUtf8(text, maxBytes) {
  const clean = stripBom(text);
  const totalBytes = Buffer.byteLength(clean, 'utf8');
  if (totalBytes <= maxBytes) {
    return { content: clean, bytes: totalBytes, totalBytes, truncated: false };
  }
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(clean.slice(0, mid), 'utf8') <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  if (lo > 0) {
    const code = clean.charCodeAt(lo - 1);
    if (code >= 0xD800 && code <= 0xDBFF) {
      lo -= 1;
    }
  }
  const content = clean.slice(0, lo);
  return {
    content,
    bytes: Buffer.byteLength(content, 'utf8'),
    totalBytes,
    truncated: true,
  };
}
