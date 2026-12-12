#!/usr/bin/env node
import process from 'node:process';
import { ensureHubInitialized, loadConfig } from '../lib/config.js';
import { loadRoles } from '../lib/roles.js';

function parseArgs(argv) {
  const opts = { dshHome: undefined, cwd: undefined, init: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dsh-home' && argv[i + 1]) {
      opts.dshHome = argv[++i];
    } else if (arg === '--cwd' && argv[i + 1]) {
      opts.cwd = argv[++i];
    } else if (arg === '--init') {
      opts.init = true;
    } else if (arg === '--json') {
      opts.json = true;
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const errors = [];

  if (opts.init) {
    await ensureHubInitialized({ dshHome: opts.dshHome });
  }

  let config = null;
  try {
    config = await loadConfig({ dshHome: opts.dshHome });
  } catch (err) {
    errors.push(`config.json: ${err?.message || String(err)}`);
  }

  const roleResult = await loadRoles({
    dshHome: opts.dshHome,
    cwd: opts.cwd,
    fallbackToDefaults: true,
  });

  for (const diag of roleResult.diagnostics) {
    errors.push(diag);
  }

  if (config) {
    for (const roleId of Object.keys(config.roles || {})) {
      if (!roleResult.byId.has(roleId)) {
        errors.push(`config.json references missing role "${roleId}"`);
      }
    }
  }

  const ok = errors.length === 0 && roleResult.validCount > 0;
  const report = {
    ok,
    roleCount: roleResult.roles.length,
    validCount: roleResult.validCount,
    invalidCount: roleResult.invalidCount,
    roles: roleResult.roles.map((r) => ({
      id: r.id,
      title: r.title,
      mode: r.mode,
      forbidDs: r.forbidDs,
      scope: r.scope,
      valid: r.valid,
      errors: r.errors,
    })),
    errors,
  };

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(`[lint-roles] roles=${report.roleCount} valid=${report.validCount} invalid=${report.invalidCount}`);
    for (const r of report.roles) {
      console.log(`  - ${r.id} (${r.mode}, forbidDs=${r.forbidDs}, scope=${r.scope}): ${r.valid ? 'OK' : `INVALID: ${r.errors.join('; ')}`}`);
    }
    if (errors.length > 0) {
      console.error('[lint-roles] Errors:');
      for (const e of errors) console.error(`  * ${e}`);
    }
  }

  process.exitCode = ok ? 0 : 1;
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exitCode = 1;
});
