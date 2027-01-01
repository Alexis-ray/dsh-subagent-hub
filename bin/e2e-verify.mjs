#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import { findSessionLogFile, readSessionRequestHeaders } from '../lib/handoff.js';
import { HARD_FORBIDDEN_PROVIDERS } from '../lib/policy.js';

function parseArgs(argv) {
  const opts = {
    session: undefined,
    file: undefined,
    dshHome: undefined,
    expectProvider: undefined,
    expectModel: undefined,
    expectEffort: undefined,
    forbid: [...HARD_FORBIDDEN_PROVIDERS],
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--session' && argv[i + 1]) opts.session = argv[++i];
    else if (arg === '--file' && argv[i + 1]) opts.file = argv[++i];
    else if (arg === '--dsh-home' && argv[i + 1]) opts.dshHome = argv[++i];
    else if (arg === '--expect-provider' && argv[i + 1]) opts.expectProvider = argv[++i];
    else if (arg === '--expect-model' && argv[i + 1]) opts.expectModel = argv[++i];
    else if (arg === '--expect-effort' && argv[i + 1]) opts.expectEffort = argv[++i];
    else if (arg === '--forbid' && argv[i + 1]) {
      opts.forbid = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--json') opts.json = true;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.session && !opts.file) {
    console.error('Usage: e2e-verify --session <id> | --file <path> [--expect-provider <p>] [--expect-model <m>] [--expect-effort <e>] [--json]');
    process.exitCode = 2;
    return;
  }

  const resolvedFile = opts.file
    ? path.resolve(opts.file)
    : await findSessionLogFile(opts.session, { dshHome: opts.dshHome });

  const format = resolvedFile && /\.(?:zstd|zst)$/i.test(resolvedFile) ? 'zstd' : 'jsonl';

  const headers = resolvedFile
    ? await readSessionRequestHeaders({
      sessionFile: resolvedFile,
      dshHome: opts.dshHome,
    })
    : [];

  const failures = [];
  if (!resolvedFile) {
    failures.push(`Session log file not found for "${opts.session}"`);
  }
  if (headers.length === 0) {
    failures.push('No request/header events found in session log');
  }

  for (const h of headers) {
    if (opts.forbid.includes(h.provider)) {
      failures.push(`Forbidden provider "${h.provider}" found at seq=${h.seq} (model=${h.model})`);
    }
  }

  const last = headers[headers.length - 1];
  if (last) {
    if (opts.expectProvider && last.provider !== opts.expectProvider) {
      failures.push(`Expected provider "${opts.expectProvider}", got "${last.provider}"`);
    }
    if (opts.expectModel && last.model !== opts.expectModel) {
      failures.push(`Expected model "${opts.expectModel}", got "${last.model}"`);
    }
    if (opts.expectEffort !== undefined && String(last.reasoningEffort || '') !== opts.expectEffort) {
      failures.push(`Expected effort "${opts.expectEffort}", got "${last.reasoningEffort || ''}"`);
    }
  }

  const ok = failures.length === 0;
  const report = {
    ok,
    sessionFile: resolvedFile ?? null,
    format: resolvedFile ? format : null,
    requestCount: headers.length,
    headers,
    failures,
  };

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(`[e2e-verify] ok=${ok} format=${report.format ?? 'missing'} requests=${headers.length}${resolvedFile ? ` file=${resolvedFile}` : ''}`);
    for (const h of headers) {
      console.log(`  seq=${h.seq} provider=${h.provider} model=${h.model} effort=${h.reasoningEffort ?? 'none'}`);
    }
    if (!ok) {
      for (const f of failures) console.error(`  FAIL: ${f}`);
    }
  }

  process.exitCode = ok ? 0 : 1;
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exitCode = 1;
});
