// scripts/ratchet.mjs holds the kit's size ceilings in ratchets.json: the kit is within them, the metrics measure what
// they say, --check fails an overrun, an under-run of more than 2% and an unexplained raise, and --write never raises.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kitRoot, read } from './lib/fs.mjs';
import { KIT_VERSION } from './lib/kit.mjs';

const script = path.join(kitRoot, 'scripts', 'ratchet.mjs');
const run = (cwd, ...a) => spawnSync('node', [script, ...a], { cwd, encoding: 'utf8' });
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' });
const put = (root, rel, body) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
const config = (root, ratchets) => put(root, 'ratchets.json', JSON.stringify({ ratchets }, null, 1));
const fixture = (ratchets) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ratchet-'));
  put(root, 'src/a.txt', 'one two\nthree\n');
  put(root, 'src/b.txt', 'four\n');
  put(root, 'src/skip.md', 'x\n');
  config(root, ratchets);
  return root;
};

describe('the kit', () => {
  test('is within every ceiling in ratchets.json and none sits more than 2% above its measure', () => {
    const r = run(kitRoot, '--check');
    assert.equal(r.status, 0, r.stderr);
  });

  test('the script carries the kit version header on line 2 and ships to consumers as ratchet.mjs', () => {
    assert.equal(read('scripts', 'ratchet.mjs').split('\n')[1], `// shopify-app-kit v${KIT_VERSION}`);
    assert.match(read('skills', 'sync', 'SKILL.md'), /`scripts\/\{ratchet,next\}\.mjs` \(as `ratchet\.mjs`, `next\.mjs`\) to `<root>\/\.github\/kit\/`/);
  });

  test('CI runs --check, and --check --base on a pull request', () => {
    const ci = read('.github', 'workflows', 'ci.yml');
    assert.match(ci, /node scripts\/ratchet\.mjs --check\n/);
    assert.match(ci, /node scripts\/ratchet\.mjs --check --base "origin\/\$GITHUB_BASE_REF"/);
  });
});

describe('metrics', () => {
  test('lines, words, bytes and files are counted by glob, with ! removing matches and per:"file" taking the largest', () => {
    const root = fixture({
      lines: { metric: 'lines', glob: 'src/*.txt', max: 3 },
      words: { metric: 'words', glob: ['src/**', '!src/skip.md'], max: 4 },
      bytes: { metric: 'bytes', glob: 'src/b.txt', max: 5 },
      files: { metric: 'files', glob: 'src/**', max: 3 },
      biggest: { metric: 'lines', glob: 'src/*.txt', per: 'file', max: 2 },
    });
    const r = run(root, '--check');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /5 ceilings held/);
  });

  test('always-loaded counts CLAUDE.md, unscoped rules and skill and agent descriptions, not a scoped rule', () => {
    const root = fixture({ loaded: { metric: 'always-loaded', max: 0 } });
    put(root, 'CLAUDE.md', '12345');
    put(root, '.claude/rules/a.md', '123');
    put(root, '.claude/rules/scoped.md', '---\npaths:\n  - "src/**"\n---\n123456789\n');
    put(root, 'skills/s/SKILL.md', '---\nname: s\ndescription: abcd\nallowed-tools: Read\n---\nbody that never loads\n');
    put(root, 'agents/x.md', '---\nname: x\ndescription: ef\n---\nbody\n');
    config(root, { loaded: { metric: 'always-loaded', max: 14 } });
    assert.equal(run(root, '--check').status, 0);
    config(root, { loaded: { metric: 'always-loaded', max: 13 } });
    assert.match(run(root, '--check').stderr, /over: loaded .* is 14 bytes, over its ceiling of 13/);
  });
});

