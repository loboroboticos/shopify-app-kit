export const meta = {
  name: 'review',
  description: 'Review a PR with only the reviewers its lane needs and return one evidenced comment with the pr-check marker',
  whenToUse: 'Use when a PR on lane standard, complex, ui or guarded needs its review, or its one verify pass after the one fix round: pass { pr, lane } (round 2 adds { findings, reviewedSha }), then post the returned comment with gh api repos/{o}/{r}/issues/{n}/comments. Trivial runs nothing; a third round returns stop: escalate.',
  phases: [
    { title: 'Scope', detail: 'PR head, changed paths, diff and acceptance criteria over REST, no checkout' },
    { title: 'Review', detail: 'the plain-prompt review and the specialists the lane and paths call for' },
    { title: 'Verify', detail: 'round 2 only: is each earlier finding fixed' },
  ],
}

// shopify-app-kit review
//
// args: { pr, lane, repo?, round?, models?, screenshots?, findings?, reviewedSha? }
//   lane         trivial | standard | complex | ui | guarded (the issue's lane; pr-check holds it to the path floor)
//   round        1 reviews (default). 2 is the one verify pass after the one fix round: findings is round 1's
//                accepted list and reviewedSha its head. Any later round is refused with "stop: escalate".
//   models       the manifest's review.models: default, mechanical, or an agent name. Every agent() names a model.
//   screenshots  paths or URLs of the changed screens at 390 px and desktop width, for the ux-reviewer (lane ui)
// Returns { result: pass | fix | stop: escalate, comment, findings, rejected, ran }. comment is the text of one
// conversation comment whose first line is pr-check's marker; the caller posts it. This script posts nothing.

const LANES = ['trivial', 'standard', 'complex', 'ui', 'guarded']
const LEVELS = ['Blocks merge', 'Note']
// The only agent files this launches (agents/<name>.md); the general review and the independent pass are plain prompts.
const SPECIALISTS = ['security-reviewer', 'ux-reviewer', 'qa', 'prisma-migration-reviewer', 'storefront-extension-reviewer']
const DEFAULT_MODEL = 'sonnet' // every agents/*.md this launches pins the same model (test/agents-parity.test.mjs)
const MECHANICAL_MODEL = 'haiku'
const SHA = /^[0-9a-f]{40}$/
const DIFF_CAP = 60000

// The finding rules every reviewer prompt carries; the five agents/*.md hold the same lines (test/agents-parity.test.mjs).
const RULES = `- A finding names the acceptance criterion or house rule it breaks and shows evidence: an input and the wrong output it gives, a command and its result, or the quoted source lines that prove it. No evidence, no finding.
- Style, naming and structure are never findings, however you would have written it.
- Each finding is "Blocks merge" (it breaks a criterion or rule and must be fixed before merge) or "Note" (true and worth knowing; the merge can go ahead).
- Nobody downgrades a posted finding: a later pass shows it fixed, with evidence, or it stands at its level.
- Ask what in the change could have been deleted, or reused from code that already exists, and say it in one line.
- End with "Not verified on Shopify:" and what only a run against a real store would show, or "nothing".`

const opts = args && typeof args === 'object' ? args : {}
const lane = String(opts.lane || '')
const round = opts.round === undefined ? 1 : Number(opts.round)
if (!LANES.includes(lane)) throw new Error(`args.lane must be one of ${LANES.join(', ')}; got "${lane}"`)
if (!Number.isInteger(Number(opts.pr)) || Number(opts.pr) <= 0) throw new Error('args.pr must be the pull request number')
const models = opts.models && typeof opts.models === 'object' ? opts.models : {}
const modelFor = (name) => (typeof models[name] === 'string' && models[name]) || (typeof models.default === 'string' && models.default) || DEFAULT_MODEL
const mechanical = (typeof models.mechanical === 'string' && models.mechanical) || MECHANICAL_MODEL

