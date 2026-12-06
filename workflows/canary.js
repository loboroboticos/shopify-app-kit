export const meta = {
  name: 'canary',
  description: 'Prove a child session can start, open a PR, pass review and pr-check, and clean up; a failed stage names the capability to add',
  whenToUse: 'Use when a consumer has synced a kit release or changed its cloud environment: pass { repo, issue, date, models? } from a cloud session with the remote-session tools. It never merges, never touches the default branch and never deploys; it closes its PR and archives its child session.',
  phases: [
    { title: 'Child', detail: 'a child session on the consumer repository: preflight --full, an empty commit and a draft PR' },
    { title: 'Gate', detail: 'required checks, the review workflow and its marker, pr-check' },
    { title: 'Cleanup', detail: 'close the PR, delete the branch once, archive the child session' },
  ],
}

// shopify-app-kit canary
//
// args: { repo, issue, date, models?, environmentId? }
//   repo    owner/name of the consumer; the child session gets this repository only
//   issue   a consumer issue with Acceptance criteria and lane:standard that the canary PR names with `Part of`
//   date    yyyymmdd (a script cannot read the clock); the branch is claude/canary-<date>
//   models  the manifest's review.models; every stage here runs on models.mechanical (haiku by default) unless
//           models[<stage>] names another, and the review workflow gets the same object
// Returns { ok, stages, add }. stages is the table [{ stage, ok, seconds, evidence }] with the repository, owner and
// every issue or PR number replaced, so it can be posted anywhere. add is the preflight capability to add when a stage
// failed, else null. The run stops at the first failed stage; cleanup always runs.

const MECHANICAL_MODEL = 'haiku'
const REVIEW_MARKER = '<!-- kit-review v2 '
const PR_CHECK = 'shopify-app-kit/pr-check'
// The preflight capability each stage's failure asks for (the manifest's preflight.capabilities entry).
const CAPABILITY = {
  session: { 'remote-sessions': { probe: 'env', names: ['CLAUDE_CODE_REMOTE'], surfaces: ['session'], fix: 'run the canary from a cloud session that has the remote-session tools (create_session, send_message, list_events, archive_session)' } },
  preflight: { '<each capability the child preflight failed>': { fix: 'the fix line preflight printed beside it; the evidence names them' } },
  'draft-pr': { 'github-push': { probe: 'command', run: 'gh api repos/{owner}/{repo} --jq .permissions.push | grep -qx true', tier: 'full', fix: 'give the GitHub App push access to the repository, and gh to the environment' } },
  'required-checks': { 'default-branch-green': { probe: 'command', run: 'gh api "repos/{owner}/{repo}/commits/HEAD/status" --jq .state | grep -qx success', tier: 'full', fix: 'make the default branch green; an empty commit inherits its checks' } },
  review: { 'kit-plugin': { probe: 'plugin', name: 'shopify-app-kit', fix: 'install and enable the shopify-app-kit plugin in the environment setup script' } },
  'pr-check': { 'pr-check-workflow': { probe: 'file', path: '.github/workflows/kit-pr-check.yml', fix: 'run /shopify-app-kit:sync, then require the shopify-app-kit/pr-check status on the default branch' } },
  cleanup: { 'github-push': { probe: 'command', run: 'gh api repos/{owner}/{repo} --jq .permissions.push | grep -qx true', tier: 'full', fix: 'give the GitHub App push access to the repository' } },
}

const opts = args && typeof args === 'object' ? args : {}
const repo = String(opts.repo || '')
const issue = Number(opts.issue)
const date = String(opts.date || '')
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('args.repo must be owner/name of the consumer repository')
if (!Number.isInteger(issue) || issue <= 0) throw new Error('args.issue must be a consumer issue number with Acceptance criteria and lane:standard')
if (!/^\d{8}$/.test(date)) throw new Error('args.date must be yyyymmdd; a workflow script cannot read the clock')
const models = opts.models && typeof opts.models === 'object' ? opts.models : {}
const own = (k) => Object.prototype.hasOwnProperty.call(models, k) && typeof models[k] === 'string' && models[k]
const modelFor = (stage) => own(stage) || own('mechanical') || MECHANICAL_MODEL
const branch = `claude/canary-${date}`
const [owner, name] = repo.split('/')