describe('--check', () => {
  test('fails a forced overrun and names the ceiling', () => {
    const root = fixture({ over: { metric: 'files', glob: 'src/**', max: 2 } });
    const r = run(root, '--check');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /over: over \(files of src\/\*\*\) is 3 files, over its ceiling of 2/);
  });

  test('fails a forced under-run of more than 2% and prints the --write command; 2% or less passes', () => {
    const root = fixture({ slack: { metric: 'lines', glob: 'src/*.txt', max: 100 } });
    const r = run(root, '--check');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /under: slack .* is 3 lines, 97 under its ceiling of 100 \(more than 2%\); run `node (\.\.\/)*[\w\/.-]*scripts\/ratchet\.mjs --write` to lower it/);
    config(root, { fine: { metric: 'lines', glob: 'src/**', max: 100 } });
    put(root, 'src/big.txt', '\n'.repeat(95));
    assert.equal(run(root, '--check').status, 0, 'a ceiling 2 above its measure holds');
  });

  test('the hint names the running file relative to the repository root, as vendored (#199)', () => {
    const root = fixture({ slack: { metric: 'lines', glob: 'src/*.txt', max: 100 } });
    put(root, '.github/kit/ratchet.mjs', read('scripts', 'ratchet.mjs'));
    const r = spawnSync('node', ['.github/kit/ratchet.mjs', '--check'], { cwd: root, encoding: 'utf8' });
    assert.match(r.stderr, /run `node \.github\/kit\/ratchet\.mjs --write` to lower it/);
  });

  test('--base lists every raise, fails one without a new reason and passes one with it', () => {
    const root = fixture({ a: { metric: 'lines', glob: 'src/*.txt', max: 3 }, b: { metric: 'files', glob: 'src/**', max: 3 } });
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    put(root, 'src/c.txt', 'five\nsix\n');
    put(root, 'src/d.txt', 'd\n');
    config(root, { a: { metric: 'lines', glob: 'src/*.txt', max: 6 }, b: { metric: 'files', glob: 'src/**', max: 5, reason: 'two new fixtures' } });
    let r = run(root, '--check', '--base', 'main');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL raise: a 3 -> 6 lines; set a new `reason`/);
    assert.match(r.stdout, /raise: b 3 -> 5 files: two new fixtures/);
    config(root, { a: { metric: 'lines', glob: 'src/*.txt', max: 6, reason: 'more fixtures' }, b: { metric: 'files', glob: 'src/**', max: 5, reason: 'two new fixtures' } });
    r = run(root, '--check', '--base', 'main');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /raise: a 3 -> 6 lines: more fixtures/);
  });

  test('--base on a ref without ratchets.json compares nothing, and a bad ref is an error', () => {
    const root = fixture({ a: { metric: 'files', glob: 'src/**', max: 3 } });
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'empty');
    const r = run(root, '--check', '--base', 'main');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /not at main; no raise to compare/);
    assert.equal(run(root, '--check', '--base', 'nope').status, 1);
  });
});

describe('--write', () => {
  test('lowers every ceiling above its measure, keeps reasons, and never raises an overrun', () => {
    const root = fixture({
      slack: { metric: 'lines', glob: 'src/*.txt', max: 10, reason: 'kept' },
      over: { metric: 'files', glob: 'src/**', max: 2 },
    });
    const r = run(root, '--write');
    assert.match(r.stdout, /lowered slack: 10 -> 3 lines/);
    assert.match(r.stderr, /not raised: over .* is 3 files, over its ceiling of 2/);
    assert.equal(r.status, 1, 'an overrun still fails');
    const after = JSON.parse(fs.readFileSync(path.join(root, 'ratchets.json'), 'utf8')).ratchets;
    assert.deepEqual(after.slack, { metric: 'lines', glob: 'src/*.txt', max: 3, reason: 'kept' });
    assert.equal(after.over.max, 2);
  });
});

