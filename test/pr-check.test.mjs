// hooks/pr-check.mjs: one failing and one passing fixture per rule, each failure carrying its fix, against fake
// PR, commit, issue and comment data; the CLI's dry run on a recorded payload and recorded API responses, and a
// failing API call that still posts a failure. Zero dependencies.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kitRoot } from './lib/fs.mjs';
import { run } from './lib/kit.mjs';
import * as p from '../hooks/pr-check.mjs';

const HEAD = 'abcdef1'.padEnd(40, '0'); const OLD = '1234567'.padEnd(40, '0'); const OK = `ok ${HEAD.slice(0, 12)}`; // an ok comment, which no rule reads
const REPO = 'acme/widgets'; const T = '2026-01-01T00:00:00Z';
const manifest = (review = {}) => ({ branches: { default: 'main', protected: ['main', 'prod'], promotion: { from: 'main', to: 'prod' } },
  review: { approvers: ['maint'], guarded: ['app/billing/**'], ui: ['app/routes/app.*'], ...review } });
const workBody = 'Adds the widget list so a merchant sees stock.\n\nVerified: npm test, 40 pass.\n\nNot run: nothing owed.\n\nSurprises: none.\n\nCloses #12';
const pull = (o = {}) => ({ number: 7, title: 'Merchants see widget stock', body: workBody, draft: false, labels: [], user: { login: 'dev' },
  base: { ref: 'main', sha: OLD }, head: { ref: 'claude/12-widgets', sha: HEAD }, ...o });
const issue = (o = {}) => ({ number: 12, labels: [{ name: 'lane:trivial' }], body: '### Outcome\n\nStock.\n\n### Acceptance criteria\n\n1. The list shows stock.\n\n### Lane\n\ntrivial', ...o });
const by = (login, body, o = {}) => ({ user: { login }, body, performed_via_github_app: null, created_at: T, updated_at: T, ...o });
const marker = (verdict = 'pass', sha = HEAD) => by('dev', `<!-- kit-review v2 sha=${sha} mode=standard verdict=${verdict} open= -->\nNo findings.`);
const commits = [{ author: { login: 'dev' } }];
const check = (o = {}) => p.check({ manifest: manifest(), repo: REPO, pull: pull(), commits, files: ['app/lib/stock.ts'], issue: issue(), comments: [], ...o });
const lane = (l, o = {}) => issue({ labels: [{ name: `lane:${l}` }], ...o });
// Asserts exactly one failure, matching `rule`, whose fix (after the first "; ") matches `fix`.
const fails = (res, rule, fix) => {
  assert.equal(res.state, 'failure', 'fails');
  assert.equal(res.errors.length, 1, res.errors.join(' | '));
  assert.match(res.errors[0], rule); assert.match(res.errors[0].split('; ').slice(1).join('; '), fix);
};
const passes = (res) => assert.deepEqual([res.state, res.errors], ['success', []]);
const fence = (s) => `\`\`\`\n${s}\n\`\`\``;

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
  for (const k of ['Verified:', 'Not run:']) test(`no \`${k}\` line outside a code fence`, () => {
    const re = new RegExp(`^${k}.*$`, 'm');
    fails(check({ pull: pull({ body: workBody.replace(re, '') }) }), new RegExp(`no \`${k}\` line`), /outside a code fence \(the PR template\)/);
    fails(check({ pull: pull({ body: workBody.replace(re, `${k} <!-- what you ran -->`) }) }), new RegExp(`no \`${k}\``), /PR template/);
    fails(check({ pull: pull({ body: workBody.replace(re, fence(`${k} npm test`)) }) }), new RegExp(`no \`${k}\``), /outside a code fence/);
  });
  test('not exactly one `Closes #N` or `Part of #N` outside a code fence', () => {
    fails(check({ pull: pull({ body: workBody.replace('Closes #12', '') }) }), /has 0 issue links/, /exactly one `Closes #<n>` or `Part of #<n>`/);
    fails(check({ pull: pull({ body: `${workBody}\nPart of #13` }) }), /has 2 issue links/, /exactly one/);
    fails(check({ pull: pull({ body: workBody.replace('Closes #12', fence('Closes #12')) }) }), /has 0 issue links/, /outside a code fence/);
    passes(check({ pull: pull({ body: workBody.replace('Closes #12', 'Part of #12') }) }));
    passes(check({ pull: pull({ body: workBody.replace('Closes #12', `Closes https://github.com/${REPO}/issues/12`) }) }));
    assert.deepEqual(p.issueLinks(`Closes https://github.com/other/repo/issues/4\nFixes #5\n<!-- Closes #6 -->`, REPO), [5]);
  });
  test('`owner/repo#N` and http or www issue URLs naming this repository count as links; another repository does not', () => {
    const forms = ['acme/widgets#13', 'ACME/Widgets#13', `http://github.com/${REPO}/issues/13`, `https://www.github.com/${REPO}/issues/13`, `http://www.github.com/${REPO}/issues/13`, `www.github.com/${REPO}/issues/13`];
    for (const f of forms) assert.deepEqual(p.issueLinks(`Closes #12\nFixes ${f}`, REPO), [12, 13], f);
    for (const f of ['other/widgets#13', 'acme/widgets2#13', 'xacme/widgets#13', `http://github.com/other/repo/issues/13`, `www.github.com/${REPO}x/issues/13`]) assert.deepEqual(p.issueLinks(`Closes #12\nFixes ${f}`, REPO), [12], f);
    const it = (n, o = {}) => lane('trivial', { number: n, ...o });
    passes(check({ pull: pull({ body: workBody.replace('Closes #12', 'Closes #12\nFixes acme/widgets#13') }), issues: [it(12), it(13)] }));
    fails(check({ pull: pull({ body: workBody.replace('Closes #12', 'Closes #12\nFixes acme/widgets#13') }), issues: [it(12), it(13, { labels: [{ name: 'lane:trivial' }, { name: 'hold' }] })] }), /issue #13 is labelled hold/, /removes the label/);
    fails(check({ pull: pull({ body: workBody.replace('Closes #12', `Part of #12\nCloses www.github.com/${REPO}/issues/13`) }) }), /has 2 issue links/, /exactly one/);
  });
  test('every keyword GitHub closes on counts as a link, with an optional colon', () => {
    const ks = ['close', 'closes', 'closed', 'fix', 'fixes', 'fixed', 'resolve', 'resolves', 'resolved', 'Closes:', 'FIXES:'];
    for (const k of ks) assert.deepEqual(p.issueLinks(`${k} #12`, REPO), [12], k);
    for (const k of ['closing', 'fixup', 'Refs', 'See']) assert.deepEqual(p.issueLinks(`${k} #12`, REPO), [], k);
    passes(check({ pull: pull({ body: workBody.replace('Closes #12', 'Fixes: #12') }) }));
  });
});