// The table leaves the run: no repository, owner, issue or PR number survives in it.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const scrub = (s) => String(s ?? '')
  .replace(new RegExp(esc(repo), 'gi'), '<repo>')
  .replace(new RegExp(`\\b${esc(owner)}\\b`, 'gi'), '<owner>')
  .replace(new RegExp(`\\b${esc(name)}\\b`, 'gi'), '<repo>')
  .replace(/\/(pull|issues)\/\d+/g, '/$1/<n>')
  .replace(/#\d+/g, '#<n>')
  .slice(0, 400)

const STAGE_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    startedAt: { type: 'integer' },
    endedAt: { type: 'integer' },
    evidence: { type: 'string' },
    sessionId: { type: 'string' },
    pr: { type: 'integer' },
    sha: { type: 'string' },
  },
  required: ['ok', 'endedAt', 'evidence'],
}
const CLOCK = 'Run `date +%s` as your last command and return it as endedAt.'

const stages = []
let last = Number.isInteger(opts.startedAt) ? opts.startedAt : null
let add = null
// need: what else the stage must have returned to count as ok (a session id, a PR number and head).
const record = (stage, out, need = true) => {
  const ok = Boolean(out && out.ok && need)
  const end = Number.isInteger(out?.endedAt) ? out.endedAt : null
  const seconds = end !== null && last !== null ? Math.max(0, end - last) : null
  if (end !== null) last = end
  stages.push({ stage, ok, seconds, evidence: scrub(out ? out.evidence : 'the stage returned nothing') })
  if (!ok && !add) {
    add = CAPABILITY[stage]
    log(`${stage} failed; add to the manifest's preflight.capabilities: ${JSON.stringify(add)}`)
  }
  return ok
}
const run = (stage, phaseName, prompt) => agent(`${prompt}\n\n${CLOCK}`, { label: stage, phase: phaseName, model: modelFor(stage), schema: STAGE_SCHEMA })

// The child does these steps and nothing else; each reply ends with one CANARY line the parent reads.
const CHILD = `You are a canary session for the shopify-app-kit. Do only the steps the parent session sends you, one per message,
and nothing else: no other edits, no merge, no push to any branch but ${branch}, no deploy, no workflow dispatch.
Use GitHub through \`gh api\` (REST) only. End every reply with exactly one line:
CANARY <step> ok=<true|false> <evidence in one line>`
const ask = (step, what) => `The child session is SESSION_ID. Load send_message and list_events with ToolSearch.
Send it this message with send_message: "Step ${step}: ${what}"
Then read its transcript with list_events (kinds ["assistant","result"], limit 100), every 30 seconds for at most 15 minutes,
until a "result" event follows your message; take the last line that starts with "CANARY ${step}". ok is that line's
ok=; evidence is the rest of the line. No such line in 15 minutes is ok=false with evidence "no reply in 15 minutes".`

let session = null
let pr = null
let sha = null

phase('Child')
const started = await run('session', 'Child', `Start the canary's child session.
Run \`date +%s\` first and return it as startedAt.
Load create_session with ToolSearch and call it with: source_url "https://github.com/${repo}" (this repository only),
model "${modelFor('child')}", title "kit canary ${date}", ${opts.environmentId ? `environment_id "${opts.environmentId}", ` : ''}no permission_mode "plan",
and prompt:
${CHILD}
Reply "CANARY ready ok=true" once you have read this.
Then poll get_session every 30 seconds for at most 10 minutes until the session is idle. ok is true when it was
created and went idle without failing; sessionId is its id; evidence names its status_bucket and how long it took to start.`)
if (last === null && Number.isInteger(started?.startedAt)) last = started.startedAt
session = started?.sessionId || null
let ok = record('session', started, Boolean(session))

if (ok) {
  const pre = await run('preflight', 'Child', ask('preflight', 'Run `node .github/kit/preflight.mjs --full` in the repository root and report its exit code, its summary line and every failing capability with its fix line.').replace('SESSION_ID', session)
    + '\nok is true only when the CANARY line says ok=true and the exit code it names is 0.')
  ok = record('preflight', pre)
}
if (ok) {
  const draft = await run('draft-pr', 'Child', ask('draft-pr', `From the default branch, create ${branch}, make one empty commit (git commit --allow-empty -m "kit canary ${date}"), push ${branch} only, and open a draft pull request into the default branch over REST (gh api repos/{owner}/{repo}/pulls -F draft=true) titled "kit canary ${date}", whose body is three lines: "Verified: an empty commit; nothing to run.", "Not run: everything; this PR is closed unmerged.", "Part of #${issue}". Then add the label lane:standard over REST. Report the PR number and the head sha.`).replace('SESSION_ID', session)
    + '\nReturn pr (the PR number) and sha (the 40-hex head) from the CANARY line.')
  pr = Number.isInteger(draft?.pr) ? draft.pr : null
  sha = /^[0-9a-f]{40}$/.test(draft?.sha || '') ? draft.sha : null
  ok = record('draft-pr', draft, pr !== null && sha !== null)
}

