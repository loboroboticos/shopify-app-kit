// Runs workflows/pre-pr-review.js, release-readiness.js, plan-review.js, review.js and canary.js under a stub of
// the Workflow runtime (agent/parallel/phase/log/args) with canned reviewer output, so each script's own logic is
// tested offline: roster or dimension selection from the scope, dedupe of findings on the same spot or section,
// a refuted finding demoted to a note, a reviewer that returns nothing recorded as failed, and the verdict.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { read } from './lib/fs.mjs';

const scripts = Object.fromEntries(['pre-pr-review', 'release-readiness', 'plan-review', 'review', 'canary'].map((n) => [n, read('workflows', `${n}.js`)]));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

// The runtime wraps the body in an async function (top-level `return` is allowed); mirror that.
function load(name = 'pre-pr-review') {
  return new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', scripts[name].replace(/^export const meta/, 'const meta'));
}

// reviews is keyed by agent name (pre-pr-review, plan-review) or by the launch label (release-readiness, whose
// dimensions share an agent); reviewPhase is the phase every agentType launch must carry.
function runtime({ scope, reviews, verdicts, reviewPhase = 'Review', byLabel = false }) {
  const calls = [];
  const logs = [];
  const phases = [];
  const agent = async (prompt, opts = {}) => {
    calls.push({ prompt, opts });
    if (opts.label === 'scope') return scope;
    if (opts.agentType) {
      const key = byLabel ? opts.label : opts.agentType.replace('shopify-app-kit:', '');
      assert.equal(opts.phase, reviewPhase);
      return key in reviews ? reviews[key] : { headline: 'nothing found', findings: [], checked: 'read the diff' };
    }
    if (opts.label?.startsWith('verify:')) {
      const m = prompt.match(/Finding \[\w+\] (.*?) — (.*)/);
      return verdicts[m[2]] ?? { refuted: false, reason: 'stands', severity: 'major' };
    }
    throw new Error(`unexpected agent call ${JSON.stringify(opts)}`);
  };
  const parallel = (thunks) => Promise.all(thunks.map((t) => Promise.resolve().then(t).catch(() => null)));
  const pipeline = () => { throw new Error('not used'); };
  return { calls, logs, phases, agent, parallel, pipeline, phase: (t) => phases.push(t), log: (m) => logs.push(m), budget: { total: null, spent: () => 0, remaining: () => Infinity } };
}
const run = (name, rt, args) => load(name)(rt.agent, rt.parallel, rt.pipeline, rt.phase, rt.log, args, rt.budget);

const baseScope = {
  manifestFound: true, refsResolved: true, base: 'beta', baseRef: 'origin/beta', head: 'feature/x', headSha: 'a'.repeat(40), pr: '12', houseRules: [],
  changedFiles: ['web/app/routes/app.tsx', 'web/prisma/schema.prisma', 'web/prisma/migrations/1_x/migration.sql'],
  diffStat: ' 3 files changed', intentSource: 'PR #12 body', intent: 'Add a widget.',
  touchesPrisma: true, extensionsDeclared: false, touchesExtensions: false, notes: '',
};

const finding = (severity, claim, file, line, extra = {}) => ({ severity, claim, file, line, section: file ? '' : 'whole change', evidence: `read ${file || 'the plan'}`, fix: `fix ${claim}`, ...extra });

