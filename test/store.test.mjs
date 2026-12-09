import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AutoSkillStore,
  computeSkillSimilarity,
  tokenizeForSkillSearch,
} from '../src/index.js';
import { shouldSkipAutoSkillPrefetch } from '../src/store/retriever.js';

function makeTempDir() {
  return mkdtempSync(path.join(tmpdir(), 'dsh-auto-skills-store-'));
}

test('tokenizer produces CJK bigrams + ASCII words and filters stopwords', () => {
  const tokens = tokenizeForSkillSearch('如何解决 Windows 编译 cgo 报错的问题');
  assert.ok(tokens.includes('windows'));
  assert.ok(tokens.includes('cgo'));
  assert.ok(tokens.includes('解决'));
  assert.ok(tokens.includes('编译'));
  assert.ok(tokens.includes('报错'));
  assert.ok(!tokens.includes('如何'));
  assert.ok(!tokens.includes('问题'));
});

test('shouldSkipAutoSkillPrefetch ignores short acknowledgements', () => {
  assert.equal(shouldSkipAutoSkillPrefetch('继续'), true);
  assert.equal(shouldSkipAutoSkillPrefetch('ok'), true);
  assert.equal(shouldSkipAutoSkillPrefetch('thanks'), true);
  assert.equal(shouldSkipAutoSkillPrefetch('帮我排查 Windows cgo 编译失败'), false);
});

