import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { resolveDshHome, stripBom, truncateUtf8 } from './utils.js';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const DEFAULT_MAX_HANDOFF_BYTES = 24 * 1024;

const THINKING_BLOCK_TYPES = new Set(['reasoning', 'thinking', 'redacted_thinking']);
const WRITE_TOOL_NAMES = new Set([
  'write',
  'edit',
  'apply_patch',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

/**
 * Decode a single JSONL or multi-frame concatenated Zstandard JSONL buffer.
 * @param {Buffer} buf
 * @param {boolean} [isZstd]
 * @returns {any[]}
 */
export function decodeSessionLogBuffer(buf, isZstd) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return [];
  const looksZstd = isZstd ?? (buf.length >= 4 && buf.subarray(0, 4).equals(ZSTD_MAGIC));

  let text = '';
  if (!looksZstd) {
    text = buf.toString('utf8');
  } else {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      throw new Error('Node.js runtime lacks zlib.zstdDecompressSync (Node >= 22.15 / 24 required for .zstd session logs)');
    }
    const offsets = [];
    let pos = 0;
    while ((pos = buf.indexOf(ZSTD_MAGIC, pos)) !== -1) {
      offsets.push(pos);
      pos += 4;
    }
    if (offsets.length === 0) {
      throw new Error('Corrupt zstd session log: missing zstd frame magic');
    }

    const chunks = [];
    let i = 0;
    while (i < offsets.length) {
      let decoded = null;
      for (let j = i + 1; j <= offsets.length; j += 1) {
        const end = j < offsets.length ? offsets[j] : buf.length;
        try {
          decoded = zlib.zstdDecompressSync(buf.subarray(offsets[i], end));
          i = j;
          break;
        } catch {
          // Magic bytes can occur inside compressed payload; advance to next candidate frame boundary.
        }
      }
      if (decoded) {
        chunks.push(decoded.toString('utf8'));
      } else {
        i += 1;
      }
    }
    text = chunks.join('\n');
  }

  const events = [];
  for (const line of stripBom(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // Ignore trailing torn line safely.
    }
  }
  return events;
}

/**
 * Locate a stored session log (.jsonl or .jsonl.zstd) under ~/.dsh/sessions.
 * @param {string} sessionId
 * @param {{ dshHome?: string, sessionsDir?: string }} [options]
 * @returns {Promise<string | null>}
 */
