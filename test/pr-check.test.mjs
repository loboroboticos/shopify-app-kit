// hooks/pr-check.mjs: one failing and one passing fixture per rule, each failure carrying its fix, against fake
// PR, issue and message data; the CLI's dry run on a recorded payload and recorded API responses. Zero dependencies.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kitRoot } from './lib/fs.mjs';
import { run } from './lib/kit.mjs';
import * as p from '../hooks/pr-check.mjs';

const HEAD = 'abcdef1'.padEnd(40, '0'); const OLD = '1234567'.padEnd(40, '0');
const manifest = (review = {}) => ({ branches: { default: 'main', protected: ['main', 'prod'], promotion: { from: 'main', to: 'prod' } },
  review: { approvers: ['maint'], guarded: ['app/billing/**'], ui: ['app/routes/app.*'], ...review } });
const workBody = 'Adds the widget list so a merchant sees stock.\n\nVerified: npm test, 40 pass.\n\nNot run: nothing owed.\n\nSurprises: none.\n\nCloses #12';
const pull = (o = {}) => ({ number: 7, title: 'Merchants see widget stock', body: workBody, draft: false, labels: [], user: { login: 'dev' },
  base: { ref: 'main', sha: OLD }, head: { ref: 'claude/12-widgets', sha: HEAD }, ...o });
const issue = (o = {}) => ({ number: 12, labels: [{ name: 'lane:trivial' }], body: '### Outcome\n\nStock.\n\n### Acceptance criteria\n\n1. The list shows stock.\n\n### Lane\n\ntrivial', ...o });
const by = (login, body, o = {}) => ({ user: { login }, body, performed_via_github_app: null, ...o });
const check = (o = {}) => p.check({ manifest: manifest(), pull: pull(), files: ['app/lib/stock.ts'], issue: issue(), messages: [], marker: null, owed: [], ...o });
const lane = (l) => issue({ labels: [{ name: `lane:${l}` }] });
// Asserts a failure matching `rule` whose line carries `fix`, and that it is the only failure.
const fails = (res, rule, fix) => {
  assert.equal(res.state, 'failure', 'fails');
  assert.equal(res.errors.length, 1, res.errors.join(' | '));
  assert.match(res.errors[0], rule); assert.match(res.errors[0].split('; ').slice(1).join('; '), fix);
};
const passes = (res) => assert.deepEqual([res.state, res.errors], ['success', []]);

describe('pr-check: work PR text', () => {
  test('passes a work PR that keeps every rule', () => passes(check()));
  test('title over 70 characters', () => {
    fails(check({ pull: pull({ title: 'x'.repeat(71) }) }), /title is 71 characters/, /70 or fewer/);
    passes(check({ pull: pull({ title: 'x'.repeat(70) }) }));
  });
  test('body over 200 words; HTML comments do not count', () => {
    const pad = (n) => `${workBody}\n${'word '.repeat(n - workBody.split(/\s+/).length)}`;
    fails(check({ pull: pull({ body: pad(201) }) }), /body is 201 words/, /cut it to 200/);
    passes(check({ pull: pull({ body: `${pad(200)}\n<!-- ${'note '.repeat(300)} -->` }) }));
  });
  for (const k of ['Verified:', 'Not run:']) test(`no \`${k}\` line, or one left as the template's comment`, () => {
    const re = new RegExp(`^${k}.*$`, 'm');
    fails(check({ pull: pull({ body: workBody.replace(re, '') }) }), new RegExp(`no \`${k}\` line`), /add .* \(the PR template\)/);
    fails(check({ pull: pull({ body: workBody.replace(re, `${k} <!-- what you ran -->`) }) }), new RegExp(`no \`${k}\``), /PR template/);
  });
});