phase('Gate')
if (ok) {
  const checks = await run('required-checks', 'Gate', `In ${repo}, wait for the required checks on commit ${sha} (pull request ${pr}).
Required: the contexts in \`gh api repos/${repo}/rules/branches/<default branch>\` (required_status_checks rules), else in
\`gh api repos/${repo}/branches/<default branch>/protection/required_status_checks\`; if neither is readable, every check run
and status on ${sha}, and say so. Leave out ${PR_CHECK}: a later stage owns it, and it does not run on a draft.
Read \`gh api "repos/${repo}/commits/${sha}/check-runs?per_page=100"\` and \`gh api repos/${repo}/commits/${sha}/status\` every
30 seconds for at most 20 minutes. ok is true when every required one concluded success (or skipped, neutral);
evidence names each with its conclusion. Change nothing.`)
  ok = record('required-checks', checks)
}
if (ok) {
  // The review workflow runs nested; a verdict other than pass fails the stage and nothing is posted.
  let review = null
  let error = ''
  try { review = await workflow('shopify-app-kit:review', { pr, lane: 'standard', repo, models }) } catch (e) { error = String((e && e.message) || e) }
  if (review && review.result === 'pass' && review.comment) {
    ok = record('review', await run('review', 'Gate', `Post the text below verbatim as one conversation comment on pull request ${pr} in ${repo}: write it to a
file, then \`gh api repos/${repo}/issues/${pr}/comments -F body=@<file>\`. Change nothing else. ok is true when the comment
was created and its first line starts with "${REVIEW_MARKER}"; evidence is "review pass; marker posted" or the error.

${review.comment}`))
  } else {
    ok = record('review', { ok: false, evidence: review ? `review returned ${review.result}: ${(review.findings || []).length} findings` : `the review workflow returned nothing${error ? `: ${error}` : ''}` })
  }
}
if (ok) {
  const check = await run('pr-check', 'Gate', `pr-check skips a draft, so mark pull request ${pr} in ${repo} ready for review:
\`gh api -X POST repos/${repo}/pulls/${pr}/ccr/ready_for_review\`. Never merge it. Then read
\`gh api repos/${repo}/commits/${sha}/status\` every 30 seconds for at most 10 minutes until the ${PR_CHECK} context is there.
ok is true when its state is success; evidence is its state and description.`)
  ok = record('pr-check', check)
}

phase('Cleanup')
// Cleanup runs whatever failed: the PR closes, the branch is deleted once, the child session is archived.
const cleaned = await run('cleanup', 'Cleanup', `Clean up the canary in ${repo}. Never merge anything and never touch any other branch.
1. ${pr ? `Close pull request ${pr}: \`gh api -X PATCH repos/${repo}/pulls/${pr} -f state=closed\`.` : `If an open pull request has head ${branch}, close it the same way (\`gh api "repos/${repo}/pulls?head=${owner}:${branch}&state=open"\`); none is fine.`}
2. Delete the branch once: \`gh api -X DELETE repos/${repo}/git/refs/heads/${branch}\`. If that is refused (the proxy may refuse
   it) or the branch does not exist, say so in evidence, naming ${branch} for the maintainer to delete; do not try another way,
   and this alone does not make ok false.
3. ${session ? `Load archive_session with ToolSearch and archive session ${session}.` : 'No child session was created; nothing to archive.'}
ok is true when the PR is closed (or there was none) and the session is archived (or there was none).`)
record('cleanup', cleaned)

const passed = stages.every((s) => s.ok)
log(`${passed ? 'pass' : 'fail'}: ${stages.map((s) => `${s.stage} ${s.ok ? 'ok' : 'FAILED'}${s.seconds === null ? '' : ` ${s.seconds}s`}`).join(', ')}`)
return { ok: passed, stages, add }