if (lane === 'trivial') {
  log('lane trivial: no review runs and pr-check needs no marker')
  return { result: 'pass', comment: null, findings: [], rejected: [], ran: [] }
}
const stop = (reason) => { log(`stop: escalate (${reason})`); return { result: 'stop: escalate', reason, comment: null, findings: [], rejected: [], ran: [] } }
if (round > 2 || round < 1 || !Number.isInteger(round)) return stop(`round ${opts.round} refused: one fix round and one verify pass are allowed; a person decides now`)
const earlier = Array.isArray(opts.findings) ? opts.findings : []
if (round === 2 && !SHA.test(opts.reviewedSha || '')) throw new Error('round 2 needs args.reviewedSha, the 40-hex head round 1 reviewed, and args.findings, its accepted findings')

const FINDINGS_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          level: { type: 'string', enum: LEVELS },
          rule: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'integer' },
          claim: { type: 'string' },
          evidence: { type: 'string' },
        },
        required: ['level', 'rule', 'file', 'line', 'claim', 'evidence'],
      },
    },
    deleteOrReuse: { type: 'string' },
    notVerifiedOnShopify: { type: 'string' },
  },
  required: ['findings', 'deleteOrReuse', 'notVerifiedOnShopify'],
}
// The verify pass also names each earlier finding it shows fixed, by its number, with the evidence.
const VERIFY_SCHEMA = { ...FINDINGS_SCHEMA, properties: { ...FINDINGS_SCHEMA.properties,
  fixed: { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' }, evidence: { type: 'string' } }, required: ['n', 'evidence'] } } },
required: [...FINDINGS_SCHEMA.required, 'fixed'] }
const SCOPE_SCHEMA = {
  type: 'object',
  properties: {
    repo: { type: 'string' },
    headSha: { type: 'string' },
    issue: { type: 'string' },
    criteria: { type: 'string' },
    changedFiles: { type: 'array', items: { type: 'string' } },
    diff: { type: 'string' },
    paths: { type: 'object', properties: { prisma: { type: 'string' }, extensions: { type: 'array', items: { type: 'string' } }, server: { type: 'array', items: { type: 'string' } } } },
    guarded: { type: 'array', items: { type: 'string' } },
    houseRules: { type: 'string' },
  },
  required: ['repo', 'headSha', 'issue', 'criteria', 'changedFiles', 'diff', 'paths', 'guarded', 'houseRules'],
}

// ---------------------------------------------------------------------------------------------------------
phase('Scope')
const repoHint = opts.repo ? `The repository is ${opts.repo}.` : 'Take owner/name from `git remote get-url origin`.'
const scope = await agent(`Gather the facts for reviewing pull request ${opts.pr} over the GitHub REST API (\`gh api\` only). ${repoHint}
Never check out, fetch or switch to the PR branch, and write nothing anywhere.
- headSha: \`gh api repos/{repo}/pulls/${opts.pr} --jq .head.sha\` (40 hex); the base is \`.base.ref\`.
- changedFiles: \`gh api "repos/{repo}/pulls/${opts.pr}/files?per_page=100&page=N" --jq '.[].filename'\`, every page.
- diff: ${round === 2 ? `\`gh api repos/{repo}/compare/${opts.reviewedSha}...<headSha> -H 'Accept: application/vnd.github.diff'\`` : `\`gh api repos/{repo}/pulls/${opts.pr} -H 'Accept: application/vnd.github.diff'\``}, verbatim; past ${DIFF_CAP} characters cut it and end with "[diff truncated]".
- issue and criteria: every number in the PR body's link lines (one \`Part of #N\`, or one to five \`Closes #N\`, \`Fixes #N\` or \`Resolves #N\`), joined with ", " as issue, and each issue's \`### Acceptance criteria\` section verbatim, headed \`#N:\` (\`gh api repos/{repo}/issues/N --jq .body\`); each one's Change notes section too, which wins over a criterion it overrides. Take only the number from the PR body, never its prose.
- From the base branch's \`.claude/shopify-app.json\` (\`gh api "repos/{repo}/contents/.claude/shopify-app.json?ref=<base>" -H 'Accept: application/vnd.github.raw'\`): paths.prisma, paths.extensions, server (paths.server, paths.shopifyServer, paths.webhookHandlers, paths.appTomls together), review.guarded; empty when absent.
- houseRules: the base branch's CLAUDE.md and .claude/rules/*.md, concatenated, at most 8000 characters.`,
  { label: 'scope', phase: 'Scope', model: mechanical, schema: SCOPE_SCHEMA })
if (!scope || !SHA.test(scope.headSha || '')) throw new Error('the scope pass returned no 40-hex head sha; nothing can be reviewed')
const sha = scope.headSha
const files = scope.changedFiles || []
const under = (dirs) => files.filter((f) => (dirs || []).filter(Boolean).some((d) => { const p = String(d).replace(/\/+$/, '').replace(/\*\*?.*$/, ''); return p !== '' && f.startsWith(p) }))
const prismaFiles = [...new Set([...under([scope.paths?.prisma]), ...files.filter((f) => /(^|\/)schema\.prisma$|(^|\/)migrations\//.test(f))])]
const extensionFiles = under(scope.paths?.extensions)
const serverFiles = under(scope.paths?.server)
const guardedFiles = under(scope.guarded)

const context = `Pull request ${opts.pr} in ${scope.repo}, head ${sha}. You have no checkout of it: read any file at the head with
\`gh api "repos/${scope.repo}/contents/<path>?ref=${sha}" -H 'Accept: application/vnd.github.raw'\`, and never check out, edit or push.

Acceptance criteria (issue ${scope.issue}):
${scope.criteria || '(none found: say so and review against the house rules only)'}

House rules:
${scope.houseRules || '(none)'}

Changed files: ${files.join(', ')}

Diff:
${scope.diff}

Rules for every finding:
${RULES}`

// ---------------------------------------------------------------------------------------------------------
const ran = []
const launch = (name, prompt, agentType) => {
  const model = modelFor(name)
  if (agentType && !SPECIALISTS.includes(name)) throw new Error(`${name} is not a specialist`)
  ran.push({ name, model })
  return agent(prompt, { label: name, phase: round === 2 ? 'Verify' : 'Review', model, schema: round === 2 ? VERIFY_SCHEMA : FINDINGS_SCHEMA, ...(agentType ? { agentType: `shopify-app-kit:${name}` } : {}) })
    .then((out) => ({ name, out }))
}
let reports
if (round === 1) {
  phase('Review')
  const jobs = [() => launch('general', `Review this pull request against its acceptance criteria and house rules. Work it out yourself; do not launch an agent or a skill.\n\n${context}`)]
  const specialist = (name, why) => jobs.push(() => launch(name, `${context}\n\nYou are launched because ${why}.`, true))
  if (lane === 'complex' || lane === 'ui') specialist('qa', `lane ${lane} owes a test for each acceptance criterion`)
  if (lane === 'guarded' || (lane !== 'standard' && serverFiles.length)) specialist('security-reviewer', lane === 'guarded' ? `lane guarded; the guarded files changed: ${guardedFiles.join(', ') || 'none matched'}` : `these server, webhook or app toml files changed: ${serverFiles.join(', ')}`)
  if (lane !== 'standard' && prismaFiles.length) specialist('prisma-migration-reviewer', `these database files changed: ${prismaFiles.join(', ')}`)
  if (lane !== 'standard' && extensionFiles.length) specialist('storefront-extension-reviewer', `these extension files changed: ${extensionFiles.join(', ')}`)
  const shots = Array.isArray(opts.screenshots) ? opts.screenshots.filter((s) => typeof s === 'string' && s) : []
  if (lane === 'ui' && shots.length) specialist('ux-reviewer', `lane ui; read these screenshots of the changed screens: ${shots.join(', ')}`)
  if (lane === 'ui' && !shots.length) log('lane ui without args.screenshots: the ux-reviewer cannot run; the comment says so')
  if (lane === 'guarded') jobs.push(() => launch('independent', `You are the independent pass on a guarded change. You have not seen any other review of it. Assume the change to ${guardedFiles.join(', ') || 'the changed files'} is wrong and try to break it: replayed or reordered webhooks, partial writes, auth or redirect loops, billing or entitlement state that differs from Shopify. Report only what you can show.\n\n${context}`))
  reports = await parallel(jobs)
} else {
  phase('Verify')
  const list = earlier.map((f, i) => `${i + 1}. [${f.level}] ${f.file}:${f.line} (${f.rule}) ${f.claim}`).join('\n')
  reports = await parallel([() => launch('verify', `This is the verify pass after the one fix round; the diff below is ${opts.reviewedSha.slice(0, 7)}..${sha.slice(0, 7)}.
For each earlier finding the fix closes, list its number under fixed with the evidence (the input that now gives the right output, the command and its result, or the quoted new lines); one you cannot show fixed stays open at its level. Return a finding only for a new defect the fix introduced.

Earlier findings:
${list || '(none)'}

${context}`)])
}

// ---------------------------------------------------------------------------------------------------------
// Accept a finding only with a named rule, evidence and a known level; everything else is returned as rejected.
const findings = []
const rejected = []
const lines = { reuse: [], shopify: [] }
const failed = []
for (const r of reports) {
  if (!r || !r.out) { failed.push(r?.name || 'a reviewer'); continue }
  if (r.out.deleteOrReuse) lines.reuse.push(`${r.name}: ${r.out.deleteOrReuse}`)
  if (r.out.notVerifiedOnShopify) lines.shopify.push(`${r.name}: ${r.out.notVerifiedOnShopify}`)
  for (const f of r.out.findings || []) {
    const ok = LEVELS.includes(f.level) && String(f.rule || '').trim() && String(f.evidence || '').trim()
    ;(ok ? findings : rejected).push({ ...f, reviewer: r.name })
  }
}
// Nobody downgrades: an earlier finding leaves only when the verify pass shows it fixed with evidence; any other stays
// open exactly as it was posted.
if (round === 2) {
  const shown = new Set((reports[0]?.out?.fixed || []).filter((x) => String(x.evidence || '').trim()).map((x) => x.n))
  earlier.forEach((f, i) => { if (!shown.has(i + 1)) findings.push({ ...f, reviewer: f.reviewer || 'round 1' }) })
}
for (const n of failed) findings.push({ level: 'Blocks merge', rule: 'review completeness', file: '', line: 0, claim: `${n} returned nothing, so its part of the review is missing`, evidence: 'the workflow received no output', reviewer: 'workflow' })
findings.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level))
const verdictOpen = findings.filter((f) => f.level === 'Blocks merge').length
const verdict = verdictOpen === 0 ? 'pass' : round === 1 ? 'fix' : 'stop'
const result = verdict === 'stop' ? 'stop: escalate' : verdict
log(`${result}: ${verdictOpen} blocking, ${findings.length - verdictOpen} notes, ${rejected.length} rejected without evidence`)

const item = (f) => `- ${f.file ? `\`${f.file}:${f.line}\` ` : ''}${f.rule}: ${f.claim} Evidence: ${f.evidence} (${f.reviewer})`
const section = (level, title) => { const l = findings.filter((f) => f.level === level); return l.length ? [title, ...l.map(item), ''] : [] }
const comment = [
  `<!-- kit-review v2 sha=${sha} mode=${lane}${round === 2 ? '-verify' : ''} verdict=${verdict} open=${verdictOpen} -->`,
  `${round === 2 ? 'Verify pass' : 'Review'} at ${sha.slice(0, 7)}, lane ${lane}: ${verdictOpen} blocks merge, ${findings.length - verdictOpen} notes.${verdict === 'stop' ? ' The fix round is spent; a person decides now.' : ''} Ran: ${ran.map((r) => `${r.name} (${r.model})`).join(', ')}.`,
  '',
  ...section('Blocks merge', 'Blocks merge'),
  ...section('Note', 'Notes'),
  `Could have been deleted or reused: ${lines.reuse.join(' ') || 'nothing named'}`,
  `Not verified on Shopify: ${[...lines.shopify, ...(lane === 'ui' && round === 1 && !(opts.screenshots || []).length ? ['ux-reviewer: no screenshots were given'] : [])].join(' ') || 'nothing'}`,
].join('\n')

return { result, comment, findings, rejected, ran, sha }
