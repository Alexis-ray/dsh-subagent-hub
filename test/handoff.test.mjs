import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  extractHandoffSummary,
  readSessionRequestHeaders,
  stripThinkingToText,
} from '../lib/handoff.js';

test('stripThinkingToText strips reasoning, thinking, redacted_thinking, and signature blocks', () => {
  const { text, strippedThinkingCount } = stripThinkingToText([
    { type: 'thinking', thinking: 'secret chain of thought', signature: 'sig-123' },
    { type: 'redacted_thinking', data: 'opaque' },
    { type: 'reasoning', text: 'internal reasoning' },
    { type: 'text', text: 'Visible final conclusion' },
  ]);
  assert.equal(strippedThinkingCount, 3);
  assert.equal(text, 'Visible final conclusion');
  assert.equal(text.includes('secret chain of thought'), false);
  assert.equal(text.includes('sig-123'), false);
});

test('extractHandoffSummary reads plain jsonl, strips thinking, extracts tool/modified paths, and truncates to maxBytes', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-handoff-'));
  try {
    const jsonlPath = path.join(tmp, 'child.jsonl');
    const events = [
      { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: 'Refactor auth.js and add unit tests' }] } },
      { type: 'request/header', seq: 2, time: 1000, data: { header: { config: { provider: 'antigravity', model: 'claude-opus-5-5', reasoningEffort: 'high' } } } },
      {
        type: 'assistant/message',
        seq: 3,
        data: {
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'SHOULD_BE_STRIPPED_REASONING', signature: 'abc' },
              { type: 'text', text: 'Initial partial findings: updated auth middleware.' },
            ],
          },
        },
      },
      { type: 'tool/call', seq: 4, data: { name: 'edit', arguments: JSON.stringify({ path: 'lib/auth.js' }) } },
      { type: 'tool/result', seq: 5, data: { message: { content: [{ type: 'text', text: 'Edited lib/auth.js (+10/-2)' }] } } },
    ];
    writeFileSync(jsonlPath, events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

    const headers = await readSessionRequestHeaders({ sessionFile: jsonlPath });
    assert.equal(headers.length, 1);
    assert.equal(headers[0].provider, 'antigravity');
    assert.equal(headers[0].model, 'claude-opus-5-5');
    assert.equal(headers[0].reasoningEffort, 'high');

    const handoff = await extractHandoffSummary({
      sessionFile: jsonlPath,
      failureReason: 'QUOTA: 5h window exhausted',
      fromModel: 'antigravity/claude-opus-5-5',
      toModel: 'antigravity/gemini-4-neon',
    });

    assert.equal(handoff.strippedThinkingCount, 1);
    assert.equal(handoff.summaryText.includes('SHOULD_BE_STRIPPED_REASONING'), false);
    assert.equal(handoff.summaryText.includes('sig'), false);
    assert.deepEqual(handoff.modifiedPaths, ['lib/auth.js']);
    assert.match(handoff.summaryText, /Initial partial findings/);
    assert.match(handoff.summaryText, /QUOTA: 5h window exhausted/);

    // Byte budget enforcement
    const capped = await extractHandoffSummary({
      events: [
        { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '长文本测试'.repeat(2000) }] } } },
      ],
      maxBytes: 512,
    });
    assert.equal(capped.truncated, true);
    assert.ok(capped.bytes <= 512);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('extractHandoffSummary and readSessionRequestHeaders decode multi-frame concatenated session.v4.jsonl.zstd', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-zstd-'));
  try {
    const dshHome = path.join(tmp, 'dsh');
    const sessDir = path.join(dshHome, 'sessions', '--C-Workspace--', 'session-child-zstd-1');
    mkdirSync(sessDir, { recursive: true });

    const frame1 = zlib.zstdCompressSync(Buffer.from(
      JSON.stringify({ type: 'session', version: 4, id: 'session-child-zstd-1' }) + '\n'
      + JSON.stringify({ type: 'request/header', seq: 10, time: 2000, data: { header: { config: { provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' } } } }) + '\n',
      'utf8',
    ));
    const frame2 = zlib.zstdCompressSync(Buffer.from(
      JSON.stringify({ type: 'tool/call', seq: 11, data: { name: 'write', arguments: JSON.stringify({ path: 'src/app.js' }) } }) + '\n'
      + JSON.stringify({ type: 'assistant/message', seq: 12, data: { message: { content: [{ type: 'reasoning', text: 'PRIVATE_R1_THINKING' }, { type: 'text', text: 'Wrote src/app.js cleanly.' }] } } }) + '\n',
      'utf8',
    ));

    writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), Buffer.concat([frame1, frame2]));

    const headers = await readSessionRequestHeaders({ childId: 'child-zstd-1', dshHome });
    assert.equal(headers.length, 1);
    assert.equal(headers[0].provider, 'opencode-go');
    assert.equal(headers[0].model, 'deepseek-v4.1-flash');

    const handoff = await extractHandoffSummary({ childId: 'child-zstd-1', dshHome });
    assert.equal(handoff.strippedThinkingCount, 1);
    assert.equal(handoff.summaryText.includes('PRIVATE_R1_THINKING'), false);
    assert.deepEqual(handoff.modifiedPaths, ['src/app.js']);
    assert.match(handoff.summaryText, /Wrote src\/app\.js cleanly/);

    // Verify bin/e2e-verify.mjs CLI against session.v4.jsonl.zstd via --session and --dsh-home
    const cliPath = fileURLToPath(new URL('../bin/e2e-verify.mjs', import.meta.url));
    const stdout = execFileSync(process.execPath, [
      cliPath,
      '--session', 'child-zstd-1',
      '--dsh-home', dshHome,
      '--expect-provider', 'opencode-go',
      '--expect-model', 'deepseek-v4.1-flash',
      '--expect-effort', 'max',
      '--json',
    ], { encoding: 'utf8' });
    const report = JSON.parse(stdout);
    assert.equal(report.ok, true);
    assert.equal(report.format, 'zstd');
    assert.equal(report.requestCount, 1);
    assert.equal(report.headers[0].provider, 'opencode-go');
    assert.equal(report.headers[0].model, 'deepseek-v4.1-flash');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