describe('pr-check: release PR', () => {
  const rel = `Verdict: go at ${HEAD.slice(0, 7)}: the range passed release-readiness.\n\nNot run: nothing owed.\n\nRoll back: revert the merge on prod.\n\nCannot be undone: nothing.\n\n## Range\n\n- https://github.com/acme/widgets/pull/7`;
  const release = (o = {}, comments = [], extra = {}) => check({ pull: pull({ base: { ref: 'prod', sha: OLD }, head: { ref: 'main', sha: HEAD }, title: 'Release', body: rel, ...o }), issue: null, comments, rangeTotal: 3, ...extra });
  test('passes a release that keeps every rule, with no issue or review marker', () => passes(release()));
  test('over 500 words', () => fails(release({ body: `${rel}\n${'w '.repeat(500)}` }), /is \d+ words/, /cut it to 500/));
  test('no opening verdict', () => fails(release({ body: `Intro.\n${rel}` }), /does not open with its verdict/, /first line `Verdict:/));
  for (const k of ['Not run:', 'Roll back:', 'Cannot be undone:']) {
    test(`no \`${k}\` line`, () => fails(release({ body: rel.replace(new RegExp(`^${k}.*$`, 'm'), '') }), new RegExp(`no \`${k}\` line`), /release PR template/));
  }
  test('a live-run-owed PR in the range', () => fails(release({}, [], { owed: [9] }), /#9 in the range is labelled live-run-owed/, /run it against the real store/));
  test('a range larger than the script read is too large to verify', () => {
    fails(release({}, [], { rangeTotal: 251 }), /too large to verify \(251 commits; the check reads 250\)/, /smaller steps/);
    passes(release({}, [], { rangeTotal: 250 }));
  });
  test('the verdict names another commit, or none', () => {
    fails(release({ body: rel.replace(HEAD.slice(0, 7), OLD.slice(0, 7)) }), /verdict names 1234567, not the head abcdef1/, /name it in the Verdict line/);
    fails(release({ body: rel.replace(` at ${HEAD.slice(0, 7)}`, '') }), /verdict names no commit/, /name it in the Verdict line/);
  });
  test('a PR into the promotion target from another branch takes the release rules', () => {
    const res = check({ pull: pull({ base: { ref: 'prod', sha: OLD } }) });
    assert.equal(res.lane, 'release'); assert.ok(res.errors.some((e) => /does not open with its verdict/.test(e)), res.errors.join(' | '));
    passes(release({ head: { ref: 'claude/12-widgets', sha: HEAD } }));
  });
  test('a promotion.to that is branches.default makes no PR a release', () => {
    const same = { ...manifest(), branches: { default: 'main', promotion: { from: 'dev', to: 'main' } } };
    assert.equal(p.kind(same, pull(), commits), 'work'); passes(check({ manifest: same }));
    fails(check({ manifest: same, issue: lane('standard') }), /lane:standard has no kit-review marker/, /review workflow/);
  });
  test('a PR into any other base is not checked', () => {
    const res = check({ pull: pull({ base: { ref: 'feature/x' } }) });
    assert.equal(res.state, 'success'); assert.ok(res.skip); assert.equal(p.kind(manifest(), pull({ base: { ref: 'feature/x' } }), commits), null);
  });
});

describe('pr-check: issue, lane and hold', () => {
  test('the linked number is a pull request', () => fails(check({ issue: issue({ pull_request: {} }) }), /#12 is not an issue/, /link the issue/));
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
    fails(check({ files: ['app/routes/app.stock.tsx'], issue: lane('complex'), comments: [marker()] }), /lane:complex is below the lane:ui floor/, /relabel the issue lane:ui/);
    fails(check({ files: null }), /below the lane:guarded floor/, /relabel/);
    passes(check({ files: ['app/lib/stock.ts'], issue: lane('complex'), comments: [marker()] }));
  });
  test('review.guardedExcept leaves the guarded floor, read from the base manifest; the manifest itself is always guarded', () => {
    const c = (files, guardedExcept, l = 'trivial') => check({ manifest: manifest({ guardedExcept }), files, issue: lane(l), comments: [marker()] });
    const below = /lane:\w+ is below the lane:guarded floor/;
    passes(c(['app/billing/plan.test.ts'], ['**/*.test.ts']));
    for (const ex of [undefined, []]) fails(c(['app/billing/plan.test.ts'], ex), below, /relabel the issue lane:guarded/);
    fails(c(['app/billing/plan.test.ts', 'app/billing/plan.ts'], ['**/*.test.ts']), below, /relabel the issue lane:guarded/);
    for (const ex of [undefined, ['**'], ['.claude/**']]) fails(c(['.claude/shopify-app.json'], ex, 'complex'), below, /relabel the issue lane:guarded/);
    passes(c(['app/billing/plan.ts', 'app/lib/stock.ts'], ['**']));
    fails(c(['app/routes/app.stock.tsx'], ['**'], 'complex'), /below the lane:ui floor/, /relabel the issue lane:ui/);
    fails(c(null, ['**']), below, /relabel/);
    const src = fs.readFileSync(path.join(kitRoot, 'hooks', 'pr-check.mjs'), 'utf8');
    for (const f of ['.claude/shopify-app.json', '.Claude/Shopify-App.JSON', '.github/kit/pr-check.mjs', '.GitHub/kit/next.mjs', '.github/workflows/kit-pr-check.yml']) {
      for (const ex of [['**'], ['**/*.mjs', '**/*.yml', '**/*.json']]) {
        fails(c([f], ex), /lane:trivial is below the lane:guarded floor of .*always-guarded \.claude\/shopify-app\.json, \.github\/kit, \.github\/workflows\/kit-pr-check\.yml/, /relabel the issue lane:guarded/);
      }
    }
    passes(c(['.github/workflows/ci.yml', '.github/kitchen.md'], ['**']));
    assert.doesNotMatch(src, /\/contents\//, 'the manifest is the checkout of the default branch, never read from the PR');
  });
  test('review.uiExcept leaves the ui floor only; guarded and the file cap ignore it', () => {
    const c = (files, uiExcept) => check({ manifest: manifest({ uiExcept, guarded: ['app/billing/**', 'app/routes/app.billing*'] }), files, issue: lane('complex'), comments: [marker()] });
    const ui = [/lane:complex is below the lane:ui floor of the review\.ui paths \(less review\.uiExcept\)/, /relabel the issue lane:ui/];
    for (const ex of [undefined, []]) fails(c(['app/routes/app.stock.test.tsx'], ex), ...ui);
    passes(c(['app/routes/app.stock.test.tsx'], ['**/*.test.tsx']));
    fails(c(['app/routes/app.stock.test.tsx', 'app/routes/app.stock.tsx'], ['**/*.test.tsx']), ...ui);
    fails(c(['app/routes/app.billing.test.tsx'], ['**/*.test.tsx']), /below the lane:guarded floor/, /relabel the issue lane:guarded/);
    fails(c(null, ['**']), /below the lane:guarded floor/, /relabel the issue lane:guarded/);
  });
  test('hold on the PR or on its issue', () => {
    fails(check({ pull: pull({ labels: [{ name: 'hold' }] }) }), /PR is labelled hold/, /removes the label/);
    fails(check({ issue: issue({ labels: [{ name: 'lane:trivial' }, { name: 'hold' }] }) }), /#12 is labelled hold/, /removes the label/);
  });
});

describe('pr-check: a batch of issues', () => {
  const body = (...refs) => workBody.replace('Closes #12', refs.join('\n'));
  const it = (n, l = 'trivial', o = {}) => lane(l, { number: n, ...o });
  const b = (refs, issues, o = {}) => check({ pull: pull({ body: body(...refs) }), issues, ...o });
  const two = ['Closes #12', 'Closes #13'];
  test('two to five `Closes` of trivial issues pass at lane:trivial with no marker; one standard issue needs it', () => {
    const r = b(two, [it(12), it(13)]); passes(r); assert.equal(r.lane, 'trivial');
    passes(b([12, 13, 14, 15, 16].map((n) => `Closes #${n}`), [12, 13, 14, 15, 16].map((n) => it(n))));
    fails(b(two, [it(12), it(13, 'standard')]), /lane:standard has no kit-review marker/, /review workflow/);
    const s = b(two, [it(12), it(13, 'standard')], { comments: [marker()] }); passes(s); assert.equal(s.lane, 'standard');
    passes(b(['Closes #12', `Closes https://github.com/${REPO}/issues/13`], [it(12), it(13)]));
  });
  test('a complex, ui or guarded issue, or a file at the guarded or ui floor, is split out', () => {
    for (const l of ['complex', 'ui', 'guarded']) fails(b(two, [it(12), it(13, l)], { comments: [marker()] }), new RegExp(`issue #13 is lane:${l}, which cannot share a PR`), /split #13 into its own PR/);
    for (const [f, floor] of [[['app/billing/plan.ts'], 'guarded'], [['app/routes/app.x.tsx'], 'ui'], [['.claude/shopify-app.json'], 'guarded'], [null, 'guarded']]) {
      fails(b(two, [it(12), it(13)], { files: f }), new RegExp(`the batch changes files at the lane:${floor} floor`), /split those files and their issue into their own PR/);
    }
  });
  test('more than five issues, or `Part of` among several links, fails', () => {
    fails(b([1, 2, 3, 4, 5, 6].map((n) => `Closes #${n}`), []), /the body links 6 issues/, /PRs of at most 5 `Closes #<n>` lines/);
    fails(b(['Closes #12', 'Part of #13'], [it(12), it(13)]), /the body has 2 issue links/, /exactly one `Closes #<n>` or `Part of #<n>`, or two to five `Closes #<n>` lines/);
    fails(b(['Part of #12', 'Closes #12', 'Closes #13'], [it(12), it(13)]), /the body has 3 issue links/, /two to five `Closes #<n>` lines/);
    fails(b(['Closes #12', 'Part of #12'], [it(12)]), /the body has 2 issue links/, /exactly one/);
  });
  test('a batch counts and reads every closing keyword; excepted files alone keep it off the floor', () => {
    fails(b([...two, 'Fixes #17'], [it(12), it(13), it(17, 'trivial', { labels: [{ name: 'lane:trivial' }, { name: 'hold' }] })]), /issue #17 is labelled hold/, /removes the label/);
    passes(b(['Closes #12', 'Resolved: #13'], [it(12), it(13)]));
    passes(b(two, [it(12), it(13)], { manifest: manifest({ guardedExcept: ['**/*.test.ts'] }), files: ['app/billing/plan.test.ts'] }));
  });
  test('each issue keeps the one-issue rules: acceptance criteria, no hold, a lane, an issue', () => {
    fails(b(two, [it(12), it(13, 'trivial', { body: '### Lane\n\ntrivial' })]), /issue #13 has no Acceptance criteria/, /`### Acceptance criteria` section/);
    fails(b(two, [it(12), it(13, 'trivial', { labels: [{ name: 'lane:trivial' }, { name: 'hold' }] })]), /issue #13 is labelled hold/, /removes the label/);
    fails(b(two, [it(12), it(13, 'trivial', { labels: [], body: '### Acceptance criteria\n\n1. x' })]), /issue #13 has no lane/, /one lane:\* label/);
    fails(b(two, [it(12), it(13, 'trivial', { pull_request: {} })]), /#13 is not an issue/, /link the issue/);
    passes(b(two, [it(12), it(13, 'trivial', { state: 'closed' })]));
  });
  test('the same issue twice, a fenced `Closes` and another repository count as one link, checked as today', () => {
    for (const refs of [['Closes #12', `Closes https://github.com/${REPO}/issues/12`], ['Closes #12', fence('Closes #13')], ['Closes #12', 'Closes https://github.com/other/repo/issues/4']]) {
      assert.deepEqual(p.links(body(...refs), REPO), [12]); passes(b(refs, [it(12)]));
    }
    fails(check({ pull: pull({ body: body('Closes #12', 'Closes #12') }), files: ['app/billing/plan.ts'] }), /lane:trivial is below the lane:guarded floor/, /relabel the issue lane:guarded/);
  });
});

describe('pr-check: the review workflow reads a batch', () => {
  test('workflows/review.js takes every linked issue\'s criteria, not the first', () => {
    const src = fs.readFileSync(path.join(kitRoot, 'workflows', 'review.js'), 'utf8');
    assert.match(src, /every number in the PR body's link lines .*one to five .*each issue's \\`### Acceptance criteria\\` section verbatim, headed/);
    assert.match(src, /issue: \{ type: 'string' \}/);
  });
});

describe('pr-check: long bodies', () => {
  test('unclosed HTML comments are stripped in linear time', () => {
    const junk = '<!-- '.repeat(12000); const t = Date.now();
    const r = check({ pull: pull({ body: `${workBody}\n${junk}` }), issue: issue({ body: `${issue().body}\n${junk}` }) });
    assert.ok(Date.now() - t < 400, `${Date.now() - t} ms`); assert.match(r.errors.join(), /body is \d+ words/);
    passes(check({ pull: pull({ body: `${workBody}\n<!-- a -->\n<!-- b\n-->` }) }));
  });
  test('the link patterns are linear on 60,000-character inputs', () => {
    const N = 60000; const url = `https://www.github.com/${REPO}/issues/`;
    const bodies = ['Closes '.repeat(N / 7), `Closes${' '.repeat(N)}x`, `Fixes #${'1'.repeat(N)}x`, `Fixes acme/widgets#${'1'.repeat(N)}x`, `Closes ${url}`.repeat(N / 45),
      `Closes http://${'www.'.repeat(N / 4)}`, `${'acme/widgets#'.repeat(N / 13)}`, `Part of${' \t'.repeat(N / 2)}#1`];
    for (const b of bodies) { const t = Date.now(); p.issueLinks(b, REPO); assert.ok(Date.now() - t < 100, `${b.slice(0, 20)}: ${Date.now() - t} ms`); }
  });
});

describe('pr-check: the review marker', () => {
  const std = (comments) => check({ issue: lane('standard'), comments });
  test('a non-trivial lane needs the latest marker at the head to say verdict=pass', () => {
    for (const l of ['standard', 'complex']) fails(check({ issue: lane(l) }), new RegExp(`lane:${l} has no kit-review marker with verdict=pass at abcdef1`), /run the review workflow on the head/);
    fails(std([marker('pass', OLD)]), /no kit-review marker/, /review workflow/);
    fails(std([marker('fix')]), /\(verdict=fix\)/, /review workflow/);
    fails(std([marker('pass'), marker('stop')]), /\(verdict=stop\)/, /review workflow/);
    fails(std([by('dev', `Note.\n${marker().body}`)]), /no kit-review marker/, /review workflow/);
    passes(std([marker('fix'), marker('pass')]));
    passes(check({ issue: lane('trivial') }));
  });
});

describe('pr-check: the maintainer\'s yes', () => {
  const link = (id) => `### Acceptance criteria\n\n1. x\n\n### Owner has seen it\n\n- [X] agreed: https://github.com/${REPO}/issues/12#issuecomment-${id}`;
  const on = (n, r = REPO) => ({ issue_url: `https://api.github.com/repos/${r}/issues/${n}` });
  const seenBy = (login, body, o = {}) => by(login, body, { ...on(12), ...o });
  const ui = (seen, body = link(55)) => check({ files: ['app/routes/app.stock.tsx'], issue: lane('ui', { body }), comments: [marker()], seen });
  test('lane:ui needs the comment the issue\'s "Owner has seen it" field links, by an approver, by hand', () => {
    fails(ui(null), /lane:ui has no yes/, /"Owner has seen it" field links that comment/);
    fails(ui(seenBy('maint', 'Seen it, yes.'), '### Acceptance criteria\n\n1. x\n\n### Owner has seen it\n\n- [X] agreed'), /no yes/, /field links/);
    fails(ui(seenBy('dev', 'yes')), /no yes/, /review.approvers login \(maint\)/);
    fails(ui(seenBy('maint', 'yes', { performed_via_github_app: { slug: 'claude' } })), /no yes/, /field links/);
    fails(ui(seenBy('maint', 'yes', { updated_at: '2026-01-02T00:00:00Z' })), /no yes/, /unedited/);
    fails(ui(seenBy('maint', 'yes\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_')), /no yes/, /field links/);
    passes(ui(seenBy('Maint', 'yes')));
    assert.equal(p.seenLink(lane('ui', { body: link(55) }), REPO), 55);
    assert.equal(p.seenLink(lane('ui', { body: link(55).replace(REPO, 'other/repo') }), REPO), null);
  });
  test('the yes counts on the UI issue or this PR only, by where the fetched comment sits, never the link text', () => {
    passes(ui(seenBy('maint', 'yes', on(12)))); passes(ui(seenBy('maint', 'yes', on(7))));
    for (const o of [on(99), on(8), on(12, 'other/repo'), { issue_url: undefined }]) fails(ui(seenBy('maint', 'yes', o)), /no yes/, /on issue #12 or this PR.*a comment on this PR or a push re-runs the check/);
    passes(ui(seenBy('maint', 'yes', on(12)), link(55).replace('issues/12#', 'issues/99#')));
  });
  test('the yes counts only when `yes` is the first word of its first line', () => {
    for (const b of ['yes', 'Yes', 'YES.', 'yes, ship it', ' yes', 'yes!\nThe copy reads right.']) passes(ui(seenBy('maint', b)));
    for (const b of ['yesterday…', 'yes-man', 'yes/no', 'ok', '', '> yes', 'Seen the screens and copy; yes.', 'Looks good.\nyes']) {
      fails(ui(seenBy('maint', b)), /lane:ui has no yes/, /whose first line is `yes`/);
    }
  });
  test('a review body or an approval is never read: check takes conversation comments only', () => {
    const u = check({ files: ['app/routes/app.stock.tsx'], issue: lane('ui', { body: link(55) }), comments: [marker()], reviews: [by('maint', 'yes', { state: 'APPROVED', ...on(12) })] });
    fails(u, /lane:ui has no yes/, /comments/);
    assert.doesNotMatch(fs.readFileSync(path.join(kitRoot, 'hooks', 'pr-check.mjs'), 'utf8'), /\/reviews/, 'the script never fetches reviews');
  });
});

describe('pr-check: the maintainer\'s merge is the approval', () => {
  const rel = `Verdict: go at ${HEAD.slice(0, 7)}: the range passed release-readiness.\n\nNot run: nothing owed.\n\nRoll back: revert the merge on prod.\n\nCannot be undone: nothing.`;
  const release = (o = {}, extra = {}) => check({ pull: pull({ base: { ref: 'prod', sha: OLD }, head: { ref: 'main', sha: HEAD }, title: 'Release', body: rel, ...o }), issue: null, rangeTotal: 3, ...extra });
  const guarded = (comments) => check({ files: ['app/billing/plan.ts'], issue: lane('guarded'), comments });
  const noOk = (res) => res.errors.forEach((e) => assert.doesNotMatch(e, /\bok\b/, e));
  test('lane:guarded with a pass marker at the head and no ok passes', () => passes(guarded([marker()])));
  test('lane:guarded with no pass marker at the head fails for the marker alone', () => {
    for (const c of [[], [marker('pass', OLD)], [marker('fix')]]) { const r = guarded(c); fails(r, /lane:guarded has no kit-review marker with verdict=pass at abcdef1/, /review workflow/); noOk(r); }
  });
  test('a release with its Verdict, Not run, Roll back and Cannot be undone lines and no ok passes', () => passes(release()));
  test('a release missing one of those lines, or with a live-run-owed PR in its range, fails for that reason alone', () => {
    for (const k of ['Verdict:', 'Not run:', 'Roll back:', 'Cannot be undone:']) {
      const r = release({ body: rel.replace(new RegExp(`^${k}.*$`, 'm'), 'Intro.') }); assert.equal(r.errors.length, 1, r.errors.join(' | ')); noOk(r);
    }
    const r = release({}, { owed: [9] }); fails(r, /#9 in the range is labelled live-run-owed/, /real store/); noOk(r);
  });
  test('lane:ui without the maintainer\'s yes fails as before', () => {
    const r = check({ files: ['app/routes/app.stock.tsx'], issue: lane('ui'), comments: [marker()] }); fails(r, /lane:ui has no yes from the maintainer/, /`yes`/); noOk(r);
  });
  test('an ok comment is ignored: every PR gets the same result with it as without it', () => {
    const oks = [by('maint', OK), by('maint', `ok ${HEAD}`), by('maint', `ok ${OLD.slice(0, 12)}`), by('dev', OK)];
    const cases = [(c) => guarded([marker(), ...c]), (c) => guarded(c), (c) => release({}, { comments: c }), (c) => release({ body: 'x' }, { comments: c }),
      (c) => check({ issue: lane('standard'), comments: [marker(), ...c] }), (c) => check({ comments: c }),
      (c) => check({ files: ['app/routes/app.stock.tsx'], issue: lane('ui'), comments: [marker(), ...c] })];
    for (const f of cases) for (const o of oks) assert.deepEqual(f([o]), f([]));
    assert.equal(p.okAt, undefined, 'no ok predicate is exported');
  });
  test('the floors, batches, the always-guarded set and the Dependabot path are as before', () => {
    fails(check({ files: ['app/billing/plan.ts'], issue: lane('standard'), comments: [marker()] }), /below the lane:guarded floor/, /relabel the issue lane:guarded/);
    fails(check({ files: ['app/routes/app.stock.tsx'], issue: lane('standard'), comments: [marker()] }), /below the lane:ui floor/, /relabel the issue lane:ui/);
    fails(check({ files: ['.github/kit/pr-check.mjs'], issue: lane('complex'), comments: [marker()] }), /always-guarded/, /lane:guarded/);
    passes(check({ files: ['.github/kit/pr-check.mjs'], issue: lane('guarded'), comments: [marker()] }));
    const two = { pull: pull({ body: `${workBody}\nCloses #13` }), issues: [issue(), issue({ number: 13 })] }; passes(check(two));
    fails(check({ ...two, files: ['app/billing/plan.ts'] }), /batch changes files at the lane:guarded floor/, /own PR/);
    passes(check({ pull: pull({ user: { login: 'dependabot[bot]' }, title: 'x'.repeat(90), body: '' }), commits: [{ author: { login: 'dependabot[bot]' }, commit: { verification: { verified: true } } }], issue: null }));
  });
});

describe('pr-check: Dependabot', () => {
  const bot = (o = {}) => pull({ user: { login: 'dependabot[bot]' }, title: 'x'.repeat(90), body: 'Bumps a thing.', ...o });
  const signed = (verified) => ({ author: { login: 'dependabot[bot]' }, commit: { verification: { verified } } });
  const botCommits = [signed(true)];
  test('skips the text, issue and lane rules when it authored the PR and every commit; hold still applies', () => {
    passes(check({ pull: bot(), commits: botCommits, issue: null, files: ['app/billing/plan.ts'] }));
    fails(check({ pull: bot({ labels: [{ name: 'hold' }] }), commits: botCommits, issue: null }), /labelled hold/, /removes the label/);
  });
  test('a Dependabot commit GitHub does not verify brings the rules back', () => {
    for (const c of [signed(false), { author: { login: 'dependabot[bot]' } }, { author: { login: 'dependabot[bot]' }, commit: { verification: { verified: 'true' } } }]) {
      const cs = [signed(true), c]; assert.equal(p.kind(manifest(), bot(), cs), 'work');
      const res = check({ pull: bot(), commits: cs, issue: null });
      assert.ok(res.errors.some((e) => /title is 90 characters/.test(e)) && res.errors.some((e) => /0 issue links/.test(e)), res.errors.join(' | '));
    }
    assert.equal(p.kind(manifest(), bot(), [signed(true), signed(true)]), 'bot');
  });
  test('a commit by another author on a Dependabot PR brings the rules back', () => {
    const res = check({ pull: bot(), commits: [...botCommits, { author: { login: 'dev' } }], issue: null });
    assert.equal(res.state, 'failure');
    assert.ok(res.errors.some((e) => /title is 90 characters/.test(e)) && res.errors.some((e) => /0 issue links/.test(e)), res.errors.join(' | '));
  });
});

describe('pr-check CLI', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-check-'));
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude', 'shopify-app.json'), JSON.stringify(manifest()));
  const fixtures = path.join(kitRoot, 'test', 'fixtures', 'pr-check');
  const cli = (event, recorded) => run(process.execPath, [path.join(kitRoot, 'hooks', 'pr-check.mjs')], { cwd: dir, env: { ...process.env,
    GITHUB_EVENT_PATH: event, PR_CHECK_RECORDED: recorded, GITHUB_REPOSITORY: REPO, GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '1' } });
  const posted = (stdout) => { const l = stdout.split('\n').find((x) => x.startsWith('POST ')); return { path: l.split(' ')[1], ...JSON.parse(l.slice(l.indexOf('{'))) }; };

  test('dry run on a recorded payload: reads the recorded API, prints and would POST the status on the head', () => {
    const r = cli(path.join(fixtures, 'issue-comment-event.json'), path.join(fixtures, 'recorded-api.json'));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /::error::/);
    const s = posted(r.stdout);
    assert.deepEqual([s.path, s.state, s.context, s.description], [`/statuses/${HEAD}`, 'success', p.CONTEXT, 'lane:guarded passes']);
    const rec = JSON.parse(fs.readFileSync(path.join(fixtures, 'recorded-api.json'), 'utf8'));
    rec['/issues/7/comments?per_page=100&page=1'] = []; const file = path.join(dir, 'nomarker.json'); fs.writeFileSync(file, JSON.stringify(rec));
    const f = cli(path.join(fixtures, 'issue-comment-event.json'), file);
    assert.equal(f.status, 1, f.stdout + f.stderr);
    assert.match(posted(f.stdout).description, /^1 to fix: lane:guarded has no kit-review marker with verdict=pass at abcdef1/);
  });

  test('a batch reads every linked issue; an unreadable one posts a failure', () => {
    const rec = JSON.parse(fs.readFileSync(path.join(fixtures, 'recorded-api.json'), 'utf8'));
    rec['/pulls/7'].body = rec['/pulls/7'].body.replace('Closes #12', 'Closes #12\nCloses #13');
    rec['/issues/13'] = { ...rec['/issues/12'], number: 13, labels: [{ name: 'lane:trivial' }] };
    const file = path.join(dir, 'batch.json'); fs.writeFileSync(file, JSON.stringify(rec));
    const r = cli(path.join(fixtures, 'issue-comment-event.json'), file);
    assert.equal(r.status, 1); assert.match(r.stdout, /::error::issue #12 is lane:guarded, which cannot share a PR; split #12/);
    delete rec['/issues/13']; fs.writeFileSync(file, JSON.stringify(rec));
    assert.match(posted(cli(path.join(fixtures, 'issue-comment-event.json'), file).stdout).description, /could not read the PR; re-run it: GET \/issues\/13/);
  });

  test('a Dependabot or release PR never reads the issues its body names', () => {
    const rec = JSON.parse(fs.readFileSync(path.join(fixtures, 'recorded-api.json'), 'utf8'));
    Object.assign(rec['/pulls/7'], { user: { login: 'dependabot[bot]' }, body: 'Bumps x.\n\nCloses #901\nCloses #902' });
    rec['/pulls/7/commits?per_page=100&page=1'] = [{ author: { login: 'dependabot[bot]' }, commit: { verification: { verified: true } } }];
    const file = path.join(dir, 'bot.json'); fs.writeFileSync(file, JSON.stringify(rec));
    const r = cli(path.join(fixtures, 'issue-comment-event.json'), file);
    assert.equal(r.status, 0, r.stdout); assert.equal(posted(r.stdout).state, 'success');
    assert.deepEqual(['release', 'bot', 'work', 'release', null], [
      p.kind(manifest(), pull({ base: { ref: 'prod' }, head: { ref: 'main' } }), []), p.kind(manifest(), pull({ user: { login: 'dependabot[bot]' } }), [{ author: { login: 'dependabot[bot]' }, commit: { verification: { verified: true } } }]),
      p.kind(manifest(), pull(), commits), p.kind(manifest(), pull({ base: { ref: 'prod' } }), []), p.kind(manifest(), pull({ base: { ref: 'feature/x' } }), [])]);
  });

  test('a PR into neither branches.default nor the promotion target posts no status', () => {
    const rec = JSON.parse(fs.readFileSync(path.join(fixtures, 'recorded-api.json'), 'utf8'));
    rec['/pulls/7'].base.ref = 'feature/x';
    const file = path.join(dir, 'other.json'); fs.writeFileSync(file, JSON.stringify(rec));
    const r = cli(path.join(fixtures, 'issue-comment-event.json'), file);
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.doesNotMatch(r.stdout, /^POST /m);
  });

  test('a release PR from another branch reads the range and takes the release text rules', () => {
    const rec = JSON.parse(fs.readFileSync(path.join(fixtures, 'recorded-api.json'), 'utf8'));
    rec['/pulls/7'].base.ref = 'prod';
    rec[`/compare/${OLD}...${HEAD}`] = { total_commits: 1, commits: [{ sha: HEAD }] };
    rec['/issues?labels=live-run-owed&state=all&per_page=100&page=1'] = [];
    const file = path.join(dir, 'release.json'); fs.writeFileSync(file, JSON.stringify(rec));
    const r = cli(path.join(fixtures, 'issue-comment-event.json'), file);
    assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stdout, /::error::the release body does not open with its verdict/);
    assert.equal(posted(r.stdout).state, 'failure');
  });

  test('a failing API call posts a failure with the reason, never leaves the old status', () => {
    const rec = JSON.parse(fs.readFileSync(path.join(fixtures, 'recorded-api.json'), 'utf8'));
    delete rec['/pulls/7/commits?per_page=100&page=1'];
    const file = path.join(dir, 'broken.json'); fs.writeFileSync(file, JSON.stringify(rec));
    const r = cli(path.join(fixtures, 'issue-comment-event.json'), file);
    assert.equal(r.status, 1);
    const s = posted(r.stdout);
    assert.deepEqual([s.path, s.state], [`/statuses/${HEAD}`, 'failure']);
    assert.match(s.description, /could not read the PR; re-run it: GET \/pulls\/7\/commits/);
  });
});
