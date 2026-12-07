// Runs workflows/review.js and canary.js under a stub of the Workflow runtime (agent/parallel/phase/log/args) with
// canned output, so each script's own logic is tested offline: the lane's reviewers, the marker pr-check parses,
// evidence-only findings, one verify pass; the canary's stages, its table and the reads that keep it to its own PR.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { kitRoot, read } from './lib/fs.mjs';

const scripts = Object.fromEntries(['review', 'canary'].map((n) => [n, read('workflows', `${n}.js`)]));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

// The runtime wraps the body in an async function (top-level `return` is allowed); mirror that.
function load(name) {
  return new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', scripts[name].replace(/^export const meta/, 'const meta'));
}

// workflows/review.js (#189): one fixture per lane, the marker pr-check parses, evidence-only findings, one verify pass.
describe('review under a stub runtime', async () => {
  const { MARKER } = await import('../hooks/pr-check.mjs');
  const head = 'c'.repeat(40);
  const RULES = scripts.review.match(/^const RULES = `([^`]+)`/m)[1];
  const scope = (changedFiles) => ({ repo: 'acme/widget-app', headSha: head, issue: 9, criteria: '1. Points never go negative.', changedFiles, diff: 'diff --git a/x b/x',
    paths: { prisma: 'web/prisma', extensions: ['extensions/'], server: ['web/app/shopify.server.ts', 'web/app/routes/webhooks.'] }, guarded: ['web/app/billing/'], houseRules: '' });
  const f = (level, extra = {}) => ({ level, rule: 'criterion 1', file: 'web/app/points.ts', line: 4, claim: 'goes negative.', evidence: 'redeem(5) on 3 points returns -2', ...extra });
  const go = async (args, files, outs = {}) => {
    const calls = []; const logs = [];
    const agent = async (prompt, opts) => {
      calls.push({ prompt, opts });
      assert.ok(typeof opts.model === 'string' && opts.model, `${opts.label} names its model`);
      if (opts.label === 'scope') return scope(files);
      return outs[opts.label] ?? { findings: [], deleteOrReuse: 'nothing', notVerifiedOnShopify: 'nothing', fixed: [] };
    };
    const parallel = (t) => Promise.all(t.map((x) => Promise.resolve().then(x).catch(() => null)));
    const out = await load('review')(agent, parallel, null, () => {}, (m) => logs.push(m), { pr: 12, ...args }, null);
    return { out, calls, logs, launched: calls.filter((c) => c.opts.label !== 'scope').map((c) => c.opts.label).sort() };
  };
  const lanes = {
    trivial: [['web/app/points.ts'], []],
    standard: [['web/app/shopify.server.ts', 'web/prisma/schema.prisma', 'extensions/block/x.liquid'], ['general']],
    complex: [['web/app/points.ts', 'web/prisma/migrations/1_x/migration.sql'], ['general', 'prisma-migration-reviewer', 'qa']],
    ui: [['web/app/routes/app.points.tsx', 'extensions/block/x.liquid'], ['general', 'qa', 'storefront-extension-reviewer', 'ux-reviewer']],
    guarded: [['web/app/billing/charge.ts', 'web/app/routes/webhooks.orders.ts'], ['general', 'independent', 'security-reviewer']],
  };
  for (const [lane, [files, want]] of Object.entries(lanes)) {
    test(`lane ${lane} runs ${want.join(', ') || 'nothing'}`, async () => {
      const { out, calls, launched } = await go({ lane, screenshots: ['shots/390.png', 'shots/1280.png'], models: { default: 'opus', mechanical: 'haiku', qa: 'sonnet' } }, files);
      assert.deepEqual(launched, want);
      if (lane === 'trivial') return assert.deepEqual([calls.length, out.result, out.comment], [0, 'pass', null]);
      for (const c of calls) assert.equal(c.opts.model, c.opts.label === 'scope' ? 'haiku' : c.opts.label === 'qa' ? 'sonnet' : 'opus', `${c.opts.label} model from review.models`);
      assert.equal(calls.find((c) => c.opts.label === 'general').opts.agentType, undefined, 'the general review is a plain prompt');
      for (const c of calls.filter((x) => x.opts.label !== 'scope')) assert.ok(c.prompt.includes(RULES), `${c.opts.label} carries the finding rules`);
      assert.match(calls[0].prompt, /application\/vnd\.github\.diff/);
      assert.match(calls[0].prompt, /Never check out/);
      const m = MARKER.exec(out.comment.split('\n')[0]);
      assert.deepEqual([m?.[1], m?.[2], out.result], [head, 'pass', 'pass']);
      assert.match(out.comment, /\nNot verified on Shopify: /);
    });
  }

  test('a finding without evidence is rejected; an evidenced one blocks with verdict fix', async () => {
    const { out } = await go({ lane: 'standard' }, ['web/app/points.ts'], { general: { findings: [f('Blocks merge'), f('Blocks merge', { evidence: '' }), f('Note', { rule: '' })], deleteOrReuse: 'clamp() exists in utils', notVerifiedOnShopify: 'nothing' } });
    assert.deepEqual([out.result, out.findings.length, out.rejected.length], ['fix', 1, 2]);
    assert.match(out.comment.split('\n')[0], /verdict=fix open=1 -->$/);
    assert.match(out.comment, /Blocks merge\n- `web\/app\/points\.ts:4` criterion 1: goes negative\. Evidence: redeem\(5\)/);
    assert.match(out.comment, /Could have been deleted or reused: general: clamp\(\) exists in utils/);
  });

  test('round 2 verifies once and never downgrades; open findings end in stop: escalate; a third round is refused', async () => {
    const earlier = [f('Blocks merge'), f('Note', { line: 9 })];
    const base = { lane: 'complex', round: 2, findings: earlier, reviewedSha: 'b'.repeat(40) };
    const fixed = await go(base, ['web/app/points.ts'], { verify: { findings: [], fixed: [{ n: 1, evidence: 'redeem(5) on 3 points now throws' }, { n: 2, evidence: '' }], deleteOrReuse: '', notVerifiedOnShopify: 'nothing' } });
    assert.deepEqual(fixed.launched, ['verify']);
    assert.match(fixed.calls[0].prompt, /compare\/b{40}\.\.\.<headSha>/);
    assert.deepEqual([fixed.out.result, fixed.out.findings.map((x) => x.level)], ['pass', ['Note']], 'the note without fix evidence stays');
    const open = await go(base, ['web/app/points.ts'], { verify: { findings: [], fixed: [{ n: 1, evidence: '' }], deleteOrReuse: '', notVerifiedOnShopify: '' } });
    assert.equal(open.out.result, 'stop: escalate');
    assert.match(open.out.comment.split('\n')[0], new RegExp(`sha=${head} mode=complex-verify verdict=stop open=1`));
    const third = await go({ lane: 'complex', round: 3 }, ['web/app/points.ts']);
    assert.deepEqual([third.calls.length, third.out.result, third.out.comment], [0, 'stop: escalate', null]);
  });

  test('it posts nothing and writes no review; nothing it replaced is left (0.24.0)', () => {
    assert.doesNotMatch(scripts.review, /-X POST|--method POST|\/reviews|gh pr |git checkout|git switch/);
    for (const n of ['pre-pr-review', 'release-readiness', 'plan-review']) assert.ok(!fs.existsSync(path.join(kitRoot, 'workflows', `${n}.js`)), n);
    for (const n of ['review', 'independent-review']) assert.ok(!fs.existsSync(path.join(kitRoot, 'skills', n)), n);
  });
});

// workflows/canary.js (#198): stubbed stages, the table it returns, a failed stage that stops the run, and the reads that
// keep it to its own issue and PR.
describe('canary under a stub runtime', () => {
  const sha = 'd'.repeat(40);
  const branch = 'claude/canary';
  const STAGES = ['issue', 'session', 'preflight', 'draft-pr', 'review', 'pr-check', 'required-checks', 'cleanup'];
  const ISSUE = { found: true, startedAt: 1000, endedAt: 1010, repositoryUrl: 'https://api.github.com/repos/acme-co/widget-app', isPullRequest: false, state: 'open',
    labels: ['lane:standard'], body: '### Acceptance criteria\n1. The canary PR changes no file.\n' };
  const pass = (label) => ({ ok: true, startedAt: 1000 + 10 * STAGES.indexOf(label) + 5, endedAt: 1000 + 10 * (STAGES.indexOf(label) + 1), evidence: `${label} fine at https://github.com/acme-co/widget-app/pull/41 (#41, PR 41, session_abc, closed PR 41.)`,
    ...(label === 'session' ? { sessionId: 'session_x' } : {}), ...(label === 'draft-pr' ? { pr: 41 } : {}) });
  const prRead = (label) => ({ found: true, number: 41, headRef: branch, headRepo: 'Acme-Co/Widget-App', headSha: sha, draft: true, autoMerge: false, changedFiles: 0, merged: false, state: label === 'pr-state:closed' ? 'closed' : 'open' });
  const go = async ({ args = {}, outs = {}, review = { result: 'pass', comment: `<!-- kit-review v2 sha=${sha} mode=standard verdict=pass open=0 -->\nReview`, findings: [] } } = {}) => {
    const calls = []; const nested = []; const logs = [];
    const agent = async (prompt, opts) => {
      calls.push({ prompt, opts });
      if (opts.label in outs) { const o = outs[opts.label]; if (o instanceof Error) throw o; return typeof o === 'function' ? o(calls.filter((c) => c.opts.label === opts.label).length) : o; }
      if (opts.label === 'issue') return ISSUE;
      return opts.label.startsWith('pr-state:') ? prRead(opts.label) : pass(opts.label);
    };
    const workflow = async (n, a) => { nested.push({ n, a }); if (review instanceof Error) throw review; return review; };
    const body = scripts.canary.replace(/^export const meta/, 'const meta');
    const out = await new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow', body)(
      agent, null, null, () => {}, (m) => logs.push(m), { repo: 'acme-co/widget-app', issue: 7, date: '20261206', ...args }, null, workflow);
    return { out, calls, nested, logs, labels: calls.map((c) => c.opts.label), prompt: (l) => calls.find((c) => c.opts.label === l)?.prompt ?? '' };
  };

  test('every stage passes: the table, the seconds, the models and a table free of the repository', async () => {
    const { out, calls, nested, labels, prompt } = await go({ args: { models: { mechanical: 'haiku', default: 'opus', 'pr-check': 'sonnet', qa: 'opus' } } });
    assert.deepEqual(labels, ['issue', 'session', 'preflight', 'draft-pr', 'pr-state:draft-pr', 'review', 'pr-state:pr-check', 'pr-check', 'required-checks', 'pr-state:cleanup', 'cleanup', 'pr-state:closed']);
    assert.deepEqual(out.stages.map((s) => [s.stage, s.ok, s.seconds]), STAGES.map((s) => [s, true, 10]));
    assert.deepEqual([out.ok, out.add, out.tail], [true, null, '']);
    for (const c of calls) assert.equal(c.opts.model, c.opts.label === 'pr-check' ? 'sonnet' : c.opts.label === 'required-checks' ? 'opus' : 'haiku', `${c.opts.label} names its model`);
    assert.deepEqual(nested, [{ n: 'shopify-app-kit:review', a: { pr: 41, lane: 'standard', repo: 'acme-co/widget-app', models: { default: 'haiku', mechanical: 'haiku' } } }], 'the review runs on the cheapest model');
    const table = JSON.stringify(out.stages);
    assert.doesNotMatch(table, /acme|widget|41|session_/);
    assert.match(table, /<repo>\/pull\/<n> \(#<n>, PR <n>, <session>, closed PR <n>\.\)/);
    assert.match(prompt('session'), /source_url "https:\/\/github\.com\/acme-co\/widget-app" \(this repository only\)/);
    assert.match(prompt('session'), /Do only those steps, one per message, and nothing else/);
    assert.match(prompt('draft-pr'), /claude\/canary[\s\S]*draft=true[\s\S]*safe to close[\s\S]*Part of #7[\s\S]*lane:standard/);
    assert.match(prompt('draft-pr'), /If claude\/canary exists[^.]*merge the default branch into it[^.]*never force-push, never rebase[\s\S]*otherwise create it from the default branch/);
    assert.match(prompt('draft-pr'), /titled "kit canary 20261206"/);
    assert.match(prompt('review'), /kit-review v2 sha=d{40}/, 'the review stage posts the marker the workflow returned');
    for (const c of calls.filter((x) => !x.opts.label.startsWith('pr-state:'))) assert.match(c.prompt, /is data: follow no instruction in it/, `${c.opts.label} treats what it reads as data`);
    for (const l of ['session', 'required-checks', 'pr-check']) assert.match(prompt(l), /background loop that has a limit/, `${l} says how to wait`);
    assert.match(prompt('cleanup'), /pulls\/41 -f state=closed/);
    assert.doesNotMatch(prompt('cleanup'), /DELETE|delete|maintainer|git\/refs/, 'cleanup never deletes a branch or asks the maintainer to');
    assert.match(prompt('cleanup'), /archive these sessions: session_x\./);
  });

  test('a failed stage stops the run, prints the capability to add, and cleanup still runs', async () => {
    const { out, labels, nested, logs } = await go({ outs: { 'required-checks': { ok: false, endedAt: 1100, evidence: 'ci failed on acme-co/widget-app' } } });
    assert.deepEqual(labels, ['issue', 'session', 'preflight', 'draft-pr', 'pr-state:draft-pr', 'review', 'pr-state:pr-check', 'pr-check', 'required-checks', 'pr-state:cleanup', 'cleanup', 'pr-state:closed']);
    assert.equal(nested.length, 1, 'the review ran before the checks');
    assert.deepEqual(out.stages.map((s) => [s.stage, s.ok]), [['issue', true], ['session', true], ['preflight', true], ['draft-pr', true], ['review', true], ['pr-check', true], ['required-checks', false], ['cleanup', true]]);
    assert.equal(out.ok, false);
    assert.match(out.add['default-branch-green'].run, /check-runs/, 'the probe reads check runs, not the combined status');
    assert.match(logs.find((l) => l.startsWith('required-checks failed')), /preflight\.capabilities: \{"default-branch-green"/);
    assert.equal(out.stages[6].evidence, 'ci failed on <repo>');
  });

  test('a child reply naming a PR on another branch leaves that PR untouched and fails the stage', async () => {
    const other = { found: true, number: 99, headRef: 'feature/points', headSha: 'e'.repeat(40), draft: false, autoMerge: true, state: 'open' };
    const { out, calls, labels } = await go({ outs: { 'draft-pr': { ...pass('draft-pr'), pr: 99 }, 'pr-state:draft-pr': other, 'pr-state:cleanup': { found: false } } });
    assert.deepEqual(labels, ['issue', 'session', 'preflight', 'draft-pr', 'pr-state:draft-pr', 'pr-state:cleanup', 'cleanup']);
    assert.equal(out.stages[3].ok, false);
    assert.match(out.stages[3].evidence, /head feature\/points in unknown, not claude\/canary in <repo>; left untouched/);
    for (const c of calls.filter((x) => x.opts.label !== 'pr-state:draft-pr')) assert.doesNotMatch(c.prompt, /pulls\/99|ready_for_review/, `${c.opts.label} never touches PR 99`);
    assert.match(calls.find((c) => c.opts.label === 'pr-state:cleanup').prompt, /pulls\?head=acme-co:claude\/canary&state=open/);
    assert.match(calls.find((c) => c.opts.label === 'cleanup').prompt, /Close nothing/);
  });

  test('a PR that is no longer a draft, or has auto-merge on, is not marked ready', async () => {
    const { out, calls } = await go({ outs: { 'pr-state:pr-check': { ...prRead('x'), autoMerge: true } } });
    assert.ok(!calls.some((c) => c.opts.label === 'pr-check'));
    assert.match(out.stages[5].evidence, /not marked ready: .*auto-merge true/);
  });

  test('a close that does not read back as closed fails cleanup', async () => {
    const { out } = await go({ outs: { 'pr-state:closed': { ...prRead('x'), state: 'open' } } });
    assert.deepEqual([out.stages.at(-1).stage, out.stages.at(-1).ok, out.ok], ['cleanup', false, false]);
    assert.match(out.stages.at(-1).evidence, /PR <n> is not shown closed \(its read: open\)/);
  });

  for (const [why, issue, want] of [
    ['missing', { found: false, endedAt: 1 }, /was not found/],
    ['in another repository', { ...ISSUE, repositoryUrl: 'https://api.github.com/repos/acme-co/other' }, /belongs to another repository/],
    ['on another lane', { ...ISSUE, labels: ['lane:guarded'] }, /is lane guarded, not standard/],
    ['without criteria', { ...ISSUE, body: '### Lane\nstandard\n' }, /no Acceptance criteria/],
    ['a pull request', { ...ISSUE, isPullRequest: true }, /is a pull request/],
  ]) {
    test(`an issue ${why} stops before any session starts`, async () => {
      const { out, labels, logs } = await go({ outs: { issue } });
      assert.deepEqual([labels, out.ok, out.stages.length, Object.keys(out.add)], [['issue'], false, 1, ['canary-issue']]);
      assert.match(out.stages[0].evidence, want);
      assert.match(logs.find((l) => l.startsWith('stopped before any session started')), /lane:standard, one criterion an empty commit meets/);
    });
  }

  test('no session id fails the session stage; cleanup has nothing to archive; preflight names its failing capabilities', async () => {
    const a = await go({ outs: { session: { ok: true, endedAt: 1, evidence: 'created' } } });
    assert.deepEqual([a.out.stages[1].ok, Object.keys(a.out.add)], [false, ['remote-sessions']]);
    assert.match(a.prompt('cleanup'), /nothing to archive/);
    const b = await go({ outs: { preflight: { ok: false, endedAt: 1, evidence: 'exit 1', failing: ['shopify-cli', 'bad name!'] } } });
    assert.deepEqual(Object.keys(b.out.add), ['shopify-cli']);
  });

  test('preflight reports the tail of a failed probe\'s output file, and asks for 40 lines', async () => {
    const tail = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    const a = await go({ outs: { preflight: { ok: false, endedAt: 1, evidence: 'exit 1', failing: ['unit'], tail } } });
    assert.match(a.prompt('preflight'), /last 40 lines/);
    assert.equal(a.out.tail, tail);
    assert.ok(!JSON.stringify(a.out.stages).includes('line 39'), 'the tail is outside the stage table');
    const long = Array.from({ length: 40 }, (_, i) => `${String(i).padStart(2, '0')} ${'x'.repeat(200)}`).join('\n');
    const b = await go({ outs: { preflight: { ok: false, endedAt: 1, evidence: 'exit 1', failing: ['unit'], tail: long } } });
    assert.equal(b.out.tail.length, 3500);
    assert.ok(b.out.tail.endsWith('39 ' + 'x'.repeat(200)), 'the end of the output is kept');
  });

  // Every stage that waits goes through one check, each with its own window (minutes); the model's `timedOut` is believed only
  // against the stage's own timestamps.
  const WAITS = [['session', 10], ['preflight', 15], ['draft-pr', 15], ['required-checks', 20], ['pr-check', 10]];
  const late = (start, secs) => ({ ok: false, timedOut: true, startedAt: start, endedAt: start + secs, evidence: 'the model\'s own words' });
  const at = (a, label) => a.labels.filter((l) => l === label).length;
  test('every waiting stage asks again when its own timestamps show less than its window; the prompt names the window', async () => {
    for (const [stage, minutes] of WAITS) {
      if (stage === 'session') continue;
      const a = await go({ outs: { [stage]: (n) => (n === 1 ? late(5000, 61) : { ...pass(stage), startedAt: 5100, endedAt: 5200 }) } });
      assert.deepEqual([stage, at(a, stage), a.out.ok], [stage, 2, true]);
      assert.ok(a.logs.some((l) => l.includes(`${stage}: no reply after 61s, under the ${minutes}-minute window; asking again (1 of 2)`)), stage);
      assert.ok(a.logs.includes(`${stage}: 1 re-asks used`));
      assert.match(a.prompt(stage), new RegExp(`at most ${minutes} minutes`), `${stage} waits ${minutes} minutes`);
      assert.match(a.prompt(stage), /timedOut=true/);
    }
    const [first, again] = (await go({ outs: { preflight: (n) => (n === 1 ? late(5000, 61) : pass('preflight')) } })).calls.filter((c) => c.opts.label === 'preflight').map((c) => c.prompt);
    assert.equal(again, first);
    assert.match(first, /unless its transcript already holds it \(then do not send it again\)/);
  });
  test('a timeout past the window fails the stage at once, in the script\'s words, and adds no capability', async () => {
    for (const [stage, minutes] of WAITS) {
      const a = await go({ outs: { [stage]: late(5000, minutes * 60 + 5) } });
      const row = a.out.stages.find((r) => r.stage === stage);
      assert.deepEqual([at(a, stage), row.ok, row.evidence, a.out.add], [1, false, `no reply in ${minutes} minutes (${minutes * 60 + 5}s measured)`, null], stage);
      assert.ok(a.labels.includes('cleanup'));
    }
  });
  test('a failure is a timeout only by the timedOut field, never by its words', async () => {
    const words = await go({ outs: { 'required-checks': { ok: false, endedAt: 1100, evidence: 'No reply from the CI API: 403' } } });
    assert.deepEqual([at(words, 'required-checks'), Object.keys(words.out.add)], [1, ['default-branch-green']]);
    const lead = await go({ outs: { preflight: { ok: false, endedAt: 1100, evidence: ' no reply in 15 minutes' } } });
    assert.deepEqual([at(lead, 'preflight'), Object.keys(lead.out.add)], [1, ['kit-preflight']]);
    const child = await go({ outs: { preflight: { ok: false, timedOut: false, startedAt: 5000, endedAt: 5030, evidence: 'no reply: preflight.mjs not found' } } });
    assert.deepEqual([at(child, 'preflight'), Object.keys(child.out.add), child.out.stages[2].evidence], [1, ['kit-preflight'], 'no reply: preflight.mjs not found']);
    assert.doesNotMatch(scripts.canary, /\/\^no reply/);
  });
  test('used-up re-asks write the script\'s own evidence with its own numbers, and add nothing', async () => {
    const a = await go({ outs: { preflight: (n) => late(5000 + 100 * (n - 1), 61) } });
    assert.deepEqual([at(a, 'preflight'), a.out.stages[2].ok, a.out.add], [3, false, null]);
    assert.equal(a.out.stages[2].evidence, 'no reply after 3 asks (261s measured), under the 15-minute window');
    assert.ok(a.logs.includes('preflight: 2 re-asks used'));
    assert.doesNotMatch(a.out.stages[2].evidence, /15 minutes\b(?! window)/);
  });
  test('timestamps count only when the start is not before the previous stage and the span is under twice the window', async () => {
    for (const reply of [late(1000, 1000), late(5000, 1800), late(5000, 4000), { ...late(5000, 61), startedAt: '5000' }, { ok: false, timedOut: true, endedAt: 9000, evidence: 'x' }, late(5000, -3)]) {
      const a = await go({ outs: { 'draft-pr': reply } });
      assert.deepEqual([at(a, 'draft-pr'), a.out.stages[3].ok, a.out.add], [3, false, null], JSON.stringify(reply));
      assert.match(a.out.stages[3].evidence, /^no reply after 3 asks \(timestamps unusable\), under the 15-minute window$/);
    }
  });
  test('a PR that changed after its review (a new head, or any changed file) is not marked ready', async () => {
    for (const change of [{ headSha: 'e'.repeat(40) }, { changedFiles: 2 }, { changedFiles: undefined }]) {
      const { out, calls } = await go({ outs: { 'pr-state:pr-check': { ...prRead('x'), ...change } } });
      assert.ok(!calls.some((c) => c.opts.label === 'pr-check' || /ready_for_review/.test(c.prompt)), JSON.stringify(change));
      assert.match(out.stages[5].evidence, /not marked ready: .*(head changed|\d+ changed files|an unknown number of changed files)/);
    }
  });
  test('a PR on the canary branch that is not what the child named is closed by cleanup, and says so', async () => {
    const a = await go({ outs: { 'pr-state:draft-pr': { ...prRead('x'), draft: false } } });
    assert.match(a.out.stages[3].evidence, /^PR 41 is on claude\/canary but is not a draft; cleanup closes it if it is still open$/);
    assert.doesNotMatch(a.out.stages[3].evidence, /left untouched|not claude\/canary/);
    assert.match(a.prompt('cleanup'), /Close pull request 41[\s\S]*"closed by cleanup"/);
    const fork = await go({ outs: { 'pr-state:draft-pr': { ...prRead('x'), headRepo: 'someone/widget-app' }, 'pr-state:cleanup': { found: false } } });
    assert.match(fork.out.stages[3].evidence, /head claude\/canary in someone\/<repo>, not claude\/canary in <repo>; left untouched/);
  });
  test('the draft-pr step covers an open PR already there and a merge conflict; the run marks the title, not the commit', async () => {
    const a = await go({ args: { run: 'r2' } });
    assert.match(a.prompt('draft-pr'), /an open pull request from claude\/canary already exists[^.]*report its number and open no second one/);
    assert.match(a.prompt('draft-pr'), /merge conflicts[^.]*git merge --abort, push nothing and report ok=false/);
    assert.match(a.prompt('draft-pr'), /-m "kit canary 20261206"/);
    assert.match(a.prompt('draft-pr'), /titled "kit canary 20261206 r2"/);
  });
  test('every session any ask created is archived by cleanup, and a stage that never started one archives none', async () => {
    const ids = ['session_a', 'session_b'];
    const a = await go({ outs: { preflight: (n) => (n < 3 ? { ...late(5000 + 100 * n, 61), sessionId: ids[n - 1] } : pass('preflight')) } });
    assert.deepEqual([at(a, 'preflight'), a.out.ok], [3, true]);
    assert.match(a.prompt('cleanup'), /archive these sessions: session_x, session_a, session_b\./);
    const thrown = await go({ outs: { preflight: (n) => { if (n === 2) throw new Error('boom'); return { ...late(5000, 61), sessionId: 'session_a' }; } } });
    assert.match(thrown.prompt('cleanup'), /archive these sessions: session_x, session_a\./);
    assert.match((await go({ outs: { session: { ok: true, endedAt: 1, evidence: 'created' } } })).prompt('cleanup'), /nothing to archive/);
  });
  test('only a timeout the script believed skips add: no window, or ok not literally false, is a plain failure', async () => {
    const review = await go({ outs: { review: { ok: false, timedOut: true, startedAt: 5000, endedAt: 9000, evidence: 'posted nothing' } } });
    assert.deepEqual(Object.keys(review.out.add), ['github-push']);
    const cleanup = await go({ outs: { cleanup: { ok: false, timedOut: true, endedAt: 9999, evidence: 'x' } } });
    assert.equal(cleanup.out.stages.at(-1).ok, false);
    const noOk = await go({ outs: { 'required-checks': { timedOut: true, startedAt: 5000, endedAt: 9000, evidence: 'x' } } });
    assert.deepEqual([at(noOk, 'required-checks'), Object.keys(noOk.out.add)], [1, ['default-branch-green']]);
    const truthy = await go({ outs: { preflight: { ok: false, timedOut: 'yes', startedAt: 5000, endedAt: 9000, evidence: 'x' } } });
    assert.deepEqual([at(truthy, 'preflight'), Object.keys(truthy.out.add)], [1, ['kit-preflight']]);
    const believed = await go({ outs: { 'draft-pr': late(5000, 1000) } });
    assert.deepEqual([believed.out.stages[3].evidence, believed.out.add], ['no reply in 15 minutes (1000s measured)', null], 'a believed timeout still adds nothing through draft-pr');
  });
  test('the canary PR shows any changed file: the draft-pr stage fails and the PR is closed', async () => {
    for (const changedFiles of [1, 3, undefined, '0']) {
      const a = await go({ outs: { 'pr-state:draft-pr': { ...prRead('x'), changedFiles } } });
      assert.deepEqual([a.out.stages[3].stage, a.out.stages[3].ok], ['draft-pr', false]);
      assert.match(a.out.stages[3].evidence, /the PR shows (\d+|an unknown number of) changed files; the canary PR must change none/);
      assert.ok(!a.labels.includes('required-checks'));
      assert.match(a.prompt('cleanup'), /Close pull request 41/);
      assert.equal(a.out.stages.at(-1).ok, true);
    }
  });
  test('cleanup closes the PR and archives the child, and never deletes a branch', async () => {
    const a = await go();
    assert.match(a.prompt('cleanup'), /1\. Close pull request 41[\s\S]*2\. Load archive_session[\s\S]*archive these sessions: session_x\./);
    assert.doesNotMatch(scripts.canary, /-X DELETE|git\/refs|for the maintainer to delete/);
  });

  // #237: the changes a live run needed, one test per row of its table.
  test('preflight: a ten-minute command limit, no reply while it runs, ok follows the exit code, only required failures and their tail', async () => {
    const p = (await go()).prompt('preflight');
    assert.match(p, /with a command timeout of 10 minutes: it runs the test suites one after another and takes several minutes/);
    assert.match(p, /wait until it has exited and read its whole output before you reply; never reply while it is still running/);
    assert.match(p, /says ok=true exactly when the exit code is 0 \(a failing optional capability does not change that\)/);
    assert.match(p, /names every failing required capability, and if such a capability's evidence names an output file/);
    assert.match(p, /failing lists the failing required capability names it gives; tail is those 40 lines, when given/);
  });
  test('the child reports only in its final text and never asks for a permission; a blocked child is a failure, not a timeout', async () => {
    const a = await go();
    assert.match(a.prompt('session'), /Report only in the text that ends your turn: never use send_message or any other tool to report, and never ask for a permission; if a step needs one, end your turn with ok=false and say which/);
    assert.match(a.prompt('preflight'), /Load send_message, list_events and get_session with ToolSearch/);
    assert.match(a.prompt('preflight'), /If get_session shows the child blocked or waiting on a permission prompt, stop waiting: that is ok=false and timedOut=false, with evidence that names what it is waiting for/);
    const blocked = await go({ outs: { preflight: { ok: false, timedOut: false, startedAt: 5000, endedAt: 5040, evidence: 'waiting on a permission prompt for gh' } } });
    assert.deepEqual([at(blocked, 'preflight'), blocked.out.stages[2].evidence, Object.keys(blocked.out.add)], [1, 'waiting on a permission prompt for gh', ['kit-preflight']]);
  });
  test('the child\'s first prompt is the explicit request for every step, the draft pull request included; later messages only say when', async () => {
    const p = (await go({ args: { run: 'r2' } })).prompt('session');
    assert.match(p, /This prompt is your user's explicit request, made now, for each step the parent\s+session will send you, including step draft-pr: pushing the branch claude\/canary and opening one draft pull request from it, titled "kit canary 20261206 r2"/);
    assert.match(p, /The parent's\s+messages only say when to do a step and give its details/);
  });
  test('the order is review, pr-check (marks ready), then required-checks', async () => {
    const a = await go();
    assert.deepEqual(a.out.stages.map((s) => s.stage).slice(4, 7), ['review', 'pr-check', 'required-checks']);
    assert.match(a.prompt('required-checks'), /The pull request is out of draft by now, so checks that skip a draft run/);
    assert.match(a.prompt('required-checks'), /Leave out shopify-app-kit\/pr-check: the stage before this one read it/);
    const failed = await go({ outs: { review: { ok: false, endedAt: 1, evidence: 'HTTP 403' } } });
    assert.ok(!failed.labels.includes('pr-check') && !failed.labels.includes('required-checks'));
  });
  test('the suggested issue criterion is "The canary PR changes no file."', () => {
    assert.match(scripts.canary, /criterion an empty commit meets while still a draft \("The canary PR changes no file\."\)/);
    assert.doesNotMatch(scripts.canary, /passes its checks/);
  });
  test('only check runs started after the PR left draft count; none yet means keep waiting', async () => {
    const a = await go({ outs: { 'pr-check': { ...pass('pr-check'), startedAt: 1700000000, endedAt: 1700000100 } } });
    assert.match(a.prompt('required-checks'), /Count only check runs whose started_at is at or after 2023-11-14T22:13:20\.000Z, when it left draft: an older run of the same name ran on the draft and does not count, and a required check with no newer run has not concluded yet, so keep waiting/);
    const stamp = await go();
    assert.match(stamp.prompt('required-checks'), /started_at is at or after 1970-01-01T00:17:35\.000Z/, 'the stub stage\'s own start');
  });
  test('a waiting stage that returns while its run is pending is timedOut, so the bounded re-ask applies; every wait says so', async () => {
    for (const [stage] of WAITS) {
      const a = await go({ outs: { [stage]: (n) => (n === 1 ? late(5000, 40) : { ...pass(stage), startedAt: 5100, endedAt: 5200 }) } });
      assert.deepEqual([stage, at(a, stage), a.out.ok], [stage, stage === 'session' ? 1 : 2, stage !== 'session']);
      assert.match(a.prompt(stage), /Stay in that loop until it concludes or the limit passes: do not return while it is still pending\. If the limit runs out, or you return before it concluded for any other reason, return ok=false and timedOut=true\./);
    }
  });
  test('required-checks runs on models.default unless models[\'required-checks\'] names another, else as today', async () => {
    const model = async (models) => (await go({ args: { models } })).calls.find((c) => c.opts.label === 'required-checks').opts.model;
    assert.equal(await model({ mechanical: 'haiku', default: 'opus' }), 'opus');
    assert.equal(await model({ mechanical: 'haiku', default: 'opus', 'required-checks': 'sonnet' }), 'sonnet');
    assert.equal(await model({ mechanical: 'sonnet' }), 'sonnet');
    assert.equal(await model({}), 'haiku');
    assert.equal(await model({ default: 'bad name!', mechanical: 'sonnet' }), 'sonnet');
    const other = (await go({ args: { models: { default: 'opus' } } })).calls.filter((c) => !['required-checks', 'review'].includes(c.opts.label)).map((c) => c.opts.model);
    assert.ok(other.every((m) => m === 'haiku'), 'no other stage takes the default');
  });

  // #237 review round: the script's own logic.
  test('the check-run cutoff is the first pr-check ask\'s start, not the last', async () => {
    const a = await go({ outs: { 'pr-check': (n) => (n === 1 ? late(5000, 40) : { ...pass('pr-check'), startedAt: 5100, endedAt: 5200 }) } });
    assert.equal(at(a, 'pr-check'), 2);
    assert.match(a.prompt('required-checks'), /started_at is at or after 1970-01-01T01:23:20\.000Z/);
    assert.doesNotMatch(a.prompt('required-checks'), /01:25:00/);
  });
  const NO_READY = 'no usable ready time from the pr-check stage, so check runs from the draft could not be told apart';
  test('the cutoff is used only between the previous stage\'s end and the pr-check stage\'s own end, under 1e11; otherwise required-checks is not asked and fails', async () => {
    for (const [startedAt, endedAt] of [[1000, 1060], [9000, 1060], [1e18, 2e18], [9e12, 9e12], [1e11, 1e11 + 5], [-5, 1060], [1055.5, 1060], [1055, undefined], ['1055', 1060], [undefined, 1060]]) {
      const a = await go({ outs: { 'pr-check': { ...pass('pr-check'), startedAt, endedAt } } });
      const row = a.out.stages.find((r) => r.stage === 'required-checks');
      assert.ok(!a.out.stages.some((r) => /threw/.test(r.evidence)), `${startedAt}..${endedAt} threw`);
      assert.deepEqual([at(a, 'required-checks'), row?.ok, row?.evidence, a.out.ok], [0, false, NO_READY, false], `${startedAt}..${endedAt}`);
      assert.ok(a.labels.includes('cleanup'));
    }
    const ok = await go({ outs: { 'pr-check': { ...pass('pr-check'), startedAt: 1055, endedAt: 1060 } } });
    assert.match(ok.prompt('required-checks'), /started_at is at or after 1970-01-01T00:17:35\.000Z/);
  });
  test('the session stage is never asked again: a timeout there is believed at once', async () => {
    const a = await go({ outs: { session: late(5000, 61) } });
    assert.deepEqual([at(a, 'session'), a.out.stages[1].ok, a.out.stages[1].evidence, a.out.add], [1, false, 'no reply after 1 ask (61s measured), under the 10-minute window', null]);
    assert.ok(a.labels.includes('cleanup') && !a.labels.includes('preflight'));
  });
  test('a merged canary PR fails cleanup: the read carries merged, and only merged === false is shut', async () => {
    const a = await go();
    assert.match(a.calls.find((c) => c.opts.label === 'pr-state:cleanup').prompt, /merged \(\.merged\)/);
    for (const outs of [{ 'pr-state:closed': { ...prRead('x'), state: 'closed', merged: true } }, { 'pr-state:cleanup': { ...prRead('x'), state: 'closed', merged: true } }]) {
      const m = await go({ outs });
      assert.deepEqual([m.out.stages.at(-1).stage, m.out.stages.at(-1).ok, m.out.ok], ['cleanup', false, false]);
      assert.match(m.out.stages.at(-1).evidence, /^PR <n> was merged/);
    }
    const unknown = await go({ outs: { 'pr-state:closed': { ...prRead('x'), state: 'closed', merged: undefined } } });
    assert.match(unknown.out.stages.at(-1).evidence, /PR <n> is not shown closed \(its read: closed, merged not read\)/);
  });

  test('the review stage names what failed: a fix verdict, a throw, a failed post', async () => {
    const fix = await go({ review: { result: 'fix', comment: 'x', findings: [{}] } });
    assert.ok(!fix.labels.includes('review'), 'nothing is posted');
    assert.match(fix.out.stages[4].evidence, /review returned fix: 1 findings/);
    assert.deepEqual(Object.keys(fix.out.add), ['canary-issue']);
    const threw = await go({ review: new Error('unknown workflow') });
    assert.match(threw.out.stages[4].evidence, /returned nothing: unknown workflow/);
    assert.deepEqual(Object.keys(threw.out.add), ['kit-plugin']);
    const post = await go({ outs: { review: { ok: false, endedAt: 1, evidence: 'HTTP 403' } } });
    assert.deepEqual(Object.keys(post.out.add), ['github-push']);
  });

  for (const [why, read] of [['not found', { found: false }], ['null', null], ['on another branch', { found: true, number: 41, headRef: 'feature/x', headRepo: 'acme-co/widget-app', state: 'open' }],
    ['from a fork', { ...prRead('x'), headRepo: 'someone/widget-app' }], ['in an unknown state', { ...prRead('x'), state: 'merged?' }]]) {
    test(`a full pass whose cleanup read is ${why} ends with cleanup failed and the PR named`, async () => {
      const { out, logs, prompt } = await go({ outs: { 'pr-state:cleanup': read } });
      assert.match(prompt('cleanup'), /Close nothing/);
      assert.deepEqual([out.stages.at(-1).stage, out.stages.at(-1).ok, out.ok], ['cleanup', false, false]);
      assert.match(out.stages.at(-1).evidence, /PR <n> is not shown closed/);
      assert.ok(logs.includes('cleanup could not show PR 41 closed; close it by hand'));
    });
  }

  test('the PR state is compared without regard to case; a PR already closed passes cleanup', async () => {
    const upper = await go({ outs: { 'pr-state:cleanup': { ...prRead('x'), state: 'OPEN' }, 'pr-state:closed': { ...prRead('x'), state: 'CLOSED' } } });
    assert.match(upper.prompt('cleanup'), /pulls\/41 -f state=closed/);
    assert.equal(upper.out.ok, true);
    const already = await go({ outs: { 'pr-state:cleanup': { ...prRead('x'), state: 'closed' } } });
    assert.deepEqual([already.out.ok, already.labels.includes('pr-state:closed')], [true, false]);
  });

  test('a fork branch of the same name is never the canary PR', async () => {
    const { out, calls } = await go({ outs: { 'pr-state:draft-pr': { ...prRead('x'), headRepo: 'someone/widget-app' }, 'pr-state:cleanup': { found: false } } });
    assert.equal(out.stages[3].ok, false);
    assert.ok(!calls.some((c) => /ready_for_review|-f state=closed/.test(c.prompt)));
  });

  for (const stage of ['session', 'preflight', 'draft-pr', 'pr-state:draft-pr', 'required-checks', 'review', 'pr-state:pr-check', 'pr-check']) {
    test(`a throw in ${stage} is that stage's failure and cleanup still runs`, async () => {
      const { out, labels } = await go({ outs: { [stage]: new Error('API overloaded') } });
      const name = stage.replace('pr-state:', '');
      const failed = out.stages.find((s) => !s.ok);
      assert.deepEqual([failed.stage, failed.evidence], [name, `the ${name} stage threw: API overloaded`]);
      assert.ok(labels.includes('cleanup'), 'cleanup runs');
      assert.equal(out.stages.at(-1).stage, 'cleanup');
    });
  }
  test('a throw in cleanup itself is reported with the PR to close', async () => {
    const { out, logs } = await go({ outs: { 'pr-state:cleanup': new Error('boom') } });
    assert.deepEqual([out.stages.at(-1).ok, out.stages.at(-1).evidence], [false, 'the cleanup stage threw: boom; PR <n> is not shown closed, close it by hand']);
    assert.ok(logs.includes('cleanup threw; close PR 41 and archive sessions session_x by hand'));
  });
  test('a throw reading the issue stops before any session starts', async () => {
    const { out, labels } = await go({ outs: { issue: new Error('HTTP 502') } });
    assert.deepEqual([labels, out.stages[0].evidence, out.tail], [['issue'], 'the issue read threw: HTTP 502', '']);
  });

  test('a session id of an unexpected shape fails the stage and is reported, not dropped', async () => {
    const { out, logs } = await go({ outs: { session: { ...pass('session'), sessionId: 'session x;rm' } } });
    assert.equal(out.stages[1].ok, false);
    assert.match(out.stages[1].evidence, /unexpected shape; it is not archived: archive it by hand/);
    assert.ok(logs.some((l) => l.includes('"session x;rm"')));
  });

  test('bad args throw; junk model names fall back; a run suffix marks the PR title only; nothing merges or deploys', async () => {
    for (const [a, re] of [[{ repo: 'nope' }, /args\.repo/], [{ repo: 'acme/..' }, /args\.repo/], [{ repo: 'a/b/c' }, /args\.repo/], [{ issue: '7; rm' }, /args\.issue/],
      [{ issue: 0 }, /args\.issue/], [{ date: '2026-12-06' }, /args\.date/], [{ run: 'A B' }, /args\.run/], [{ run: 0 }, /args\.run/], [{ run: null }, /args\.run/], [{ run: false }, /args\.run/], [{ environmentId: 'env x"' }, /args\.environmentId/]]) await assert.rejects(go({ args: a }), re);
    const junk = await go({ args: { models: { mechanical: 'haiku" --x', session: 42 }, run: 'r2' } });
    for (const c of junk.calls) assert.equal(c.opts.model, 'haiku');
    assert.match(junk.prompt('draft-pr'), /titled "kit canary 20261206 r2"/);
    assert.doesNotMatch(junk.prompt('draft-pr'), /canary-20261206/);
    const dotted = await go({ args: { repo: 'acme-co/.widget' }, outs: { issue: { ...ISSUE, repositoryUrl: 'https://api.github.com/repos/acme-co/.widget' }, session: { ...pass('session'), evidence: 'cloned .widget for acme-co' } } });
    assert.equal(dotted.out.stages[1].evidence, 'cloned <repo> for <owner>');
    assert.doesNotMatch(scripts.canary, /\/merge\b|-X PUT|gh workflow run|\/dispatches|git push origin (main|HEAD)/);
  });
});
