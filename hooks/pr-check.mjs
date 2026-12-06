#!/usr/bin/env node
// shopify-app-kit v0.23.3
// pr-check.mjs: the required check. Vendored by /shopify-app-kit:sync to .github/kit/pr-check.mjs and run by
// .github/workflows/kit-pr-check.yml from the default branch; it reads the PR, its linked issue, labels, reviews,
// comments and statuses over REST as data only, never runs PR code, and posts the commit status
// "shopify-app-kit/pr-check" on the PR head. Every failure line ends with its fix. Zero dependencies; node 20+.
//   Work PR (into branches.default): title <= 70 characters, body <= 200 words, `Verified:` and `Not run:` lines,
//   a linked issue (Closes/Fixes/Resolves/Refs #n) with Acceptance criteria and a lane (a lane:* label, else its
//   `### Lane` field) at or above the floor of review.guarded (lane:guarded) and review.ui (lane:ui) paths.
//   Release PR (promotion.from into promotion.to): <= 500 words, an opening `Verdict:` line naming the head commit,
//   `Not run:`, `Roll back:` and `Cannot be undone:`, and no live-run-owed PR in the range.
//   Any PR: no `hold` label on it or its issue; a lane other than trivial needs the status MARKER at success on the
//   head (the review workflow writes it); lane:ui needs the maintainer's yes (an APPROVED review or a comment starting
//   "yes"); lane:guarded and release need a comment `ok <first 7 of head sha>`. Only a review.approvers login counts,
//   and only on a message no app posted and with no Claude Code footer. Dependabot skips the text, issue and lane rules.
//   PR_CHECK_RECORDED=<file.json> answers every GET from that file ({ "<path>": response }) and prints the POST.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const CONTEXT = 'shopify-app-kit/pr-check';
export const MARKER = 'shopify-app-kit/review';
const LANES = ['trivial', 'standard', 'complex', 'ui', 'guarded'];
const FOOTER = /Generated (?:by|with) \[Claude Code\]/i;
const CAP = 1000; // changed files read; a larger PR is held to the guarded floor
const text = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
const words = (s) => text(s).split(/\s+/).filter(Boolean).length;
const hasLine = (s, key) => new RegExp(`^${key}[ \\t]*\\S`, 'm').test(text(s));
const labels = (x) => (x?.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name));