export async function findSessionLogFile(sessionId, options = {}) {
  if (!sessionId || typeof sessionId !== 'string') return null;
  const sessionsRoot = options.sessionsDir
    ? path.resolve(options.sessionsDir)
    : path.join(resolveDshHome(options.dshHome), 'sessions');

  const candidateIds = new Set([sessionId]);
  if (!sessionId.startsWith('session-')) candidateIds.add(`session-${sessionId}`);
  else candidateIds.add(sessionId.slice('session-'.length));

  let workspaceDirs;
  try {
    workspaceDirs = await readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const wsEntry of workspaceDirs) {
    if (!wsEntry.isDirectory()) continue;
    const wsPath = path.join(sessionsRoot, wsEntry.name);
    let sessEntries;
    try {
      sessEntries = await readdir(wsPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const sEntry of sessEntries) {
      if (sEntry.isFile() && /\.(?:jsonl(?:\.zstd|\.zst)?)$/i.test(sEntry.name)) {
        const base = sEntry.name.replace(/\.(?:v\d+\.)?jsonl(?:\.zstd|\.zst)?$/i, '');
        if (candidateIds.has(base)) {
          return path.join(wsPath, sEntry.name);
        }
      }
      if (sEntry.isDirectory() && candidateIds.has(sEntry.name)) {
        const subDir = path.join(wsPath, sEntry.name);
        try {
          const files = await readdir(subDir);
          for (const preferred of ['session.v4.jsonl.zstd', 'session.v4.jsonl.zst', 'session.v3.jsonl.zstd', 'session.jsonl.zstd', 'session.jsonl']) {
            if (files.includes(preferred)) {
              return path.join(subDir, preferred);
            }
          }
          const anyLog = files.find((f) => /\.(?:jsonl(?:\.zstd|\.zst)?)$/i.test(f));
          if (anyLog) return path.join(subDir, anyLog);
        } catch {
          continue;
        }
      }
    }
  }
  return null;
}

/**
 * Load session events from memory, file path, sessionPersistence, or ~/.dsh/sessions.
 */
export async function loadSessionEvents(options = {}) {
  const { events, sessionFile, childId, dshHome, sessionsDir, sessionPersistence, signal } = options;

  if (Array.isArray(events)) {
    return events;
  }

  if (sessionFile) {
    const buf = await readFile(path.resolve(sessionFile));
    const isZstd = /\.(?:zstd|zst)$/i.test(sessionFile) ? true : undefined;
    return decodeSessionLogBuffer(buf, isZstd);
  }

  if (childId && sessionPersistence && typeof sessionPersistence.open === 'function') {
    let handle;
    try {
      handle = await sessionPersistence.open(childId, 'read', signal ? { signal } : {});
      if (handle && typeof handle.read === 'function') {
        const result = await handle.read(signal ? { signal } : {});
        if (Array.isArray(result?.events)) {
          return result.events;
        }
      }
    } catch {
      // Fall back to filesystem lookup below.
    } finally {
      if (handle && typeof handle.close === 'function') {
        await handle.close().catch(() => {});
      }
    }
  }

  if (childId) {
    const located = await findSessionLogFile(childId, { dshHome, sessionsDir });
    if (located) {
      const buf = await readFile(located);
      const isZstd = /\.(?:zstd|zst)$/i.test(located) ? true : undefined;
      return decodeSessionLogBuffer(buf, isZstd);
    }
  }

  return [];
}

/**
 * Strip thinking/reasoning blocks and cryptographic signatures from content blocks.
 * Returns plain text plus count of removed thinking blocks.
 * @param {unknown} content
 * @returns {{ text: string, strippedThinkingCount: number }}
 */
export function stripThinkingToText(content) {
  if (typeof content === 'string') {
    return { text: content, strippedThinkingCount: 0 };
  }
  if (!Array.isArray(content)) {
    return { text: '', strippedThinkingCount: 0 };
  }

  const parts = [];
  let strippedThinkingCount = 0;

  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const type = String(block.type || '').toLowerCase();
    if (THINKING_BLOCK_TYPES.has(type) || 'thinking' in block || 'signature' in block || 'reasoning' in block) {
      strippedThinkingCount += 1;
      continue;
    }
    if (type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim());
    }
  }

  return {
    text: parts.join('\n\n'),
    strippedThinkingCount,
  };
}

function extractFilePathsFromArgs(toolName, rawArgs) {
  let argsObj = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      argsObj = JSON.parse(rawArgs);
    } catch {
      return [];
    }
  }
  if (!argsObj || typeof argsObj !== 'object') return [];

  const found = [];
  for (const key of ['path', 'filePath', 'file_path', 'TargetFile', 'Path', 'target']) {
    if (typeof argsObj[key] === 'string' && argsObj[key].trim()) {
      found.push(argsObj[key].trim());
    }
  }
  if (toolName === 'apply_patch' && typeof argsObj.patch === 'string') {
    for (const m of argsObj.patch.matchAll(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm)) {
      if (m[1]?.trim()) found.push(m[1].trim());
    }
  }
  return found;
}

/**
 * Read request/header records from a stored session log (used by e2e-verify and diagnostics).
 */
export async function readSessionRequestHeaders(options = {}) {
  const events = await loadSessionEvents(options);
  const headers = [];
  for (const ev of events) {
    if (ev?.type !== 'request/header') continue;
    const cfg = ev?.data?.header?.config ?? ev?.data?.config ?? {};
    headers.push({
      seq: ev.seq,
      time: ev.time,
      provider: cfg.provider || '',
      model: cfg.model || '',
      reasoningEffort: cfg.reasoningEffort,
      maxTokens: cfg.maxTokens,
    });
  }
  return headers;
}