test('AutoSkillStore CRUD, 2-way dedupe, rolling backups, and stats isolation', () => {
  const ws = makeTempDir();
  try {
    const manualSkills = [
      { name: 'manual-docker-deploy', description: 'Deploy services with docker compose on staging' },
    ];
    const store = new AutoSkillStore(ws, {
      listManualSkills: () => manualSkills,
    });

    // Browsing an empty workspace must NOT create directories
    assert.equal(store.exists(), false);
    assert.deepEqual(store.list(true), []);
    assert.equal(existsSync(store.rootDir), false);

    // Create requires >= 2 triggers
    assert.throws(() => store.manage({
      action: 'create',
      name: 'bad-skill',
      description: 'desc',
      triggers: ['only-one'],
      content: '# Body',
    }), /at least 2 triggers/);

    // Cannot shadow manual skill of same name
    const shadowed = store.manage({
      action: 'create',
      name: 'manual-docker-deploy',
      description: 'Duplicate manual skill',
      triggers: ['docker compose', 'staging deploy'],
      content: '# Steps',
    });
    assert.equal(shadowed.blocked, true);
    assert.equal(shadowed.changed, false);

    // Create first skill
    const created = store.manage({
      action: 'create',
      name: 'fix-windows-cgo-build',
      description: 'Resolve Windows MinGW CGO build errors in Go projects',
      triggers: ['cgo compile error windows', 'gcc not found in PATH', 'mingw build failed'],
      tags: ['go', 'windows', 'cgo'],
      content: '## When to Use\nWhen `go build` fails on Windows with CGO.\n\n## Steps\n1. Install MSYS2 MinGW64.\n2. Export CC=gcc.',
    });
    assert.equal(created.changed, true);
    assert.equal(created.status, 'active');

    // Similarity dedupe blocks near-duplicate create
    const dup = store.manage({
      action: 'create',
      name: 'windows-cgo-build-fix',
      description: 'Resolve Windows MinGW CGO build errors in Go projects',
      triggers: ['cgo compile error windows', 'gcc not found in PATH'],
      tags: ['go', 'windows'],
      content: '## Steps\nDuplicate',
    });
    assert.equal(dup.blocked, true);
    assert.equal(dup.duplicates.length, 1);
    assert.equal(dup.duplicates[0].name, 'fix-windows-cgo-build');

    // Lexical search & prefetch match Chinese/English queries
    const hits = store.search({ text: 'gcc not found in PATH on windows' });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].name, 'fix-windows-cgo-build');
    assert.ok(hits[0].matched_triggers.includes('gcc not found in PATH'));

    // Prefetch & load update .stats.json WITHOUT changing SKILL.md mtime
    const mtimeBefore = statSync(created.path).mtimeMs;
    const prefetched = store.prefetch('gcc not found in PATH when running go build', 3, 3.2);
    assert.equal(prefetched.length, 1);
    const loaded = store.load('fix-windows-cgo-build');
    assert.equal(loaded.stats.load_count, 1);
    assert.equal(loaded.stats.prefetch_hits, 1);
    assert.equal(statSync(created.path).mtimeMs, mtimeBefore);

    // Patch creates backup in .history and merges triggers/tags
    const patched = store.manage({
      action: 'patch',
      name: 'fix-windows-cgo-build',
      old_text: '2. Export CC=gcc.',
      new_text: '2. Export CGO_ENABLED=1 and CC=gcc.',
      triggers: ['CGO_ENABLED windows'],
      tags: ['mingw'],
    });
    assert.equal(patched.changed, true);
    assert.ok(existsSync(patched.backup_path));
    const edited = store.readForEditor('fix-windows-cgo-build');
    assert.ok(edited.body.includes('CGO_ENABLED=1'));
    assert.ok(edited.metadata.triggers.includes('CGO_ENABLED windows'));
    assert.equal(edited.backups.length, 1);

    // Deprecate hides from default list/search, keeps recoverable
    const dep = store.manage({
      action: 'deprecate',
      name: 'fix-windows-cgo-build',
      reason: 'superseded by new toolchain',
    });
    assert.equal(dep.status, 'deprecated');
    assert.equal(store.list(false).length, 0);
    assert.equal(store.list(true).length, 1);

    // Restore brings it back to active
    const restored = store.restore('fix-windows-cgo-build');
    assert.equal(restored.status, 'active');
    assert.equal(store.list(false).length, 1);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('AutoSkillStore multi-select batch archive, restore, and trash-safe delete', () => {
  const ws = makeTempDir();
  try {
    const store = new AutoSkillStore(ws);
    for (const [slug, desc, tr1, tr2] of [
      ['skill-alpha', 'Alpha deployment checklist', 'alpha deploy', 'alpha release'],
      ['skill-beta', 'Beta database migration recipe', 'beta migrate', 'sql rollback'],
      ['skill-gamma', 'Gamma TLS certificate renewal', 'tls cert renew', 'ssl expired'],
    ]) {
      store.manage({ action: 'create', name: slug, description: desc, triggers: [tr1, tr2], content: `# ${slug}\n\nSteps.` });
    }

    // Batch archive 2 skills
    const archived = store.batch('archive', ['skill-alpha', 'skill-beta']);
    assert.equal(archived.succeeded.length, 2);
    assert.equal(archived.failed.length, 0);
    assert.equal(store.overview().active, 1);
    assert.equal(store.overview().deprecated, 2);

    // Batch restore 1 skill
    const restored = store.batch('restore', ['skill-alpha']);
    assert.equal(restored.succeeded.length, 1);
    assert.equal(store.overview().active, 2);
    assert.equal(store.overview().deprecated, 1);

    // Batch delete 2 skills (moves into .trash)
    const deleted = store.batch('delete', ['skill-beta', 'skill-gamma']);
    assert.equal(deleted.succeeded.length, 2);
    assert.equal(store.overview().total, 1);
    for (const item of deleted.succeeded) {
      assert.ok(existsSync(item.trashedTo));
    }

    // Permanent delete remaining skill
    const perm = store.batch('delete', ['skill-alpha'], { permanent: true });
    assert.equal(perm.succeeded.length, 1);
    assert.equal(store.overview().total, 0);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('computeSkillSimilarity rewards identical triggers and names', () => {
  assert.equal(computeSkillSimilarity('foo', 'a', [], [], 'FOO', 'b', [], []), 1.0);
  const sim = computeSkillSimilarity(
    'strata-offline-update',
    'Prepare offline update bundle for Strata',
    ['strata offline bundle', 'airgap update'],
    ['strata', 'offline'],
    'strata-airgap-package',
    'Prepare offline update package for Strata',
    ['strata offline bundle', 'airgap update'],
    ['strata'],
  );
  assert.ok(sim >= 0.72, `expected similarity >= 0.72, got ${sim}`);
});