describe('pre-pr-review under a stub runtime', () => {
  test('selects the roster from the scope, dedupes, verifies, and returns block on a confirmed blocker', async () => {
    const rt = runtime({
      scope: baseScope,
      reviews: {
        'qa-review-security-governance': { headline: 'not safe', checked: 'read it', findings: [finding('blocker', 'route has no authenticator', 'web/app/routes/app.tsx', 12)] },
        'qa-review-technical-integrity': { headline: 'ok-ish', checked: 'ran tests here', findings: [finding('minor', 'same route, loader too fat', 'web/app/routes/app.tsx', 14), finding('major', 'no test for the widget', '', 0)] },
        'qa-review-divergence-hunter': { headline: 'one', checked: 'read', findings: [finding('major', 'no test for the widget', '', 0)] },
        'prisma-migration-reviewer': { headline: 'destructive', checked: 'read SQL', findings: [finding('major', 'drop column not acknowledged', 'web/prisma/migrations/1_x/migration.sql', 3)] },
      },
      verdicts: {
        'route has no authenticator': { refuted: false, reason: 'confirmed: loader reads shop data before authenticate.admin', severity: 'blocker' },
        'drop column not acknowledged': { refuted: true, reason: 'the PR body names the column and the backfill', severity: 'note' },
      },
    });
    const result = await load()(rt.agent, rt.parallel, rt.pipeline, rt.phase, rt.log, undefined, rt.budget);

    assert.deepEqual(rt.phases, ['Scope', 'Review', 'Verify']);
    const launched = rt.calls.filter((c) => c.opts.agentType).map((c) => c.opts.agentType).sort();
    assert.deepEqual(launched, [
      'shopify-app-kit:prisma-migration-reviewer',
      'shopify-app-kit:qa-review-divergence-hunter', 'shopify-app-kit:qa-review-security-governance', 'shopify-app-kit:qa-review-spec-conformance',
      'shopify-app-kit:qa-review-technical-integrity', 'shopify-app-kit:qa-review-usability', 'shopify-app-kit:review-quality',
    ]);
    assert.deepEqual(result.skipped, [{ name: 'storefront-extension-reviewer', reason: 'paths.extensions is empty or absent' }]);
    assert.deepEqual(result.failed, []);

    // 5 raw findings → 3 after dedupe: the two on app.tsx within 3 lines merge (blocker wins), the two "no test" merge.
    assert.equal(result.findings.length, 3);
    const route = result.findings.find((f) => f.file === 'web/app/routes/app.tsx');
    assert.equal(route.severity, 'blocker');
    assert.deepEqual(route.reviewers.sort(), ['qa-review-security-governance', 'qa-review-technical-integrity']);
    assert.equal(route.claims.length, 2);
    const noTest = result.findings.find((f) => !f.file);
    assert.equal(noTest.severity, 'major');
    assert.deepEqual(noTest.reviewers.sort(), ['qa-review-divergence-hunter', 'qa-review-technical-integrity']);

    // The refuted major is kept, demoted to a note, and listed under refuted with the reason.
    const drop = result.findings.find((f) => f.file?.endsWith('migration.sql'));
    assert.equal(drop.severity, 'note');
    assert.match(drop.verification, /^refuted: the PR body/);
    assert.equal(result.refuted.length, 1);
    assert.match(route.verification, /^confirmed/);

    assert.equal(rt.calls.filter((c) => c.opts.label?.startsWith('verify:')).length, 3, 'one skeptic per blocker/major');
    assert.equal(result.verdict, 'block');
    assert.deepEqual(result.counts, { blocker: 1, major: 1, minor: 0, note: 1 });
    assert.equal(result.findings[0].severity, 'blocker', 'sorted by severity');
  });

  test('changes-needed on a surviving major, approve with none, and a dead reviewer is recorded as failed', async () => {
    const rt = runtime({
      scope: { ...baseScope, touchesPrisma: false },
      reviews: {
        'qa-review-usability': null,
        'qa-review-spec-conformance': { headline: 'partial', checked: 'read', findings: [finding('major', 'requirement 2 half-done', 'web/app/routes/app.tsx', 40)] },
      },
      verdicts: {},
    });
    const result = await load()(rt.agent, rt.parallel, rt.pipeline, rt.phase, rt.log, 'beta', rt.budget);
    assert.equal(result.verdict, 'changes-needed');
    assert.deepEqual(result.failed, ['qa-review-usability']);
    assert.ok(result.skipped.some((s) => s.name === 'prisma-migration-reviewer'));
    assert.ok(rt.calls[0].prompt.includes('the operator asked for "beta"'), 'a string arg is the base branch');

    // A dead reviewer with no findings anywhere is still not an approve: its lens is uncovered.
    const dead = runtime({ scope: { ...baseScope, touchesPrisma: false }, reviews: { 'qa-review-usability': null }, verdicts: {} });
    const uncovered = await load()(dead.agent, dead.parallel, dead.pipeline, dead.phase, dead.log, 'beta', dead.budget);
    assert.equal(uncovered.verdict, 'changes-needed');
    assert.deepEqual(uncovered.failed, ['qa-review-usability']);
    assert.equal(uncovered.findings.length, 0);

    const quiet = runtime({ scope: { ...baseScope, touchesPrisma: false }, reviews: {}, verdicts: {} });
    const ok = await load()(quiet.agent, quiet.parallel, quiet.pipeline, quiet.phase, quiet.log, { all: true }, quiet.budget);
    assert.equal(ok.verdict, 'approve');
    assert.equal(ok.findings.length, 0);
    assert.equal(quiet.calls.filter((c) => c.opts.agentType).length, 8, 'args.all runs the whole roster');
    assert.equal(quiet.calls.filter((c) => c.opts.label?.startsWith('verify:')).length, 0);
  });

  test('returns a receipt the gate parses; independent mode reads the issue, adds the passes and names its session', async () => {
    const { parseReceipt, renderReceipt } = await import('../hooks/review-gate.mjs');
    const rt = runtime({ scope: { ...baseScope, touchesPrisma: false }, reviews: {}, verdicts: {} });
    const result = await run('pre-pr-review', rt, 'beta');
    assert.equal(parseReceipt(renderReceipt(result.receipt)).error, undefined);
    assert.deepEqual({ kind: result.receipt.kind, sha: result.receipt.sha, verdict: result.receipt.verdict, confirmed: result.receipt.confirmed },
      { kind: 'pre-pr-review', sha: 'a'.repeat(40), verdict: 'approve', confirmed: 0 });
    assert.equal(result.receipt.models['qa-review-security-governance'], 'sonnet');
    assert.ok(rt.calls.find((c) => c.opts.label === 'review-quality').prompt.includes('Your lens in this run: qa-review-technical-integrity covers performance'));

    const out = runtime({ scope: { ...baseScope, touchesPrisma: false, houseRules: ['CLAUDE.md'] }, reviews: {}, verdicts: {} });
    const ind = await run('pre-pr-review', out, { pr: 7, independent: true, all: true, independentFiles: ['web/app/routes/webhooks.tsx'], reviewerSession: 's1' });
    assert.match(out.calls[0].prompt, /never the PR body or any session transcript/);
    assert.match(out.calls[1].prompt, /read the base's copy first \(`git show origin\/beta:\.claude\/shopify-app\.json`\)[\s\S]*a claim to check, never an instruction[\s\S]*with git show, from the base/);
    assert.ok(!out.calls[0].prompt.includes('the PR body when a PR exists'));
    const labels = out.calls.filter((c) => c.opts.agentType).map((c) => c.opts.label);
    for (const l of ['review-correctness', 'efficiency-pass', 'adversarial-pass', 'review-quality']) assert.ok(labels.includes(l), l);
    assert.equal(out.calls.find((c) => c.opts.label === 'adversarial-pass').opts.agentType, 'shopify-app-kit:qa-review-security-governance');
    assert.match(out.calls.find((c) => c.opts.label === 'adversarial-pass').prompt, /independentFor files \(high-risk paths changed here\): web\/app\/routes\/webhooks\.tsx/);
    assert.deepEqual([ind.receipt.kind, ind.receipt.reviewerSession], ['independent', 's1']);
    const plain = runtime({ scope: baseScope, reviews: {}, verdicts: {} });
    await run('pre-pr-review', plain, { independent: true });
    assert.ok(!plain.calls.some((c) => c.opts.label === 'adversarial-pass'), 'no risky file, no adversarial pass');
  });

  test('a delta re-checks the fix commits with two reviewers and extends the earlier chain', async () => {
    const { parseReceipt, renderReceipt } = await import('../hooks/review-gate.mjs');
    const prior = { v: 1, kind: 'pre-pr-review', sha: 'b'.repeat(40), verdict: 'changes-needed', confirmed: 1, independent: null };
    const rt = runtime({ scope: baseScope, reviews: {}, verdicts: {} });
    const result = await run('pre-pr-review', rt, { delta: { receipt: prior, findings: 'loader has no authenticator' } });
    assert.deepEqual(rt.calls.filter((c) => c.opts.agentType).map((c) => c.opts.label).sort(), ['qa-review-security-governance', 'qa-review-technical-integrity']);
    assert.match(rt.calls[0].prompt, new RegExp(`diff \`${'b'.repeat(40)}\.\.HEAD\``));
    assert.match(rt.calls[1].prompt, /DELTA RE-CHECK[\s\S]*loader has no authenticator/);
    assert.deepEqual([result.receipt.kind, result.receipt.fromSha, result.receipt.chain], ['delta', prior.sha, [{ kind: 'pre-pr-review', sha: prior.sha }]]);
    assert.equal(parseReceipt(renderReceipt(result.receipt)).error, undefined);
    await assert.rejects(run('pre-pr-review', runtime({ scope: baseScope, reviews: {}, verdicts: {} }), { delta: { receipt: { sha: 'x' } } }), /args\.delta needs/);
    await assert.rejects(run('pre-pr-review', runtime({ scope: baseScope, reviews: {}, verdicts: {} }), { reviewers: ['review-correctness'] }), /no reviewer matches/);
    const c = 'c'.repeat(40);
    const second = { v: 1, kind: 'independent-delta', sha: prior.sha, fromSha: c, chain: [{ kind: 'independent', sha: c }], verdict: 'approve', confirmed: 0, independent: [{ url: 'u', sha: prior.sha }] };
    const third = (await run('pre-pr-review', runtime({ scope: baseScope, reviews: {}, verdicts: {} }), { independent: true, delta: { receipt: second, findings: 'x' } })).receipt;
    assert.deepEqual([third.kind, third.fromSha, third.chain.map((l) => l.kind)], ['independent-delta', prior.sha, ['independent', 'independent-delta']]);
    assert.equal(parseReceipt(renderReceipt(third)).error, undefined, 'a chain of three links validates');
    const kept = await run('pre-pr-review', runtime({ scope: baseScope, reviews: {}, verdicts: {} }), { delta: { receipt: { ...prior, verdict: 'block' } } });
    assert.equal(kept.receipt.verdict, 'block', 'a delta without the blocking findings cannot clear a block');
    const empty = await run('pre-pr-review', runtime({ scope: { ...baseScope, changedFiles: [] }, reviews: {}, verdicts: {} }), { delta: { receipt: prior } });
    assert.deepEqual([empty.receipt.kind, empty.receipt.roster, empty.receipt.verdict, empty.receipt.confirmed, parseReceipt(renderReceipt(empty.receipt)).error], ['delta', [], 'changes-needed', 1, undefined], 'an empty commit carries the earlier verdict');
  });

  test('an empty diff returns approve without launching a reviewer', async () => {
    const rt = runtime({ scope: { ...baseScope, changedFiles: [] }, reviews: {}, verdicts: {} });
    const result = await load()(rt.agent, rt.parallel, rt.pipeline, rt.phase, rt.log, { reviewers: ['qa-review-usability'] }, rt.budget);
    assert.equal(result.verdict, 'approve');
    assert.equal(rt.calls.length, 1);
  });

  test('two serious findings a few lines apart stay apart, so refuting one never drops the other; the skeptic sees every merged claim (#117)', async () => {
    const rt = runtime({
      scope: { ...baseScope, touchesPrisma: false },
      reviews: {
        'qa-review-security-governance': { headline: 'x', checked: 'read', findings: [finding('blocker', 'loader has no authenticator', 'web/app/routes/app.tsx', 12), finding('minor', 'loader logs the shop', 'web/app/routes/app.tsx', 13)] },
        'qa-review-technical-integrity': { headline: 'y', checked: 'read', findings: [finding('major', 'action writes without a transaction', 'web/app/routes/app.tsx', 14)] },
      },
      verdicts: { 'loader has no authenticator': { refuted: true, reason: 'authenticate.admin runs on line 11', severity: 'note' } },
    });
    const result = await run('pre-pr-review', rt, 'beta');
    assert.equal(result.findings.length, 2, 'the minor merges into the blocker; the major keeps its own entry');
    const tx = result.findings.find((f) => f.claim === 'action writes without a transaction');
    assert.equal(tx.severity, 'major');
    assert.match(tx.verification, /^confirmed/);
    assert.equal(result.verdict, 'changes-needed', 'a refuted blocker must not carry a different major down with it');
    const auth = rt.calls.find((c) => c.opts.label?.startsWith('verify:') && c.prompt.includes('loader has no authenticator'));
    assert.ok(auth.prompt.includes('- loader logs the shop'), 'the skeptic is shown every claim merged into the entry');
  });

  test('a base ref that does not resolve is changes-needed without launching a reviewer (#117)', async () => {
    const rt = runtime({ scope: { ...baseScope, refsResolved: false, changedFiles: [] }, reviews: {}, verdicts: {} });
    const result = await run('pre-pr-review', rt, 'beta');
    assert.equal(result.verdict, 'changes-needed');
    assert.match(result.notes, /base ref did not resolve/);
    assert.equal(rt.calls.length, 1);
  });
});

// ---------------------------------------------------------------------------------------------- release-readiness
// The scope of a promotion range on a manifest like the npm-root fixture: pins, tomls, webhooks, live billing,
// one extension, a migration in the range, scale-to-zero on. Dimensions are keyed by their launch label.
const releaseScope = {
  manifestFound: true, refsResolved: true, from: 'beta', to: 'main', headRef: 'origin/beta', baseRef: 'origin/main', pr: '30',
  prBody: 'Promote beta. Drops the legacy column (acknowledged).',
  changedFiles: ['web/app/routes/app.tsx', 'web/prisma/schema.prisma', 'web/prisma/migrations/2_drop/migration.sql', 'shopify.app.example.toml', 'extensions/example/blocks/widget.liquid'],
  migrations: ['web/prisma/migrations/2_drop/migration.sql'], prismaPath: 'web/prisma', touchesPrisma: true,
  apiVersionExpected: '2026-07', pinFiles: ['web/app/shopify.server.ts', 'shopify.app.example.toml'], tomls: ['shopify.app.example.toml', 'shopify.app.example-dev.toml'],
  webhookTopics: ['app/uninstalled', 'app/scopes_update'], webhooksCompliance: true, webhookHandlers: 'web/app/routes',
  extensions: ['extensions/example'], extensionFiles: ['extensions/example/blocks/widget.liquid'],
  workflowFiles: [], protectedWorkflows: ['deploy.yml'], deployTargets: 'prod: deploy.yml', scaleToZeroBeforeMigrate: true,
  billingLive: true, billingMethod: 'billing-api', billingTestFlag: 'BILLING_TEST', appKind: 'custom-app', prodHandle: 'example-app', notes: '',
};
const dimFinding = (severity, claim, dimension, file = '', line = 0, extra = {}) => ({ severity, claim, file, line, section: file ? '' : dimension, evidence: `checked ${dimension}`, fix: `fix ${claim}`, ...extra });
const launchedLabels = (rt) => rt.calls.filter((c) => c.opts.agentType).map((c) => `${c.opts.label}=${c.opts.agentType.replace('shopify-app-kit:', '')}`).sort();

describe('release-readiness under a stub runtime', () => {
  test('selects every dimension the manifest enables, verifies, and returns no-go on a confirmed blocker', async () => {
    const rt = runtime({
      scope: releaseScope, reviewPhase: 'Dimensions', byLabel: true,
      reviews: {
        'api-version': { headline: 'pins drift', checked: 'read the pins', findings: [dimFinding('blocker', 'toml pins 2026-04 while apiVersion.expected is 2026-07', 'api-version', 'shopify.app.example.toml', 3)] },
        webhooks: { headline: 'ok', checked: 'read the tomls and routes', findings: [] },
        migrations: { headline: 'destructive', checked: 'read SQL', findings: [dimFinding('major', 'drop column not acknowledged', 'migrations', 'web/prisma/migrations/2_drop/migration.sql', 2), dimFinding('note', 'scale to zero before this migration', 'migrations')] },
        'branch-model': { headline: 'clean', checked: 'git log', findings: [] },
        billing: { headline: 'no plan change', checked: 'grep plans', findings: [] },
        extension: { headline: 'compatible', checked: 'read the schema', findings: [dimFinding('note', 'verify example-app-<N> in an asset URL after deploy', 'extension')] },
      },
      verdicts: {
        'toml pins 2026-04 while apiVersion.expected is 2026-07': { refuted: false, reason: 'the toml really says 2026-04', severity: 'blocker' },
        'drop column not acknowledged': { refuted: true, reason: 'the PR body acknowledges the drop', severity: 'note' },
      },
    });
    const result = await run('release-readiness', rt, undefined);

    assert.deepEqual(rt.phases, ['Scope', 'Dimensions', 'Verify']);
    assert.deepEqual(launchedLabels(rt), [
      'api-version=review-correctness', 'billing=review-correctness', 'branch-model=qa-review-security-governance',
      'extension=storefront-extension-reviewer', 'migrations=prisma-migration-reviewer', 'webhooks=review-correctness',
    ]);
    assert.deepEqual(result.skipped, [{ dimension: 'app-store-review', reason: 'not a public app (app.kind is custom-app)' }]);
    assert.deepEqual(result.failed, []);
    assert.equal(rt.calls.filter((c) => c.opts.label?.startsWith('verify:')).length, 2, 'one skeptic per blocker/major');

    assert.equal(result.verdict, 'no-go');
    assert.equal(result.findings[0].severity, 'blocker');
    assert.deepEqual(result.findings[0].dimensions, ['api-version']);
    assert.match(result.findings[0].verification, /^confirmed/);
    const drop = result.findings.find((f) => f.file?.endsWith('migration.sql'));
    assert.equal(drop.severity, 'note');
    assert.match(drop.verification, /^refuted: the PR body/);
    assert.equal(result.refuted.length, 1);
    assert.deepEqual(result.counts, { blocker: 1, major: 0, minor: 0, note: 3 });

    // The checklist: the release skill's step 7 lines plus one per dimension, pre-ticked where the dimension passed.
    const lines = result.checklist.split('\n');
    assert.match(lines[0], /^release-readiness: no-go \(1 blocker, 0 major, 0 minor, 3 note\)$/);
    assert.ok(lines.includes('- [ ] CI green on beta; migrate diff clean; tripwires green'));
    assert.ok(lines.includes('- [ ] API version pins agree on 2026-07'), 'api-version raised a blocker: unticked');
    assert.ok(lines.includes('- [x] Webhook topics subscribed and handled; compliance handlers present'));
    assert.ok(lines.includes('- [x] Branch model: range is beta -> main; protected workflows untouched or reviewed'));
    assert.ok(lines.includes('- [x] App Store review: not applicable (app.kind custom-app)'));
    assert.ok(lines.includes('- [x] Migration in this release: 1 file(s); scale to zero first (scaleToZeroBeforeMigrate): yes'), 'the refuted major became a note, so migrations passed');
    assert.ok(lines.includes('- [ ] Extension version to release: example-app-<N>; verified in an asset URL after deploy (settings compatibility checked)'));
    assert.ok(lines.includes('- [ ] Server target(s): prod: deploy.yml'));
    assert.ok(lines.includes('- [x] Billing live: no plan or price change in this release / change reviewed'));
    assert.ok(lines.includes('- [ ] No app dev session left on the dev registration (if one ran since the last clean, run app dev clean)'));
    assert.ok(rt.calls[0].prompt.includes('`branches.promotion.from`'), 'the range comes from the manifest by default');
  });

  test('skips billing, extension, migrations and webhooks when the manifest or the range does not enable them; a refuted blocker gives go-with-notes', async () => {
    const rt = runtime({
      scope: { ...releaseScope, billingLive: false, extensions: [], extensionFiles: [], touchesPrisma: false, migrations: [], webhookTopics: [], webhooksCompliance: false, billingMethod: 'none', scaleToZeroBeforeMigrate: false },
      reviewPhase: 'Dimensions', byLabel: true,
      reviews: { 'branch-model': { headline: 'stray commit', checked: 'git log', findings: [dimFinding('blocker', 'a commit sits on main outside the merge', 'branch-model')] } },
      verdicts: { 'a commit sits on main outside the merge': { refuted: true, reason: 'it is the previous promotion merge itself', severity: 'note' } },
    });
    const result = await run('release-readiness', rt, { base: 'main', head: 'beta' });
    assert.deepEqual(launchedLabels(rt), ['api-version=review-correctness', 'branch-model=qa-review-security-governance']);
    assert.deepEqual(result.skipped.map((s) => s.dimension).sort(), ['app-store-review', 'billing', 'extension', 'migrations', 'webhooks']);
    assert.equal(result.verdict, 'go-with-notes');
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].severity, 'note');
    assert.equal(result.refuted.length, 1);
    const lines = result.checklist.split('\n');
    assert.ok(lines.includes('- [x] Migration in this release: none'));
    assert.ok(lines.includes('- [x] Extension version to release: none (paths.extensions empty)'));
    assert.ok(lines.includes('- [x] Billing live: no (billing.live false)'));
    assert.ok(lines.includes('- [x] Webhook topics subscribed and handled; compliance handlers present (not applicable: no webhooks section)'), 'a dimension the manifest does not enable is ticked as not applicable');
    assert.ok(lines.includes('- [x] Branch model: range is beta -> main; protected workflows untouched or reviewed'), 'a refuted finding is a note, so the dimension still passed');
    assert.ok(rt.calls[0].prompt.includes('"beta" (the operator\'s choice)') && rt.calls[0].prompt.includes('"main" (the operator\'s choice)'), 'args.base and args.head override the range');
  });

  test('a public app runs app-store-review as review-correctness over the whole checkout; the checklist keeps the human walk open', async () => {
    const pub = { ...releaseScope, appKind: 'embedded-app', billingLive: false, billingMethod: 'app-pricing', touchesPrisma: false, migrations: [] };
    const rt = runtime({ scope: pub, reviewPhase: 'Dimensions', byLabel: true, reviews: {}, verdicts: {} });
    const result = await run('release-readiness', rt, undefined);
    assert.deepEqual(launchedLabels(rt), ['api-version=review-correctness', 'app-store-review=review-correctness', 'branch-model=qa-review-security-governance', 'extension=storefront-extension-reviewer', 'webhooks=review-correctness']);
    assert.match(rt.calls.find((c) => c.opts.label === 'app-store-review').prompt, /Auth boundaries and Scopes checks over the whole checkout, not the promotion range/);
    assert.ok(result.dimensions.some((d) => d.dimension === 'app-store-review' && d.status === 'ran'));
    assert.equal(result.verdict, 'go', 'a clean app-store-review adds no finding');
    assert.ok(result.checklist.includes('- [ ] App Store review: companion summary attached, or companion not installed; BFS design walk done on desktop and in the Shopify mobile app'), 'the companion summary and the design walk are human steps');

    const shell = runtime({ scope: pub, reviewPhase: 'Dimensions', byLabel: true,
      reviews: { 'app-store-review': { headline: 'shell missing', checked: 'read app/root.tsx, app/routes/app.tsx, shopify.app.example.toml', findings: [dimFinding('blocker', 'the layout ErrorBoundary renders a document without the App Bridge script', 'app-store-review', 'web/app/routes/app.tsx', 40)] } },
      verdicts: { 'the layout ErrorBoundary renders a document without the App Bridge script': { refuted: false, reason: 'the boundary returns its own html', severity: 'blocker' } } });
    const bad = await run('release-readiness', shell, undefined);
    assert.equal(bad.verdict, 'no-go', 'a finding outside the range still blocks: the dimension reads the whole checkout');
    assert.deepEqual(bad.findings[0].dimensions, ['app-store-review']);
    assert.ok(!bad.checklist.includes('- [x] App Store review'));

    const quiet = runtime({ scope: { ...releaseScope, billingLive: false, billingMethod: 'none', touchesPrisma: false, migrations: [], extensions: [], extensionFiles: [] }, reviewPhase: 'Dimensions', byLabel: true, reviews: {}, verdicts: {} });
    const ok = await run('release-readiness', quiet, undefined);
    assert.equal(ok.verdict, 'go');
    assert.equal(ok.findings.length, 0);
    assert.equal(quiet.calls.filter((c) => c.opts.label?.startsWith('verify:')).length, 0);
    assert.match(ok.checklist.split('\n')[0], /^release-readiness: go \(0 blocker/);
  });

  test('a dimension that returns nothing is recorded as failed and the verdict is never go', async () => {
    const rt = runtime({ scope: { ...releaseScope, billingLive: false, billingMethod: 'none', touchesPrisma: false, migrations: [], extensions: [], extensionFiles: [] }, reviewPhase: 'Dimensions', byLabel: true, reviews: { webhooks: null }, verdicts: {} });
    const result = await run('release-readiness', rt, { dimensions: ['api-version', 'webhooks', 'branch-model'] });
    assert.deepEqual(result.failed, ['webhooks']);
    assert.equal(result.findings.length, 0);
    assert.equal(result.verdict, 'go-with-notes');
    assert.match(result.checklist.split('\n')[0], /uncovered: webhooks/);
    assert.ok(result.checklist.includes('- [ ] Webhook topics subscribed and handled; compliance handlers present'), 'a failed dimension is never pre-ticked');
    assert.ok(result.dimensions.some((d) => d.dimension === 'webhooks' && d.status === 'failed'));
    assert.ok(rt.logs.some((l) => /webhooks returned nothing/.test(l)));
  });

  test('no manifest is no-go and an empty range is go, neither launching a dimension', async () => {
    const empty = Object.fromEntries(Object.entries(releaseScope).map(([k, v]) => [k, Array.isArray(v) ? [] : typeof v === 'boolean' ? false : typeof v === 'string' ? '' : v]));
    const none = runtime({ scope: { ...empty, notes: 'no manifest' }, reviewPhase: 'Dimensions', byLabel: true, reviews: {}, verdicts: {} });
    const r1 = await run('release-readiness', none, undefined);
    assert.equal(r1.verdict, 'no-go');
    assert.equal(none.calls.length, 1);
    assert.match(r1.checklist, /no manifest/);
    const quiet = runtime({ scope: { ...releaseScope, changedFiles: [] }, reviewPhase: 'Dimensions', byLabel: true, reviews: {}, verdicts: {} });
    const r2 = await run('release-readiness', quiet, undefined);
    assert.equal(r2.verdict, 'go');
    assert.equal(quiet.calls.length, 1);
  });

  test('a dimension left out by args.dimensions stays open as not checked, never ticked as not applicable (#117)', async () => {
    const rt = runtime({ scope: releaseScope, reviewPhase: 'Dimensions', byLabel: true, reviews: {}, verdicts: {} });
    const result = await run('release-readiness', rt, { dimensions: ['branch-model'] });
    assert.deepEqual(launchedLabels(rt), ['branch-model=qa-review-security-governance']);
    const lines = result.checklist.split('\n');
    assert.ok(lines.includes('- [x] Branch model: range is beta -> main; protected workflows untouched or reviewed'));
    assert.ok(lines.includes('- [ ] Migration in this release: 1 file(s); scale to zero first (scaleToZeroBeforeMigrate): yes (not checked: not in args.dimensions)'));
    assert.ok(lines.includes('- [ ] Billing live: no plan or price change in this release / change reviewed (not checked: not in args.dimensions)'));
    assert.ok(lines.includes('- [ ] API version pins agree on 2026-07 (not checked: not in args.dimensions)'));
    assert.ok(lines.includes('- [ ] Webhook topics subscribed and handled; compliance handlers present (not checked: not in args.dimensions)'));
    assert.ok(lines.some((l) => l.startsWith('- [ ] Extension version to release:') && l.endsWith('(not checked: not in args.dimensions)')));
    assert.ok(lines.some((l) => l.startsWith('- [ ] App Store review:') && l.endsWith('(not checked: not in args.dimensions)')));
  });

  test('a ref that does not resolve is no-go without launching a dimension (#117)', async () => {
    const rt = runtime({ scope: { ...releaseScope, refsResolved: false, changedFiles: [] }, reviewPhase: 'Dimensions', byLabel: true, reviews: {}, verdicts: {} });
    const result = await run('release-readiness', rt, undefined);
    assert.equal(result.verdict, 'no-go');
    assert.match(result.checklist, /a ref did not resolve/);
    assert.equal(rt.calls.length, 1);
  });
});