describe('pr-check: release PR', () => {
  const rel = `Verdict: go at ${HEAD.slice(0, 7)}: the range passed release-readiness.\n\nNot run: nothing owed.\n\nRoll back: revert the merge on prod.\n\nCannot be undone: nothing.\n\n## Range\n\n- https://github.com/acme/widgets/pull/7`;
  const release = (o = {}, messages = [by('maint', `ok ${HEAD.slice(0, 7)}`)], extra = {}) => check({ pull: pull({ base: { ref: 'prod', sha: OLD }, head: { ref: 'main', sha: HEAD }, title: 'Release', body: rel, ...o }), issue: null, messages, ...extra });
  test('passes a release that keeps every rule, with no issue or review marker', () => passes(release()));
  test('over 500 words', () => fails(release({ body: `${rel}\n${'w '.repeat(500)}` }), /is \d+ words/, /cut it to 500/));
  test('no opening verdict', () => fails(release({ body: `Intro.\n${rel}` }), /does not open with its verdict/, /first line `Verdict:/));
  for (const k of ['Not run:', 'Roll back:', 'Cannot be undone:']) {
    test(`no \`${k}\` line`, () => fails(release({ body: rel.replace(new RegExp(`^${k}.*$`, 'm'), '') }), new RegExp(`no \`${k}\` line`), /release PR template/));
  }
  test('a live-run-owed PR in the range', () => fails(release({}, undefined, { owed: [9] }), /#9 in the range is labelled live-run-owed/, /run it against the real store/));
  test('the verdict names another commit, or none', () => {
    fails(release({ body: rel.replace(HEAD.slice(0, 7), OLD.slice(0, 7)) }), /verdict names 1234567, not the head abcdef1/, /name it in the Verdict line/);
    fails(release({ body: rel.replace(` at ${HEAD.slice(0, 7)}`, '') }), /verdict names no commit/, /name it in the Verdict line/);
  });
  test('no ok for the head', () => {
    fails(release({}, []), /the release has no `ok abcdef1`/, /comments `ok abcdef1`/);
    fails(release({}, [by('maint', `ok ${OLD.slice(0, 7)}`)]), /no `ok abcdef1`/, /a push needs a new one/);
  });
  test('a PR into prod from another branch is not checked', () => {
    const res = check({ pull: pull({ base: { ref: 'prod' } }) });
    assert.equal(res.state, 'success'); assert.match(p.description(res), /^not checked/);
  });
});

describe('pr-check: issue, lane and hold', () => {
  test('no linked issue, or a linked PR', () => {
    fails(check({ issue: null }), /links no issue/, /add `Closes #<n>`/);
    fails(check({ issue: issue({ pull_request: {} }) }), /#12 is a pull request/, /link the issue/);
  });
  test('linkedIssue reads Closes/Fixes/Refs #n and a same-repo issue URL, nothing else', () => {
    assert.equal(p.linkedIssue('Fixes #3', 'acme/widgets'), 3);
    assert.equal(p.linkedIssue('Refs https://github.com/acme/widgets/issues/4', 'acme/widgets'), 4);
    assert.equal(p.linkedIssue('Closes https://github.com/other/repo/issues/4', 'acme/widgets'), null);
    assert.equal(p.linkedIssue('See #5 <!-- Closes #6 -->', 'acme/widgets'), null);
  });
  test('the issue lacks acceptance criteria', () => {
    fails(check({ issue: issue({ body: '### Acceptance criteria\n\n_No response_\n\n### Lane\n\ntrivial' }) }), /no Acceptance criteria/, /`### Acceptance criteria` section/);
  });
  test('the issue lacks a lane; the issue form field stands in for the label', () => {
    fails(check({ issue: issue({ labels: [], body: '### Acceptance criteria\n\n1. x' }) }), /#12 has no lane/, /one lane:\* label/);
    fails(check({ issue: issue({ labels: [{ name: 'lane:trivial' }, { name: 'lane:ui' }] }) }), /has no lane/, /one lane:\* label/);
    passes(check({ issue: issue({ labels: [] }) }));
  });
  test('the lane is below the review.guarded or review.ui floor', () => {
    fails(check({ files: ['app/billing/plan.ts'] }), /lane:trivial is below the lane:guarded floor/, /relabel the issue lane:guarded/);
    fails(check({ files: ['app/routes/app.stock.tsx'], issue: lane('complex'), marker: 'success' }), /lane:complex is below the lane:ui floor/, /relabel the issue lane:ui/);
    fails(check({ files: null }), /below the lane:guarded floor/, /relabel/);
    passes(check({ files: ['app/routes/app.stock.tsx'], issue: lane('ui'), marker: 'success', messages: [by('maint', 'yes, ship it')] }));
  });
  test('hold on the PR or on its issue', () => {
    fails(check({ pull: pull({ labels: [{ name: 'hold' }] }) }), /PR is labelled hold/, /removes the label/);
    fails(check({ issue: issue({ labels: [{ name: 'lane:trivial' }, { name: 'hold' }] }) }), /#12 is labelled hold/, /removes the label/);
  });
});

describe('pr-check: review marker, the maintainer\'s yes and ok', () => {
  test('a non-trivial lane needs the review marker at success on the head', () => {
    for (const l of ['standard', 'complex']) fails(check({ issue: lane(l) }), new RegExp(`lane:${l} has no passing review at abcdef1`), /run the review workflow on the head/);
    fails(check({ issue: lane('standard'), marker: 'failure' }), /no passing review/, /shopify-app-kit\/review status/);
    passes(check({ issue: lane('standard'), marker: 'success' }));
    passes(check({ issue: lane('trivial'), marker: null }));
  });
  test('lane:ui needs the maintainer\'s yes; only an approver, by hand, without a Claude Code footer counts', () => {
    const ui = (messages) => check({ issue: lane('ui'), marker: 'success', messages });
    fails(ui([]), /lane:ui has no yes/, /approves the PR or comments "yes"/);
    fails(ui([by('dev', 'yes')]), /no yes/, /review.approvers login \(maint\)/);
    fails(ui([by('maint', 'yes', { performed_via_github_app: { slug: 'claude' } })]), /no yes/, /approves/);
    fails(ui([by('maint', 'yes\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_')]), /no yes/, /approves/);
    fails(check({ manifest: manifest({ approvers: [] }), issue: lane('ui'), marker: 'success', messages: [by('maint', 'yes')] }), /no yes/, /the list is empty/);
    passes(ui([by('Maint', 'Yes.')]));
    passes(ui([by('maint', '', { state: 'APPROVED' })]));
  });
  test('lane:guarded needs `ok <first 7 of head>` from an approver', () => {
    const g = (messages) => check({ files: ['app/billing/plan.ts'], issue: lane('guarded'), marker: 'success', messages });
    fails(g([]), /lane:guarded has no `ok abcdef1`/, /comments `ok abcdef1` after reading the head/);
    fails(g([by('maint', `ok ${OLD.slice(0, 7)}`)]), /no `ok abcdef1`/, /a push needs a new one/);
    fails(g([by('maint', `ok ${HEAD.slice(0, 8)}`)]), /no `ok abcdef1`/, /comments/);
    fails(g([by('dev', 'ok abcdef1')]), /no `ok abcdef1`/, /review.approvers/);
    passes(g([by('maint', 'Read it.\nok abcdef1')]));
  });
});

describe('pr-check: Dependabot', () => {
  test('skips the text, issue and lane rules; hold still applies', () => {
    const bot = (o = {}) => pull({ user: { login: 'dependabot[bot]' }, title: 'x'.repeat(90), body: 'Bumps a thing.', ...o });
    passes(check({ pull: bot(), issue: null, files: ['app/billing/plan.ts'] }));
    fails(check({ pull: bot({ labels: [{ name: 'hold' }] }), issue: null }), /labelled hold/, /removes the label/);
  });
});

describe('pr-check CLI', () => {
  test('dry run on a recorded payload: reads the recorded API, prints and would POST the status on the head', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-check-'));
    fs.mkdirSync(path.join(dir, '.claude'));
    fs.writeFileSync(path.join(dir, '.claude', 'shopify-app.json'), JSON.stringify(manifest()));
    const event = path.join(kitRoot, 'test', 'fixtures', 'pr-check', 'issue-comment-event.json');
    const recorded = path.join(kitRoot, 'test', 'fixtures', 'pr-check', 'recorded-api.json');
    const env = { ...process.env, GITHUB_EVENT_PATH: event, PR_CHECK_RECORDED: recorded, GITHUB_REPOSITORY: 'acme/widgets', GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '1' };
    const r = run(process.execPath, [path.join(kitRoot, 'hooks', 'pr-check.mjs')], { cwd: dir, env });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /::error::lane:guarded has no `ok abcdef1`; /);
    const postLine = r.stdout.split('\n').find((l) => l.startsWith('POST '));
    assert.match(postLine, new RegExp(`^POST /statuses/${HEAD} `));
    const posted = JSON.parse(postLine.slice(postLine.indexOf('{')));
    assert.deepEqual([posted.state, posted.context], ['failure', p.CONTEXT]);
    assert.match(posted.description, /^1 to fix: lane:guarded has no `ok abcdef1`/);
  });
});
