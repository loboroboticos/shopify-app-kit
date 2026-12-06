// scripts/next.mjs: the ready list and each first reason, --owner, and rework against a baseline, on recorded REST
// data with no network; CLI runs on a recorded file with a stub preflight. Zero dependencies.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kitRoot } from './lib/fs.mjs';
import { run } from './lib/kit.mjs';
import * as n from '../scripts/next.mjs';
import * as p from '../hooks/pr-check.mjs';

const REPO = 'acme/widgets'; const HEAD = 'abcdef1'.padEnd(40, '0'); const T = '2026-01-01T00:00:00Z';
const AC = '### Acceptance criteria\n\n1. It works.';
const issue = (number, o = {}) => ({ number, title: `Issue ${number}`, labels: [{ name: 'lane:standard' }, { name: 'code only' }], body: `${AC}\n\n### Touches\n\nsrc/a/**\n\n### Blocked by\n\nnothing`, ...o });
const pr = (number, o = {}) => ({ number, title: `PR ${number}`, body: '', draft: false, head: { ref: `dev/${number}`, sha: HEAD }, base: { ref: 'main' }, ...o });
const pass = () => 0;
const why = (i, { issues = [i], pulls = [] } = {}, can = pass) => n.reason(i, { repo: REPO, issues, pulls }, can);
const body = (...parts) => `${AC}\n\n${parts.join('\n\n')}`;

