// scripts/next.mjs: the ready list and each first reason, --owner, and rework against a baseline, on recorded REST
// data with no network; one CLI run on a recorded file with a stub preflight. Zero dependencies.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kitRoot } from './lib/fs.mjs';
import { run } from './lib/kit.mjs';
import * as n from '../scripts/next.mjs';

const REPO = 'acme/widgets'; const HEAD = 'abcdef1'.padEnd(40, '0'); const T = '2026-01-01T00:00:00Z';
const AC = '### Acceptance criteria\n\n1. It works.';
const issue = (number, o = {}) => ({ number, title: `Issue ${number}`, labels: [{ name: 'lane:standard' }, { name: 'code only' }], body: `${AC}\n\n### Touches\n\nsrc/a/**\n\n### Blocked by\n\nnothing`, ...o });
const pr = (number, o = {}) => ({ number, title: `PR ${number}`, body: '', draft: false, head: { ref: `dev/${number}`, sha: HEAD }, base: { ref: 'main' }, ...o });
const pass = () => 0;
const why = (i, { issues = [i], pulls = [] } = {}, can = pass) => n.reason(i, { issues, pulls }, can);

describe('next: ready issues', () => {
  test('an issue that meets every rule is ready', () => assert.equal(why(issue(1)), null));
  test('no lane label or two', () => {
    assert.match(why(issue(1, { labels: [] })), /0 lane:\* labels/);
    assert.match(why(issue(1, { labels: [{ name: 'lane:ui' }, { name: 'lane:trivial' }] })), /2 lane:\* labels/);
  });
  test('no acceptance criteria', () => assert.match(why(issue(1, { body: '### Touches\n\nsrc' })), /no Acceptance criteria/));
  test('an open blocker, by number or link; a closed one does not block', () => {
    const blocked = issue(2, { body: `${AC}\n\n### Blocked by\n\n#1 https://github.com/${REPO}/issues/9` });
    assert.match(why(blocked, { issues: [blocked, issue(1)] }), /blocked by open issue #1/);
    assert.match(why(blocked, { issues: [blocked, issue(9)] }), /blocked by open issue #9/);
    assert.equal(why(blocked, { issues: [blocked] }), null);
  });
  test('hold', () => assert.match(why(issue(1, { labels: [{ name: 'lane:standard' }, { name: 'hold' }] })), /labelled hold/));
  test('an open PR naming it, in its body or branch', () => {
    assert.match(why(issue(1), { pulls: [{ pull: pr(5, { body: 'Closes #1' }), files: [] }] }), /open PR #5 names it/);
    assert.match(why(issue(1), { pulls: [{ pull: pr(6, { head: { ref: 'claude/1-x', sha: HEAD } }), files: [] }] }), /open PR #6 names it/);
  });
  test('Touches overlapping an open PR file', () => {
    assert.match(why(issue(1), { pulls: [{ pull: pr(5), files: ['src/a/b.ts'] }] }), /Touches overlaps src\/a\/b\.ts, changed by open PR #5/);
    assert.equal(why(issue(1), { pulls: [{ pull: pr(5), files: ['src/z.ts'] }] }), null);
  });
  test('preflight --can exits non-zero for its work type', () => {
    const seen = [];
    assert.match(why(issue(1), undefined, (t) => (seen.push(t), 1)), /preflight --can "code only" exits 1/);
    assert.deepEqual(seen, ['code only']);
  });
  test('a human:* issue waits on the maintainer', () => assert.match(why(issue(1, { labels: [{ name: 'lane:standard' }, { name: 'human:decision' }] })), /waits on the maintainer/));
});

describe('next: --owner', () => {
  const seen = `### Owner has seen it\n\nhttps://github.com/${REPO}/issues/3#issuecomment-5`;
  const ui = (num, body) => issue(num, { labels: [{ name: 'lane:ui' }], body: `${AC}\n\n${body}` });
  const data = { issues: [issue(1, { labels: [{ name: 'human:account' }] }), ui(2, ''), ui(3, seen), issue(4)], pulls: [
    { pull: pr(10), lane: 'guarded' }, { pull: pr(11), lane: 'guarded' }, { pull: pr(12, { draft: true }), lane: 'guarded' }, { pull: pr(13), lane: 'standard' }, { pull: pr(14), lane: 'release' }] };
  const ok = (login, body, o = {}) => ({ user: { login }, body, created_at: T, updated_at: T, ...o });
  const out = n.owner(data, REPO, ['Maint'], { 10: [ok('maint', 'ok abcdef1')], 11: [ok('maint', 'ok abcdef1', { updated_at: 'later' }), ok('other', 'ok abcdef1')], 14: [] });
  test('lists human issues, UI issues without the link, and guarded or release PRs without an ok', () => {
    assert.deepEqual(out.map((x) => `${x.kind} ${x.number}`), ['issue 1', 'issue 2', 'PR 11', 'PR 14']);
    assert.match(out[0].why, /human:account/); assert.match(out[1].why, /Owner has seen it/); assert.match(out[2].why, /ok abcdef1/);
  });
});

describe('next: rework', () => {
  const prs = [
    { pull: pr(1, { title: 'Add widgets', body: '' }), reviews: [{ state: 'CHANGES_REQUESTED' }, { state: 'APPROVED' }], comments: [{ body: '<!-- kit-review v2 sha=' + HEAD + ' mode=standard verdict=fix open= -->\nFix it now' }, { body: 'two words' }], threads: [{ body: 'a b c' }, { body: 'reply', in_reply_to_id: 1 }] },
    { pull: pr(2, { title: 'Fix widgets from https://github.com/acme/widgets/pull/1' }), reviews: [], comments: [], threads: [] },
    { pull: pr(3, { title: 'Revert "Add widgets"' }), commits: [{ commit: { message: 'x' } }] },
    { pull: pr(4, { title: 'Add gadgets' }), commits: [{ commit: { message: 'This reverts commit abc.' } }] },
  ];
  const r = n.rework(prs, { 7: ['labeled', 'reopened'], 8: ['reopened', 'reopened'], 9: ['closed'] });
  test('review rounds, reverts, fix-the-fix, reopened issues and words per thread', () => {
    assert.deepEqual(r.rows.map((x) => x.rounds), [2, 0, 0, 0]);
    assert.deepEqual(r.total, { roundsPerPr: 0.5, reverts: 2, fixTheFix: 1, reopened: 3, wordsPerThread: 3 }); // 9 words over 3 threads; the marker comment's HTML is not counted
  });
  test('each value prints beside its baseline, or says there is none', () => {
    const text = n.render(r, { roundsPerPr: 1, reverts: 0 });
    assert.match(text, /review rounds per PR: 0\.5 \(baseline 1\)/); assert.match(text, /reverts: 2 \(baseline 0\)/);
    assert.match(text, /fix-the-fix PRs: 1 \(no baseline\)/); assert.match(text, /4 PRs merged in the range/);
  });
});

test('the CLI lists ready and not-ready issues from a recorded file, preflight stubbed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'next-'));
  const page = (p, v) => ({ [`${p}${p.includes('?') ? '&' : '?'}per_page=100&page=1`]: v });
  fs.writeFileSync(path.join(dir, 'rec.json'), JSON.stringify({ ...page('/issues?state=open', [issue(1), issue(2, { labels: [] })]), ...page('/pulls?state=open', []) }));
  fs.writeFileSync(path.join(dir, 'pre.mjs'), 'process.exit(0);\n');
  const r = run('node', [path.join(kitRoot, 'scripts', 'next.mjs'), '--repo', REPO], { cwd: dir, env: { ...process.env, NEXT_RECORDED: path.join(dir, 'rec.json'), NEXT_PREFLIGHT: path.join(dir, 'pre.mjs') } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ready https:\/\/github\.com\/acme\/widgets\/issues\/1 Issue 1$/m);
  assert.match(r.stdout, /^not ready https:\/\/github\.com\/acme\/widgets\/issues\/2: 0 lane:\* labels/m);
});

test('the CLI rejects an unknown argument and reads no gh pr or gh issue', () => {
  assert.equal(run('node', [path.join(kitRoot, 'scripts', 'next.mjs'), '--nope']).status, 2);
  assert.doesNotMatch(fs.readFileSync(path.join(kitRoot, 'scripts', 'next.mjs'), 'utf8'), /\bgh (pr|issue) |graphql/i);
});