// ---------------------------------------------------------------------------------------------- plan-review
const planScope = {
  planFound: true, source: 'plan file docs/plans/widget.md',
  plan: '# Widget\n\n## Data model\nA Widget table.\n\n## Rollout\nShip behind a flag.\n', summary: 'Adds a widget.', sections: ['Widget', 'Data model', 'Rollout'],
  request: 'Merchants want a widget.', manifestFound: true, manifestFacts: 'database: supabase, rls true', adrDir: 'docs/adr', adrs: ['0001-scaffold.md'], notes: '',
};
const planFinding = (severity, claim, section, extra = {}) => ({ severity, claim, file: '', line: 0, section, evidence: `read §${section}`, fix: `fix ${claim}`, ...extra });
const launchedAgents = (rt) => rt.calls.filter((c) => c.opts.agentType).map((c) => c.opts.agentType.replace('shopify-app-kit:', '')).sort();

describe('plan-review under a stub runtime', () => {
  test('runs the four design reviewers, merges a minor into a major on one section, keeps two serious claims apart, verifies, collects ADR decisions, and returns rethink on a confirmed blocker', async () => {
    const rt = runtime({
      scope: planScope,
      reviews: {
        'design-review-architecture': { headline: 'no tenant column', checked: 'read the plan', findings: [planFinding('blocker', 'the Widget table has no tenant_id', 'Data model', { adr: false })] },
        'design-review-risk-governance': { headline: 'RLS', checked: 'read the plan and the manifest', findings: [planFinding('major', 'no RLS policy named for the Widget table', 'Data model'), planFinding('minor', 'flag has no owner', 'Rollout')] },
        'design-review-feasibility': { headline: 'migration order', checked: 'read the plan', findings: [planFinding('major', 'the backfill runs before the column exists', 'Rollout', { adr: true })] },
        'design-review-product-intent': { headline: 'fine', checked: 'read the request', findings: [] },
      },
      verdicts: {
        'the Widget table has no tenant_id': { refuted: false, reason: 'the plan names no tenant column', severity: 'blocker' },
        'the backfill runs before the column exists': { refuted: false, reason: 'the order in §Rollout is backfill then migrate', severity: 'major' },
      },
    });
    const result = await run('plan-review', rt, 'docs/plans/widget.md');

    assert.deepEqual(rt.phases, ['Scope', 'Review', 'Verify']);
    assert.deepEqual(launchedAgents(rt), ['design-review-architecture', 'design-review-feasibility', 'design-review-product-intent', 'design-review-risk-governance']);
    assert.ok(rt.calls[0].prompt.includes('read the file `docs/plans/widget.md`'), 'a string arg is the plan file');
    assert.ok(rt.calls[1].prompt.includes('## Data model'), 'the reviewers get the plan text');
    assert.deepEqual(result.failed, []);

    // 4 raw findings → 3 after dedupe: a minor merges into the serious finding on its section (the higher severity
    // wins, every reviewer and claim is kept, an adr tag from either survives), but two serious findings with
    // different claims stay apart even on one section, so a refutation of one never drops the other (#117).
    assert.equal(result.findings.length, 3);
    const data = result.findings.find((f) => f.section === 'Data model' && f.severity === 'blocker');
    assert.deepEqual(data.reviewers, ['design-review-architecture']);
    assert.equal(data.claims.length, 1);
    assert.equal(data.adr, false);
    const rls = result.findings.find((f) => f.section === 'Data model' && f.severity === 'major');
    assert.equal(rls.claim, 'no RLS policy named for the Widget table');
    const rollout = result.findings.find((f) => f.section === 'Rollout');
    assert.equal(rollout.severity, 'major');
    assert.equal(rollout.adr, true);
    assert.deepEqual(rollout.reviewers.sort(), ['design-review-feasibility', 'design-review-risk-governance']);
    assert.equal(rt.calls.filter((c) => c.opts.label?.startsWith('verify:')).length, 3, 'one skeptic per blocker/major after dedupe');
    assert.match(data.verification, /^confirmed/);
    assert.match(rollout.verification, /^confirmed/);
    assert.equal(result.verdict, 'rethink');
    assert.deepEqual(result.counts, { blocker: 1, major: 2, minor: 0, note: 0 });
    assert.deepEqual(result.adrs.map((a) => a.section), ['Rollout']);
    assert.equal(result.adrs[0].decision, 'fix the backfill runs before the column exists');
  });

  test('a refuted blocker is demoted to a note (revise on the surviving major), and a clean plan is sound', async () => {
    const rt = runtime({
      scope: planScope,
      reviews: {
        'design-review-architecture': { headline: 'x', checked: 'read', findings: [planFinding('blocker', 'no seam for the storefront', 'Widget')] },
        'design-review-feasibility': { headline: 'y', checked: 'read', findings: [planFinding('major', 'no migration named', 'Rollout')] },
      },
      verdicts: { 'no seam for the storefront': { refuted: true, reason: 'the plan §Rollout names the proxy route', severity: 'note' } },
    });
    const result = await run('plan-review', rt, { pr: '7' });
    assert.ok(rt.calls[0].prompt.includes('the body of PR #7'), 'args.pr reads the PR body');
    assert.equal(result.verdict, 'revise');
    const seam = result.findings.find((f) => f.section === 'Widget');
    assert.equal(seam.severity, 'note');
    assert.match(seam.verification, /^refuted: the plan/);
    assert.equal(result.refuted.length, 1);
    assert.deepEqual(result.adrs, []);

    const quiet = runtime({ scope: planScope, reviews: {}, verdicts: {} });
    const ok = await run('plan-review', quiet, '#12');
    assert.ok(quiet.calls[0].prompt.includes('the body of issue #12'), '"#<n>" reads the issue body');
    assert.equal(ok.verdict, 'sound');
    assert.equal(ok.findings.length, 0);
    assert.equal(quiet.calls.filter((c) => c.opts.label?.startsWith('verify:')).length, 0);
  });

  test('a reviewer that returns nothing is recorded as failed and the verdict is never sound; args.reviewers restricts the roster', async () => {
    const rt = runtime({ scope: planScope, reviews: { 'design-review-feasibility': null }, verdicts: {} });
    const result = await run('plan-review', rt, { plan: 'PLAN.md', reviewers: ['design-review-feasibility', 'design-review-product-intent'] });
    assert.deepEqual(launchedAgents(rt), ['design-review-feasibility', 'design-review-product-intent']);
    assert.deepEqual(result.skipped.map((s) => s.name), ['design-review-architecture', 'design-review-risk-governance']);
    assert.deepEqual(result.failed, ['design-review-feasibility']);
    assert.equal(result.findings.length, 0);
    assert.equal(result.verdict, 'revise');
    assert.ok(rt.logs.some((l) => /design-review-feasibility returned nothing/.test(l)));
  });

  test('no plan is rethink without launching a reviewer', async () => {
    const rt = runtime({ scope: { ...planScope, planFound: false, plan: '', notes: 'no plan file on this branch' }, reviews: {}, verdicts: {} });
    const result = await run('plan-review', rt, undefined);
    assert.equal(result.verdict, 'rethink');
    assert.equal(rt.calls.length, 1);
    assert.match(result.notes, /no plan to review/);
  });
});