describe('next: ready issues', () => {
  test('an issue that meets every rule is ready', () => assert.equal(why(issue(1)), null));
  test('the lane comes from one label or the Lane field; none or two is a reason', () => {
    assert.equal(why(issue(1, { labels: [{ name: 'code only' }], body: body('### Lane\n\nstandard') })), null);
    assert.match(why(issue(1, { labels: [{ name: 'code only' }] })), /no single lane/);
    assert.match(why(issue(1, { labels: [{ name: 'lane:ui' }, { name: 'lane:trivial' }] })), /no single lane/);
  });
  test('no acceptance criteria', () => assert.match(why(issue(1, { body: '### Touches\n\nsrc' })), /no Acceptance criteria/));
  test('an open blocker, by number or same-repository link; a closed one, another repository or prose does not block', () => {
    const blocked = issue(2, { body: body(`### Blocked by\n\n#1 https://github.com/${REPO}/issues/9`) });
    assert.match(why(blocked, { issues: [blocked, issue(1)] }), /blocked by open issue #1/);
    assert.match(why(blocked, { issues: [blocked, issue(9)] }), /blocked by open issue #9/);
    assert.equal(why(blocked, { issues: [blocked] }), null);
    const other = issue(2, { body: body('### Blocked by\n\nhttps://github.com/other/repo/issues/1 and v#1') });
    assert.equal(why(other, { issues: [other, issue(1)] }), null);
  });
  test('hold', () => assert.match(why(issue(1, { labels: [{ name: 'lane:standard' }, { name: 'hold' }] })), /labelled hold/));
  test('an open PR naming it, in its body or branch; a link into another repository does not', () => {
    assert.match(why(issue(1), { pulls: [{ pull: pr(5, { body: 'Closes #1' }), files: [] }] }), /open PR #5 names it/);
    assert.match(why(issue(1), { pulls: [{ pull: pr(6, { head: { ref: 'claude/1-x', sha: HEAD } }), files: [] }] }), /open PR #6 names it/);
    assert.equal(why(issue(1), { pulls: [{ pull: pr(7, { body: 'See https://github.com/other/repo/issues/1' }), files: [] }] }), null);
  });
  test('Touches overlapping an open PR file, a renamed file, or a bulleted or backticked line', () => {
    assert.match(why(issue(1), { pulls: [{ pull: pr(5), files: ['src/a/b.ts'] }] }), /Touches overlaps src\/a\/b\.ts, changed by open PR #5/);
    assert.equal(why(issue(1), { pulls: [{ pull: pr(5), files: ['src/z.ts'] }] }), null);
    const bullet = issue(1, { body: body('### Touches\n\n- `src/a/**`') });
    assert.match(why(bullet, { pulls: [{ pull: pr(5), files: ['src/a/b.ts'] }] }), /Touches overlaps/);
  });
  test('a PR whose files could not be listed blocks an issue that has Touches, not one without', () => {
    assert.match(why(issue(1), { pulls: [{ pull: pr(5), files: null }] }), /cannot check Touches: open PR #5 changed more than 1,000 files/);
    assert.equal(why(issue(1, { body: AC }), { pulls: [{ pull: pr(5), files: null }] }), null);
  });
  test('a Touches line over 200 characters is a reason, and a run of **/ does not hang', () => {
    assert.match(why(issue(1, { body: body(`### Touches\n\n${'x'.repeat(201)}`) })), /over 200 characters/);
    const t = Date.now();
    why(issue(1, { body: body(`### Touches\n\n${'**/'.repeat(60)}x`) }), { pulls: [{ pull: pr(5), files: ['a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/y'] }] });
    assert.ok(Date.now() - t < 1000);
  });
  test('preflight --can exits non-zero for its work type, is missing, or the issue has no work type', () => {
    const seen = [];
    assert.match(why(issue(1), undefined, (t) => (seen.push(t), 1)), /preflight --can "code only" exits 1/);
    assert.deepEqual(seen, ['code only']);
    assert.match(why(issue(1), undefined, () => null), /preflight\.mjs is not beside next\.mjs/);
    assert.match(why(issue(1, { labels: [{ name: 'lane:standard' }] })), /no work type/);
  });
  test('a human:* issue waits on the maintainer', () => assert.match(why(issue(1, { labels: [{ name: 'lane:standard' }, { name: 'human:decision' }] })), /waits on the maintainer/));
});

describe('pr-check exports shared with next', () => {
  const review = { approvers: ['Maint'] };
  const c = (o = {}) => ({ user: { login: 'maint' }, body: 'ok abcdef1', performed_via_github_app: null, created_at: T, updated_at: T, ...o });
  test('okAt counts only what pr-check counts', () => {
    assert.equal(p.okAt(review, HEAD, c()), true);
    for (const o of [{ performed_via_github_app: { id: 1 } }, { updated_at: 'later' }, { body: 'ok abcdef1\n\nGenerated by [Claude Code](https://claude.ai/code)', first: 1 }, { user: { login: 'x' } }, { body: 'ok 1234567' }]) {
      if (o.first) { assert.equal(p.okAt(review, HEAD, c({ body: 'ok abcdef1\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_' })), false); continue; }
      assert.equal(p.okAt(review, HEAD, c(o)), false);
    }
  });
  test('globToRegExp collapses runs of **/', () => {
    const t = Date.now();
    assert.equal(p.globToRegExp('**/'.repeat(40) + 'x').test('a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/y'), false);
    assert.ok(Date.now() - t < 1000);
    assert.equal(p.globToRegExp('a/**/**/x').test('a/b/c/x'), true);
  });
});

describe('next: --owner', () => {
  const seen = `### Owner has seen it\n\nhttps://github.com/${REPO}/issues/3#issuecomment-5`;
  const ui = (num, b) => issue(num, { labels: [{ name: 'lane:ui' }], body: `${AC}\n\n${b}` });
  const ok = (login, b, o = {}) => ({ user: { login }, body: b, performed_via_github_app: null, created_at: T, updated_at: T, ...o });
  const data = { issues: [issue(1, { labels: [{ name: 'human:account' }] }), ui(2, ''), ui(3, seen), issue(4)], pulls: [
    { pull: pr(10), lane: 'guarded' }, { pull: pr(11), lane: 'guarded' }, { pull: pr(12, { draft: true }), lane: 'guarded' }, { pull: pr(13), lane: 'standard' }, { pull: pr(14), lane: 'release' }, { pull: pr(15), lane: 'guarded' }] };
  const out = n.owner(data, REPO, { approvers: ['Maint'] }, { 10: [ok('maint', 'ok abcdef1')], 11: [ok('maint', 'ok abcdef1', { updated_at: 'later' }), ok('other', 'ok abcdef1')], 14: [], 15: [ok('maint', 'ok abcdef1', { performed_via_github_app: { id: 3 } })] });
  test('lists human issues, UI issues without the link, and guarded or release PRs without an ok pr-check counts', () => {
    assert.deepEqual(out.map((x) => `${x.kind} ${x.number}`), ['issue 1', 'issue 2', 'PR 11', 'PR 14', 'PR 15']);
    assert.match(out[0].why, /human:account/); assert.match(out[1].why, /Owner has seen it/); assert.match(out[2].why, /ok abcdef1/);
  });
});

describe('next: rework', () => {
  const prs = [
    { pull: pr(1, { title: 'Add widgets' }), reviews: [{ state: 'CHANGES_REQUESTED' }, { state: 'APPROVED' }], comments: [{ body: `<!-- kit-review v2 sha=${HEAD} mode=standard verdict=fix open= -->\nFix it now` }, { body: 'two words' }], threads: [{ body: 'a b c' }, { body: 'reply', in_reply_to_id: 1 }] },
    { pull: pr(2, { title: 'Fix widgets from https://github.com/acme/widgets/pull/1' }) },
    { pull: pr(3, { title: 'Revert "Add widgets"' }), commits: [{ commit: { message: 'x' } }] },
    { pull: pr(4, { title: 'Add gadgets' }), commits: [{ commit: { message: 'This reverts commit abc.' } }] },
    { pull: pr(5, { title: 'Fix other', body: 'see https://github.com/other/repo/pull/1' }) },
  ];
  const r = n.rework(prs, 3, REPO);
  test('review rounds, reverts, fix-the-fix (same repository only), reopened issues and words per thread', () => {
    assert.deepEqual(r.rows.map((x) => x.rounds), [2, 0, 0, 0, 0]);
    assert.deepEqual(r.total, { roundsPerPr: 0.4, reverts: 2, fixTheFix: 1, reopened: 3, wordsPerThread: 3 });
  });
  test('each value prints beside its baseline, or says there is none', () => {
    const text = n.render(r, { roundsPerPr: 1, reverts: 0 });
    assert.match(text, /review rounds per PR: 0\.4 \(baseline 1\)/); assert.match(text, /reverts: 2 \(baseline 0\)/);
    assert.match(text, /fix-the-fix PRs: 1 \(no baseline\)/); assert.match(text, /5 PRs merged in the range/);
  });
});

// CLI runs: a recorded file keyed by path, a stub preflight, a temp working directory.
const cli = (rec, args, { files = {}, env = {} } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'next-'));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
  fs.writeFileSync(path.join(dir, 'rec.json'), JSON.stringify(rec)); fs.writeFileSync(path.join(dir, 'pre.mjs'), 'process.exit(0);\n');
  return run('node', [path.join(kitRoot, 'scripts', 'next.mjs'), ...args], { cwd: dir, env: { ...process.env, GITHUB_REPOSITORY: '', NEXT_RECORDED: path.join(dir, 'rec.json'), NEXT_PREFLIGHT: path.join(dir, 'pre.mjs'), ...env } });
};
const page = (q, v, n = 1) => ({ [`${q}${q.includes('?') ? '&' : '?'}per_page=100&page=${n}`]: v });
const R = ['--repo', REPO];

describe('next: the CLI', () => {
  test('lists ready and not-ready issues, strips control characters from titles, and carries on past one bad issue', () => {
    const r = cli({ ...page('/issues?state=open', [issue(1, { title: 'Ready\u001b[31m now' }), issue(2, { labels: [] }), issue(3, { body: null })]), ...page('/pulls?state=open', []) }, R);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^ready https:\/\/github\.com\/acme\/widgets\/issues\/1 Ready \[31m now$/m);
    assert.match(r.stdout, /^not ready https:\/\/github\.com\/acme\/widgets\/issues\/2: no single lane/m);
    assert.match(r.stdout, /issues\/3: no Acceptance criteria/);
  });
  test('a PR with more than 1,000 changed files is a reason for an issue with Touches, not a ready line', () => {
    const files = (k) => Array.from({ length: 100 }, (_, i) => ({ filename: `f${k}-${i}` }));
    const rec = { ...page('/issues?state=open', [issue(1)]), ...page('/pulls?state=open', [pr(5)]) };
    for (let k = 1; k <= 10; k++) Object.assign(rec, page('/pulls/5/files', files(k), k));
    const r = cli(rec, R);
    assert.match(r.stdout, /not ready .*issues\/1: cannot check Touches: open PR #5 changed more than 1,000 files/);
  });
  test('without a repository it exits 2 with a usage error and no links', () => {
    const r = cli({}, [], { env: { GIT_DIR: '/nonexistent' } });
    assert.equal(r.status, 2); assert.match(r.stderr, /no repository/); assert.equal(r.stdout, '');
  });
  test('--owner lists what waits, and exits 2 on an unreadable manifest', () => {
    const rec = { ...page('/issues?state=open', [issue(1, { labels: [{ name: 'human:decision' }] })]), ...page('/pulls?state=open', [pr(8, { body: 'Closes #4' })]), ...page('/pulls/8/files', []), '/issues/4': issue(4, { labels: [{ name: 'lane:guarded' }] }), ...page('/issues/8/comments', []) };
    const files = { '.claude/shopify-app.json': JSON.stringify({ review: { approvers: ['maint'] }, branches: { default: 'main' } }) };
    const r = cli(rec, [...R, '--owner'], { files });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^issue https:\/\/github\.com\/acme\/widgets\/issues\/1: human:decision work$/m);
    assert.match(r.stdout, /^PR https:\/\/github\.com\/acme\/widgets\/pull\/8: guarded PR awaiting `ok abcdef1`$/m);
    const bad = cli(rec, [...R, '--owner']);
    assert.equal(bad.status, 2); assert.match(bad.stderr, /cannot read \.claude\/shopify-app\.json/);
  });
  test('rework pages the compare, accepts dotted refs, counts reopens inside the range, and runs without a baseline file', () => {
    const c = (k) => ({ sha: `${k}`.padStart(40, '0'), commit: { committer: { date: k === 1 ? '2026-02-01T00:00:00Z' : '2026-02-09T00:00:00Z' } } });
    const hundred = Array.from({ length: 100 }, () => c(1));
    const rec = { ...page('/compare/v0.23.7...v0.23.8', { total_commits: 101, commits: hundred }).__x, };
    delete rec.undefined;
    const base = '/compare/v0.23.7...v0.23.8?per_page=100&page=';
    Object.assign(rec, { [`${base}1`]: { total_commits: 101, commits: hundred }, [`${base}2`]: { total_commits: 101, commits: [c(2)] },
      [`/commits/${c(1).sha}/pulls`]: [{ number: 1, merged_at: T }], [`/commits/${c(2).sha}/pulls`]: [{ number: 2, merged_at: T }],
      '/pulls/1': pr(1, { body: 'Closes #9' }), '/pulls/2': pr(2, { title: 'Fix', body: 'Closes #404' }),
      ...page('/issues/9/events', [{ event: 'reopened', created_at: '2026-02-05T00:00:00Z' }, { event: 'reopened', created_at: '2025-01-01T00:00:00Z' }]) });
    for (const k of [1, 2]) for (const part of ['reviews', 'issues', 'comments', 'commits']) Object.assign(rec, page(part === 'issues' ? `/issues/${k}/comments` : `/pulls/${k}/${part === 'comments' ? 'comments' : part}`, []));
    const r = cli(rec, [...R, 'rework', 'v0.23.7..v0.23.8', '--baseline', 'missing.json']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /2 PRs merged in the range/); assert.match(r.stdout, /reopened issues: 1 \(no baseline\)/);
    assert.equal(cli({}, [...R, 'rework', 'nodots']).status, 2);
  });
});

test('next.mjs reads no gh pr, gh issue or GraphQL', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(kitRoot, 'scripts', 'next.mjs'), 'utf8'), /\bgh (pr|issue) |graphql/i);
});
