import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveHubDir, stripBom } from './utils.js';

const PACKAGE_DEFAULTS_ROLES_DIR = fileURLToPath(new URL('../defaults/roles', import.meta.url));
const VALID_ROLE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const VALID_MODES = new Set(['read-only', 'write']);
const VALID_CONTEXTS = new Set(['fresh', 'fork']);
export const ALLOWED_TEMPLATE_VARS = new Set(['task', 'acceptance', 'cwd', 'role']);

function unquoteScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed
        .slice(1, -1)
        .replace(/\\"/g, '"')
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\\\/g, '\\');
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
  }
  return trimmed;
}

/**
 * Parse a role markdown file with YAML frontmatter.
 * Handles UTF-8 BOM, CRLF/LF, booleans, quoted strings, and block scalars.
 * @param {string} raw
 */
export function parseRoleMarkdown(raw) {
  const clean = stripBom(raw).replace(/\r\n?/g, '\n');
  const match = /^(?:[ \t]*\n)*---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(clean);
  if (!match) {
    return {
      hasFrontmatter: false,
      attributes: {},
      body: clean.trim(),
    };
  }

  const headerLines = match[1].split('\n');
  const body = (match[2] ?? '').trim();
  const attributes = {};

  for (let i = 0; i < headerLines.length; i += 1) {
    const line = headerLines[i];
    if (!line || /^\s*#/.test(line) || /^\s/.test(line)) continue;
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const rest = kv[2].trim();

    if (/^[|>][+-]?$/.test(rest)) {
      const fold = rest.startsWith('>');
      const block = [];
      let baseIndent = null;
      while (i + 1 < headerLines.length) {
        const next = headerLines[i + 1];
        if (next.trim() === '') {
          block.push('');
          i += 1;
          continue;
        }
        const m = /^(\s+)(.*)$/.exec(next);
        if (!m) break;
        if (baseIndent === null) baseIndent = m[1].length;
        block.push(next.slice(Math.min(baseIndent, m[1].length)));
        i += 1;
      }
      attributes[key] = fold ? block.map((l) => l.trim()).join(' ').trim() : block.join('\n').trim();
    } else if (rest !== '') {
      const val = unquoteScalar(rest);
      if (val === 'true') attributes[key] = true;
      else if (val === 'false') attributes[key] = false;
      else attributes[key] = val;
    }
  }

  return { hasFrontmatter: true, attributes, body };
}

/**
 * Find any disallowed {{...}} template placeholders in role prompt text.
 * @param {string} body
 * @returns {string[]}
 */
export function findDisallowedPlaceholders(body) {
  const bad = [];
  for (const match of String(body || '').matchAll(/\{\{([\s\S]*?)\}\}/g)) {
    const token = match[1].trim();
    if (!ALLOWED_TEMPLATE_VARS.has(token)) {
      bad.push(`{{${match[1]}}}`);
    }
  }
  return bad;
}

/**
 * Parse and validate one role file from disk content.
 * @param {{ raw: string, filePath: string, scope: 'user' | 'project' | 'default' }} params
 */
export function buildRoleRecord({ raw, filePath, scope }) {
  const fallbackId = path.basename(filePath, path.extname(filePath)).toLowerCase();
  const parsed = parseRoleMarkdown(raw);
  const errors = [];

  if (!parsed.hasFrontmatter) {
    errors.push('Missing YAML frontmatter delimited by ---');
  }

  const attrs = parsed.attributes;
  const id = typeof attrs.id === 'string' && attrs.id.trim() !== ''
    ? attrs.id.trim()
    : fallbackId;

  if (!VALID_ROLE_ID_RE.test(id)) {
    errors.push(`Invalid role id "${id}" (must match ${String(VALID_ROLE_ID_RE)})`);
  }

  const title = typeof attrs.title === 'string' && attrs.title.trim() !== ''
    ? attrs.title.trim()
    : id;

  const mode = attrs.mode === undefined ? 'read-only' : String(attrs.mode).trim();
  if (!VALID_MODES.has(mode)) {
    errors.push(`Invalid mode "${mode}" (expected read-only or write)`);
  }

  let forbidDs = false;
  if (attrs.forbidDs !== undefined) {
    if (typeof attrs.forbidDs === 'boolean') forbidDs = attrs.forbidDs;
    else errors.push(`forbidDs must be a boolean (got ${JSON.stringify(attrs.forbidDs)})`);
  }

  const defaultContext = attrs.defaultContext === undefined ? 'fresh' : String(attrs.defaultContext).trim();
  if (!VALID_CONTEXTS.has(defaultContext)) {
    errors.push(`Invalid defaultContext "${defaultContext}" (expected fresh or fork)`);
  }

  const when = typeof attrs.when === 'string' ? attrs.when.trim() : '';
  if (!when) {
    errors.push('Missing non-empty "when" routing description');
  }

  const badVars = findDisallowedPlaceholders(parsed.body);
  if (badVars.length > 0) {
    errors.push(`Disallowed template placeholder(s): ${badVars.join(', ')} (allowed: ${[...ALLOWED_TEMPLATE_VARS].join(', ')})`);
  }

  if (!parsed.body) {
    errors.push('Role prompt body cannot be empty');
  }

  return {
    id,
    title,
    mode: VALID_MODES.has(mode) ? mode : 'read-only',
    forbidDs,
    defaultContext: VALID_CONTEXTS.has(defaultContext) ? defaultContext : 'fresh',
    when,
    body: parsed.body,
    scope,
    sourcePath: filePath,
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Role catalog loader with mtime/size incremental file cache and project override support.
 */
export class RoleRegistry {
  constructor() {
    /** @type {Map<string, { mtimeMs: number, size: number, record: any }>} */
    this.fileCache = new Map();
  }

  async readCachedRoleFile(filePath, scope) {
    const st = await stat(filePath);
    const cached = this.fileCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.record.scope === scope) {
      return cached.record;
    }
    const raw = await readFile(filePath, 'utf8');
    const record = buildRoleRecord({ raw, filePath, scope });
    this.fileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, record });
    return record;
  }

  async scanDir(dirPath, scope, diagnostics) {
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        return [];
      }
      diagnostics.push(`roles: cannot scan ${dirPath}: ${err?.message || String(err)}`);
      return [];
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    const records = [];
    for (const entry of entries) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') || !entry.name.toLowerCase().endsWith('.md')) continue;
      const fullPath = path.join(dirPath, entry.name);
      try {
        const record = await this.readCachedRoleFile(fullPath, scope);
        records.push(record);
        if (!record.valid) {
          diagnostics.push(`${fullPath}: ${record.errors.join('; ')}`);
        }
      } catch (err) {
        const fallbackId = path.basename(entry.name, path.extname(entry.name)).toLowerCase();
        const msg = err?.message || String(err);
        diagnostics.push(`${fullPath}: ${msg}`);
        records.push({
          id: fallbackId,
          title: fallbackId,
          mode: 'read-only',
          forbidDs: false,
          defaultContext: 'fresh',
          when: '',
          body: '',
          scope,
          sourcePath: fullPath,
          valid: false,
          errors: [msg],
        });
      }
    }
    return records;
  }

  /**
   * Load user roles (~/.dsh/subagent-hub/roles) and project overrides (<cwd>/.dsh/subagent-hub/roles).
   * Project role with the same id replaces the entire user role record.
   * @param {{ dshHome?: string, cwd?: string, defaultsDir?: string, fallbackToDefaults?: boolean }} [options]
   */
  async load(options = {}) {
    const {
      dshHome,
      cwd,
      defaultsDir = PACKAGE_DEFAULTS_ROLES_DIR,
      fallbackToDefaults = false,
    } = options;

    const userRolesDir = path.join(resolveHubDir(dshHome), 'roles');
    const diagnostics = [];
    const byId = new Map();

    let userRecords = await this.scanDir(userRolesDir, 'user', diagnostics);
    if (userRecords.length === 0 && fallbackToDefaults) {
      userRecords = await this.scanDir(defaultsDir, 'default', diagnostics);
    }
    for (const rec of userRecords) {
      byId.set(rec.id, rec);
    }

    if (typeof cwd === 'string' && cwd.trim() !== '') {
      const projectRolesDir = path.join(path.resolve(cwd.trim()), '.dsh', 'subagent-hub', 'roles');
      const projectRecords = await this.scanDir(projectRolesDir, 'project', diagnostics);
      for (const rec of projectRecords) {
        byId.set(rec.id, { ...rec, overridesUser: byId.has(rec.id) });
      }
    }

    const roles = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
    return {
      roles,
      byId,
      diagnostics,
      validCount: roles.filter((r) => r.valid).length,
      invalidCount: roles.filter((r) => !r.valid).length,
    };
  }
}

export async function loadRoles(options = {}) {
  const registry = new RoleRegistry();
  return registry.load(options);
}