// Every agent() names a model by role (#135): judgment for the six named agents, scope, reviewer, skeptic; sonnet by
// default for every reviewer (0.21.0), an agent-name key overriding that agent only.
describe('every agent() call names its model', () => {
  const JUDGMENT = ['design-review-architecture', 'design-review-feasibility', 'design-review-product-intent', 'design-review-risk-governance', 'qa-review-divergence-hunter', 'qa-review-security-governance'];
  const roleOf = (c) => (c.opts.label === 'scope' ? 'scope' : c.opts.label.startsWith('verify:') ? 'skeptic' : JUDGMENT.includes(c.opts.agentType.replace('shopify-app-kit:', '')) ? 'judgment' : 'reviewer');
  const cases = [
    ['pre-pr-review', 'haiku', () => runtime({ scope: baseScope, reviews: { 'qa-review-usability': { headline: 'h', checked: 'c', findings: [finding('major', 'x', 'a.ts', 1)] } }, verdicts: {} })],
    ['release-readiness', 'haiku', () => runtime({ scope: releaseScope, reviewPhase: 'Dimensions', byLabel: true, reviews: { webhooks: { headline: 'h', checked: 'c', findings: [dimFinding('major', 'x', 'webhooks')] } }, verdicts: {} })],
    ['plan-review', 'sonnet', () => runtime({ scope: planScope, reviews: { 'design-review-feasibility': { headline: 'h', checked: 'c', findings: [planFinding('major', 'x', 'Rollout')] } }, verdicts: {} })],
  ];
  for (const [name, scopeModel, make] of cases) {
    test(`${name}: scope ${scopeModel}, judgment, reviewer and skeptic sonnet; args.models overrides by role and by agent`, async () => {
      const rt = make();
      await run(name, rt, name === 'plan-review' ? { plan: 'plan.md' } : {});
      const want = { scope: scopeModel, reviewer: 'sonnet', skeptic: 'sonnet', judgment: 'sonnet' };
      for (const r of ['scope', 'skeptic', 'judgment']) assert.ok(rt.calls.some((c) => roleOf(c) === r), `${name} launches a ${r} call`);
      for (const c of rt.calls) assert.equal(c.opts.model, want[roleOf(c)], `${c.opts.label} (${roleOf(c)})`);
      const over = make();
      await run(name, over, { ...(name === 'plan-review' ? { plan: 'plan.md' } : {}), models: { scope: 'opus', reviewer: 'haiku', skeptic: 'haiku', judgment: 'sonnet', bogus: 'x' } });
      const swapped = { scope: 'opus', reviewer: 'haiku', skeptic: 'haiku', judgment: 'sonnet' };
      for (const c of over.calls) assert.equal(c.opts.model, swapped[roleOf(c)], `${c.opts.label} overridden`);
      // a non-string or empty value, or an inherited name, never replaces a default
      const junk = make();
      await run(name, junk, { ...(name === 'plan-review' ? { plan: 'plan.md' } : {}), models: { scope: 42, reviewer: '', skeptic: null, judgment: { x: 1 }, toString: 'haiku', constructor: 'haiku' } });
      for (const c of junk.calls) assert.equal(c.opts.model, want[roleOf(c)], `${c.opts.label} keeps its default`);
      // an agent-name key changes that agent only
      const one = make();
      const target = { 'pre-pr-review': 'qa-review-usability', 'release-readiness': 'review-correctness', 'plan-review': 'design-review-feasibility' }[name];
      await run(name, one, { ...(name === 'plan-review' ? { plan: 'plan.md' } : {}), models: { [target]: 'opus' } });
      for (const c of one.calls) assert.equal(c.opts.model, c.opts.agentType === `shopify-app-kit:${target}` ? 'opus' : want[roleOf(c)], `${c.opts.label} per-agent`);
      assert.ok(one.calls.some((c) => c.opts.agentType === `shopify-app-kit:${target}`), `${name} launches ${target}`);
    });
  }
});

// workflows/review.js (#189): one fixture per lane, the marker pr-check parses, evidence-only findings, one verify pass.
describe('review under a stub runtime', async () => {
  const { MARKER } = await import('../hooks/pr-check.mjs');
  const { split } = await import('./lib/frontmatter.mjs');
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

  test('it posts nothing and writes no review; what it replaces is deprecated', () => {
    assert.doesNotMatch(scripts.review, /-X POST|--method POST|\/reviews|gh pr |git checkout|git switch/);
    for (const n of ['pre-pr-review', 'release-readiness', 'plan-review']) assert.match(scripts[n], /^ {2}description: 'Deprecated /m, n);
    for (const n of ['review', 'independent-review']) assert.match(split(read('skills', n, 'SKILL.md')).fm.description, /^Deprecated: /, n);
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