/**
 * Extract a plain-text Handoff summary from an interrupted/failed child session
 * while strictly stripping all thinking/reasoning blocks so cross-pool models
 * never suffer signature/thinking replay errors.
 * @param {{
 *   events?: any[],
 *   sessionFile?: string,
 *   childId?: string,
 *   dshHome?: string,
 *   sessionsDir?: string,
 *   sessionPersistence?: any,
 *   failureReason?: string,
 *   originalTask?: string,
 *   fromModel?: string,
 *   toModel?: string,
 *   maxBytes?: number,
 *   signal?: AbortSignal,
 * }} [options]
 */
export async function extractHandoffSummary(options = {}) {
  const {
    failureReason = '',
    originalTask = '',
    fromModel = '',
    toModel = '',
    maxBytes = DEFAULT_MAX_HANDOFF_BYTES,
  } = options;

  const events = await loadSessionEvents(options);
  let taskText = typeof originalTask === 'string' ? originalTask.trim() : '';
  const modifiedPaths = new Set();
  const toolLogs = [];
  let lastAssistantText = '';
  let strippedThinkingCount = 0;

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;

    if (ev.type === 'user/message' && !taskText) {
      const content = ev.data?.content ?? ev.data?.message?.content;
      const extracted = stripThinkingToText(content);
      if (extracted.text) taskText = extracted.text;
    } else if (ev.type === 'tool/call') {
      const name = String(ev.data?.name || 'unknown');
      const paths = extractFilePathsFromArgs(name, ev.data?.arguments);
      if (WRITE_TOOL_NAMES.has(name)) {
        for (const p of paths) modifiedPaths.add(p);
      }
      const pathHint = paths.length > 0 ? ` (${paths.join(', ')})` : '';
      toolLogs.push(`- 调用 ${name}${pathHint}`);
    } else if (ev.type === 'tool/result') {
      const extracted = stripThinkingToText(ev.data?.message?.content ?? ev.data?.content);
      if (extracted.text) {
        const snippet = extracted.text.replace(/\s+/g, ' ').slice(0, 220);
        toolLogs.push(`  → 结果: ${snippet}${extracted.text.length > 220 ? '...' : ''}`);
      }
    } else if (ev.type === 'assistant/message') {
      const msgContent = ev.data?.message?.content ?? ev.data?.content;
      const extracted = stripThinkingToText(msgContent);
      strippedThinkingCount += extracted.strippedThinkingCount;
      if (extracted.text) {
        lastAssistantText = extracted.text;
      }
    }
  }

  const sections = [];
  sections.push('## 跨池接力上下文（Handoff，已剥离思考块）');
  if (fromModel || toModel || failureReason) {
    sections.push(
      `- 接力路由：${fromModel || '上一节点'} → ${toModel || '当前节点'}`
      + (failureReason ? `（中断原因：${failureReason}）` : ''),
    );
  }
  if (taskText) {
    sections.push(`### 原始任务\n${taskText.slice(0, 3000)}`);
  }

  const modifiedList = [...modifiedPaths];
  if (modifiedList.length > 0) {
    sections.push(`### 已有改动文件\n${modifiedList.map((p) => `- ${p}`).join('\n')}`);
  }

  if (toolLogs.length > 0) {
    const recentLogs = toolLogs.slice(-30);
    sections.push(`### 已执行步骤摘要（最近 ${recentLogs.length} 条）\n${recentLogs.join('\n')}`);
  }

  if (lastAssistantText) {
    sections.push(`### 中断前最后结论\n${lastAssistantText.slice(0, 8000)}`);
  }

  sections.push('### 接力要求\n请核对当前工作区已有改动并从中断处继续完成剩余目标，勿重复已完成步骤，完成后回传实证。');

  const rawText = sections.join('\n\n');
  const truncated = truncateUtf8(rawText, maxBytes);

  return {
    summaryText: truncated.content,
    bytes: truncated.bytes,
    totalBytes: truncated.totalBytes,
    truncated: truncated.truncated,
    modifiedPaths: modifiedList,
    toolCallsCount: toolLogs.filter((l) => l.startsWith('- 调用 ')).length,
    strippedThinkingCount,
  };
}
