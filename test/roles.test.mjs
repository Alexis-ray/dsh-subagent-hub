import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildRoleRecord, loadRoles, parseRoleMarkdown, RoleRegistry } from '../lib/roles.js';

const DEFAULTS_DIR = fileURLToPath(new URL('../defaults/roles', import.meta.url));

test('parseRoleMarkdown strips UTF-8 BOM, handles CRLF and block scalars', () => {
  const raw = '\uFEFF---\r\nid: writer\r\ntitle: "Writer"\r\nmode: write\r\nforbidDs: true\r\nwhen: |\r\n  Line one\r\n  Line two\r\n---\r\nBody with {{task}}\r\n';
  const parsed = parseRoleMarkdown(raw);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.attributes.id, 'writer');
  assert.equal(parsed.attributes.mode, 'write');
  assert.equal(parsed.attributes.forbidDs, true);
  assert.equal(parsed.attributes.when, 'Line one\nLine two');
  assert.equal(parsed.body, 'Body with {{task}}');
});

test('defaults/roles/*.md ship 6 valid unified roles with expected modes and forbidDs flags', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-defroles-'));
  try {
    const res = await loadRoles({ dshHome: tmp, defaultsDir: DEFAULTS_DIR, fallbackToDefaults: true });
    assert.equal(res.invalidCount, 0);
    assert.equal(res.validCount, 6);
    assert.deepEqual(res.roles.map((r) => r.id), [
      'architect',
      'explorer',
      'implementer',
      'reviewer',
      'verifier',
      'writer',
    ]);
    assert.equal(res.byId.get('architect').forbidDs, true);
    assert.equal(res.byId.get('writer').forbidDs, true);
    assert.equal(res.byId.get('explorer').mode, 'read-only');
    assert.equal(res.byId.get('implementer').mode, 'write');
    assert.equal(res.byId.get('verifier').mode, 'read-only');
    assert.equal(res.byId.get('reviewer').mode, 'read-only');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('RoleRegistry supports project-level full overrides, {{}} whitelist enforcement, and isolates broken role files', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-hub-roles-'));
  try {
    const dshHome = path.join(tmp, 'dsh');
    const cwd = path.join(tmp, 'workspace');
    const userRolesDir = path.join(dshHome, 'subagent-hub', 'roles');
    const projRolesDir = path.join(cwd, '.dsh', 'subagent-hub', 'roles');
    mkdirSync(userRolesDir, { recursive: true });
    mkdirSync(projRolesDir, { recursive: true });

    // Valid user role
    writeFileSync(
      path.join(userRolesDir, 'explorer.md'),
      '---\nid: explorer\ntitle: User Explorer\nmode: read-only\nforbidDs: false\ndefaultContext: fresh\nwhen: Search code\n---\nExplore {{cwd}} for {{task}}',
      'utf8',
    );

    // Project override for explorer
    writeFileSync(
      path.join(projRolesDir, 'explorer.md'),
      '---\nid: explorer\ntitle: Project Explorer\nmode: read-only\nforbidDs: false\ndefaultContext: fork\nwhen: Project specific\n---\nCustom project rules for {{role}}: {{acceptance}}',
      'utf8',
    );

    // Role with unauthorized {{secret}} template placeholder
    writeFileSync(
      path.join(userRolesDir, 'bad-template.md'),
      '---\nid: bad-template\ntitle: Bad\nmode: read-only\nwhen: Bad template\n---\nHello {{secret_env}}',
      'utf8',
    );

    // Malformed role missing frontmatter
    writeFileSync(
      path.join(userRolesDir, 'corrupt.md'),
      'No frontmatter here at all',
      'utf8',
    );

    const registry = new RoleRegistry();
    const res1 = await registry.load({ dshHome, cwd });

    const explorer = res1.byId.get('explorer');
    assert.ok(explorer);
    assert.equal(explorer.valid, true);
    assert.equal(explorer.scope, 'project');
    assert.equal(explorer.overridesUser, true);
    assert.equal(explorer.title, 'Project Explorer');
    assert.equal(explorer.defaultContext, 'fork');

    const badTemplate = res1.byId.get('bad-template');
    assert.ok(badTemplate);
    assert.equal(badTemplate.valid, false);
    assert.match(badTemplate.errors.join(' '), /Disallowed template placeholder/);

    const corrupt = res1.byId.get('corrupt');
    assert.ok(corrupt);
    assert.equal(corrupt.valid, false);

    assert.equal(res1.validCount, 1);
    assert.equal(res1.invalidCount, 2);

    // Second load hits cache cleanly
    const cachedBefore = registry.fileCache.get(explorer.sourcePath);
    const res2 = await registry.load({ dshHome, cwd });
    assert.deepEqual(res2.byId.get('explorer'), explorer);
    assert.equal(registry.fileCache.get(explorer.sourcePath), cachedBefore);

    // Direct buildRoleRecord check on invalid mode
    const badMode = buildRoleRecord({
      raw: '---\nid: test\ntitle: T\nmode: admin\nwhen: x\n---\nbody',
      filePath: 'test.md',
      scope: 'user',
    });
    assert.equal(badMode.valid, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