// The body of an issue form's `### <name>` section, '' when absent or left as GitHub's "_No response_".
export function section(body, name) {
  const lines = text(body).split('\n');
  const i = lines.findIndex((l) => l.trim().toLowerCase() === `### ${name}`.toLowerCase());
  if (i < 0) return '';
  const rest = lines.slice(i + 1);
  const end = rest.findIndex((l) => /^#{1,3} /.test(l));
  const s = rest.slice(0, end < 0 ? undefined : end).join('\n').trim();
  return s === '_No response_' ? '' : s;
}

export function linkedIssue(body, repo) {
  const url = `https://github\\.com/${String(repo).replace(/[.\\]/g, '\\$&')}/issues/`;
  const m = new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)[ \\t]+(?:#|${url})(\\d+)\\b`, 'i').exec(text(body));
  return m ? Number(m[1]) : null;
}

// ** spans directories, * and ? stay in one segment; a plain path also covers what is under it.
export function globToRegExp(glob) {
  const g = String(glob).replace(/^\.\//, '').replace(/\/+$/, '');
  const re = g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (t) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[t]);
  return new RegExp(/[*?]/.test(g) ? `^${re}$` : `^${re}(?:/.*)?$`);
}

export const issueLane = (issue) => {
  const l = labels(issue).filter((n) => /^lane:/.test(n)).map((n) => n.slice(5));
  if (l.length) return l.length === 1 && LANES.includes(l[0]) ? l[0] : null;
  const f = section(issue?.body, 'Lane').split(/\s/)[0].toLowerCase().replace(/^lane:/, '');
  return LANES.includes(f) ? f : null;
};

// ctx: { manifest, pull (GET pulls/{n}), files (changed paths; null over CAP), issue (the linked issue or null),
// messages (PR reviews, PR comments, issue comments), marker (state of MARKER's latest status on the head, or null),
// owed (numbers of live-run-owed PRs merged in a release range) }. Returns { state, lane, errors }.
export function check({ manifest, pull, files = [], issue = null, messages = [], marker = null, owed = [] }) {
  const errors = []; const fail = (rule, fix) => errors.push(`${rule}; ${fix}`);
  const head = String(pull.head?.sha ?? ''); const short = head.slice(0, 7);
  const promo = manifest?.branches?.promotion; const review = manifest?.review ?? {};
  const release = Boolean(promo && pull.base?.ref === promo.to && pull.head?.ref === promo.from);
  if (!release && pull.base?.ref !== manifest?.branches?.default) return { state: 'success', lane: null, errors, skip: 'not a PR into branches.default or a promotion' };
  const bot = pull.user?.login === 'dependabot[bot]';
  const body = pull.body;
  let lane = release ? 'release' : null;

  if (labels(pull).includes('hold')) fail('the PR is labelled hold', 'a maintainer removes the label when it may merge');
  if (release) {
    const first = text(body).split('\n').find((l) => l.trim()) ?? '';
    const named = /^Verdict:[ \t]*\S/.test(first) && /\b[0-9a-f]{7,40}\b/.exec(first)?.[0];
    if (words(body) > 500) fail(`the release body is ${words(body)} words`, 'cut it to 500; link the PRs instead of restating them');
    if (!/^Verdict:[ \t]*\S/.test(first)) fail('the release body does not open with its verdict', 'make the first line `Verdict: go|go-with-notes|no-go at <head sha>: <reason>`');
    else if (!named || !head.startsWith(named)) fail(`the verdict names ${named || 'no commit'}, not the head ${short}`, `check the range at ${short} and name it in the Verdict line`);
    for (const k of ['Not run:', 'Roll back:', 'Cannot be undone:']) if (!hasLine(body, k)) fail(`the release body has no \`${k}\` line`, `add \`${k} <text>\` (the release PR template)`);
    for (const n of owed) fail(`#${n} in the range is labelled live-run-owed`, 'run it against the real store and remove the label, or leave it out of this release');
  } else if (!bot) {
    const title = String(pull.title ?? '');
    if (title.length > 70) fail(`the title is ${title.length} characters`, 'state the outcome in 70 or fewer');
    if (words(body) > 200) fail(`the body is ${words(body)} words`, 'cut it to 200: what changed and why, Verified, Not run, Surprises, the issue link');
    for (const k of ['Verified:', 'Not run:']) if (!hasLine(body, k)) fail(`the body has no \`${k}\` line`, `add \`${k} <text>\` (the PR template)`);
    if (!issue) fail('the body links no issue', 'add `Closes #<n>` naming the issue this PR works');
    else if (issue.pull_request) fail(`#${issue.number} is a pull request, not an issue`, 'link the issue this PR works');
    else {
      if (labels(issue).includes('hold')) fail(`issue #${issue.number} is labelled hold`, 'a maintainer removes the label when it may merge');
      if (!section(issue.body, 'Acceptance criteria')) fail(`issue #${issue.number} has no Acceptance criteria`, 'write them in its `### Acceptance criteria` section');
      lane = issueLane(issue);
      if (!lane) fail(`issue #${issue.number} has no lane`, 'give it one lane:* label (trivial, standard, complex, ui, guarded)');
    }
    const hit = (key) => files === null || files.some((f) => (review[key] ?? []).some((g) => globToRegExp(g).test(f)));
    const floor = hit('guarded') ? 'guarded' : hit('ui') ? 'ui' : null;
    if (lane && floor && LANES.indexOf(lane) < LANES.indexOf(floor)) {
      fail(`lane:${lane} is below the lane:${floor} floor of the review.${floor} paths it changes`, `relabel the issue lane:${floor} and follow that lane`);
    }
  }

  const approvers = (review.approvers ?? []).map((a) => String(a).toLowerCase());
  const counted = messages.filter((m) => approvers.includes(String(m?.user?.login).toLowerCase()) && m.performed_via_github_app == null && !FOOTER.test(m.body ?? ''));
  const who = approvers.length ? `a review.approvers login (${approvers.join(', ')})` : 'a login listed in review.approvers (the list is empty)';
  if (lane && !['trivial', 'release'].includes(lane) && marker !== 'success') fail(`lane:${lane} has no passing review at ${short}`, `run the review workflow on the head; it sets the ${MARKER} status`);
  if (lane === 'ui' && !counted.some((m) => m.state === 'APPROVED' || /^yes\b/i.test(text(m.body).trim()))) fail('lane:ui has no yes from the maintainer', `${who} approves the PR or comments "yes" after seeing the screens and copy`);
  if (['guarded', 'release'].includes(lane) && !counted.some((m) => new RegExp(`^ok ${short}(?![0-9a-f])`, 'mi').test(text(m.body)))) {
    fail(`${lane === 'release' ? 'the release' : 'lane:guarded'} has no \`ok ${short}\``, `${who} comments \`ok ${short}\` after reading the head; a push needs a new one`);
  }
  return { state: errors.length ? 'failure' : 'success', lane, errors };
}

export const description = (res) => String(res.skip ? `not checked: ${res.skip}` : res.errors.length ? `${res.errors.length} to fix: ${res.errors[0]}`
  : `${res.lane ? `${res.lane === 'release' ? 'release' : `lane:${res.lane}`} ` : ''}passes`).replace(/[^\x20-\x7e]/g, ' ').slice(0, 140);

// ------------------------------------------------------------------------------------------------------------ CLI
async function main() {
  const env = process.env; const repo = env.GITHUB_REPOSITORY;
  const rec = env.PR_CHECK_RECORDED ? JSON.parse(fs.readFileSync(env.PR_CHECK_RECORDED, 'utf8')) : null;
  const call = async (path, post) => {
    if (rec && post) { console.log(`POST ${path} ${JSON.stringify(post)}`); return null; }
    if (rec) { if (!(path in rec)) throw new Error(`no recorded response for ${path}`); return rec[path]; }
    const r = await fetch(`${env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}${path}`, { method: post ? 'POST' : 'GET', body: post && JSON.stringify(post),
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'shopify-app-kit-pr-check' } });
    if (!r.ok) throw new Error(`${post ? 'POST' : 'GET'} ${path}: HTTP ${r.status}`);
    return r.json();
  };
  const pages = async (path) => { const all = []; for (let p = 1; p <= CAP / 100; p++) { const b = await call(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${p}`); all.push(...b); if (b.length < 100) break; } return all; };
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const n = event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : null);
  if (!Number.isInteger(n)) { console.log('not a pull request; nothing to check'); return 0; }
  const pull = await call(`/pulls/${n}`); // always live: a re-run reuses an old payload
  const post = (state, desc) => call(`/statuses/${pull.head.sha}`, { state, context: CONTEXT, description: desc,
    target_url: `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` });
  if (pull.draft) { console.log('draft PR; checked when it is marked ready for review'); return 0; }
  try {
    const manifest = JSON.parse(fs.readFileSync('.claude/shopify-app.json', 'utf8'));
    const num = linkedIssue(pull.body, repo);
    const issue = num ? await call(`/issues/${num}`).catch(() => null) : null;
    const files = pull.changed_files > CAP ? null : (await pages(`/pulls/${n}/files`)).flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
    const messages = [...await pages(`/pulls/${n}/reviews`), ...await pages(`/issues/${n}/comments`), ...(issue ? await pages(`/issues/${num}/comments`) : [])];
    const marker = (await call(`/commits/${pull.head.sha}/statuses?per_page=100`)).find((s) => s.context === MARKER)?.state ?? null;
    let owed = [];
    const promo = manifest.branches?.promotion;
    if (promo && pull.base.ref === promo.to && pull.head.ref === promo.from) { // GET compare lists at most 250 commits
      const range = new Set((await call(`/compare/${pull.base.sha}...${pull.head.sha}`)).commits.map((c) => c.sha));
      for (const i of (await pages('/issues?labels=live-run-owed&state=all')).filter((i) => i.pull_request)) {
        const p = await call(`/pulls/${i.number}`);
        if (range.has(p.merge_commit_sha) || range.has(p.head?.sha)) owed.push(i.number);
      }
    }
    const res = check({ manifest, pull, files, issue, messages, marker, owed });
    for (const e of res.errors) console.log(`::error::${e}`);
    console.log(description(res));
    await post(res.state, description(res));
    return res.state === 'failure' ? 1 : 0;
  } catch (e) { await post('error', `pr-check did not finish; re-run it (${e.message})`.slice(0, 140)); throw e; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().then((code) => process.exit(code), (e) => { console.log(`::error::pr-check failed: ${String(e.message).replace(/[\r\n%]/g, ' ')}`); process.exit(1); });
}