describe('review fixes', () => {
  const base = { a: { metric: 'files', glob: 'src/**', max: 3 }, b: { metric: 'lines', glob: 'src/*.txt', max: 3 } };
  const commit = (root) => { git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '.'); git(root, 'commit', '-q', '-m', 'base'); };

  test('--base fails a changed definition without a new reason, lists a new id, and fails a removed one that still matches', () => {
    const root = fixture(base);
    commit(root);
    config(root, { a: { metric: 'files', glob: 'src/*.md', max: 1 }, b: base.b, c: { metric: 'files', glob: 'src/**', max: 3 } });
    const r = run(root, '--check', '--base', 'main');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL changed: a definition changed, 3 -> 1 files; set a new `reason`/);
    assert.match(r.stdout, /new: c 3 files/);
    config(root, { a: { metric: 'files', glob: 'src/*.md', max: 1, reason: 'narrowed' }, b: base.b });
    assert.equal(run(root, '--check', '--base', 'main').status, 0);
    config(root, { a: base.a });
    const gone = run(root, '--check', '--base', 'main');
    assert.equal(gone.status, 1);
    assert.match(gone.stdout, /FAIL removed: b 3 lines \(its glob still matches files\)/);
  });

  test('--base lets a ceiling go once its glob matches no file', () => {
    const root = fixture({ a: base.a, gone: { metric: 'files', glob: 'old/**', max: 0 } });
    commit(root);
    config(root, { a: base.a });
    const r = run(root, '--check', '--base', 'main');
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /removed: gone 0 files/);
  });

  test('always-loaded skips a skill with disable-model-invocation: true (its description is not in context) and counts one without it (#199)', () => {
    const root = fixture({ loaded: { metric: 'always-loaded', max: 0 } });
    put(root, 'skills/hidden/SKILL.md', '---\nname: hidden\ndescription: abcdefgh\ndisable-model-invocation: true\n---\nbody\n');
    put(root, 'skills/shown/SKILL.md', '---\nname: shown\ndescription: abcd\ndisable-model-invocation: false\n---\nbody\n');
    put(root, 'skills/plain/SKILL.md', '---\nname: plain\ndescription: ef\n---\nbody\n');
    put(root, 'agents/a.md', '---\nname: a\ndescription: ghi\ndisable-model-invocation: true\n---\nbody\n');
    config(root, { loaded: { metric: 'always-loaded', max: 9 } });
    assert.equal(run(root, '--check').status, 0, 'shown 4 + plain 2 + the agent 3; the hidden skill adds nothing');
    config(root, { loaded: { metric: 'always-loaded', max: 8 } });
    assert.match(run(root, '--check').stderr, /over: loaded .* is 9 bytes, over its ceiling of 8/);
  });

  test('always-loaded reads the ratchet glob, CRLF rules and block-scalar descriptions', () => {
    const root = fixture({ al: { metric: 'always-loaded', glob: '.claude/skills/*/SKILL.md', max: 0 } });
    put(root, '.claude/skills/x/SKILL.md', '---\nname: x\ndescription: >\n  ab\n  cd\n---\nbody\n');
    put(root, '.claude/rules/crlf.md', '---\r\npaths:\r\n  - "src/**"\r\n---\r\nloaded?\r\n');
    config(root, { al: { metric: 'always-loaded', glob: '.claude/skills/*/SKILL.md', max: 5 } });
    assert.equal(run(root, '--check').status, 0, 'two folded lines are 5 bytes, the scoped CRLF rule is 0');
    config(root, { al: { metric: 'always-loaded', glob: '.claude/skills/*/SKILL.md', max: 4 } });
    assert.equal(run(root, '--check').status, 1);
  });

  test('a bad config fails: empty ratchets, unknown metric or per, a missing glob', () => {
    for (const [ratchets, re] of [[{}, /ratchets is empty/], [{ x: { metric: 'bits', glob: 'a', max: 1 } }, /unknown metric/], [{ x: { metric: 'files', glob: 'a', per: 'files', max: 1 } }, /per is/], [{ x: { metric: 'lines', max: 1 } }, /needs a glob/]]) {
      const r = run(fixture(ratchets), '--check');
      assert.equal(r.status, 1);
      assert.match(r.stderr, re);
    }
  });

  test('--write leaves the kit ratchets.json byte for byte as it is', () => {
    const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ratchet-')), 'ratchets.json');
    fs.copyFileSync(path.join(kitRoot, 'ratchets.json'), copy);
    assert.equal(run(kitRoot, '--write', '--config', copy).status, 0);
    assert.equal(fs.readFileSync(copy, 'utf8'), read('ratchets.json'));
  });
});
