#!/usr/bin/env node
// shopify-app-kit v0.23.19
// pr-check.mjs: the required check. Vendored by /shopify-app-kit:sync to .github/kit/pr-check.mjs and run by
// .github/workflows/kit-pr-check.yml from the default branch; it reads the PR, its linked issue, labels, commits and
// conversation comments over REST as data only, never runs PR code, and posts the commit status
// "shopify-app-kit/pr-check" on the PR head. Every failure line ends with its fix. Zero dependencies; node 20+.
//   Work PR (into branches.default): title <= 70 characters, body <= 200 words, `Verified:` and `Not run:` lines and
//   one `Closes #N` (or any keyword GitHub closes on) or `Part of #N`, or a batch of two to five closing links, each
//   outside a code fence; each issue has Acceptance criteria and a lane (one lane:* label, else its `### Lane` field).
//   The lane, a batch's highest, is at or above the floor of the review.ui and review.guarded paths, each less its
//   *Except globs (and always ALWAYS); a batch takes only trivial and standard issues and no floor path.
//   Release PR (any branch into promotion.to): <= 500 words, an opening `Verdict:` line naming the head commit,
//   `Not run:`, `Roll back:` and `Cannot be undone:`, no live-run-owed PR in the range, a range small enough to read.
//   Any PR: no `hold` label on it or its issue; a lane other than trivial needs the latest MARKER comment at the head
//   to say verdict=pass; lane:ui needs the maintainer's yes: the comment the issue's "Owner has seen it" field links,
//   on that issue or this PR, whose first word is `yes`; lane:guarded and release need his comment whose first line
//   is `ok <12 or more hex of the head sha>`. Signals come from conversation comments only, never reviews; the yes and
//   the ok count only from a review.approvers login, with performed_via_github_app null, never edited, and no Claude
//   Code footer. Dependabot skips the text, issue and lane rules when it authored the PR and every commit, each one
//   verified by GitHub. A PR into any other base gets no status. Any API error posts a failure with the reason.
// Limits: require the status with GitHub Actions as its source. Any session can write the pass marker, and a PR that
// adds or edits a workflow could post this status from Actions, so the check binds mistakes and sessions that follow
// instructions, not a hostile one.
//   PR_CHECK_RECORDED=<file.json> answers every GET from that file ({ "<path>": response }) and prints the POST.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const CONTEXT = 'shopify-app-kit/pr-check';
export const MARKER = /^<!-- kit-review v2 sha=([0-9a-f]{40}) mode=\S+ verdict=(pass|fix|stop) open=\S* -->$/;
const LANES = ['trivial', 'standard', 'complex', 'ui', 'guarded'];
const FOOTER = /Generated (?:by|with) \[Claude Code\]/i;
const BOT = 'dependabot[bot]';
// Guarded whatever the manifest says (any case): the manifest names the approvers and paths; the rest is this check.
const ALWAYS = ['.claude/shopify-app.json', '.github/kit', '.github/workflows/kit-pr-check.yml'];
const CAP = 1000; // changed files and comments read; a PR with more files is held to the guarded floor
const RANGE = 250; // commits GET compare lists
const BATCH = 5; // issues one PR may close
const text = (s) => { const t = String(s ?? '').replace(/\r\n/g, '\n'); let o = ''; let i = 0; let j; let e; // no HTML comments, linear
  while ((j = t.indexOf('<!--', i)) >= 0 && (e = t.indexOf('-->', j + 4)) >= 0) { o += t.slice(i, j); i = e + 3; } return o + t.slice(i); };
// Text outside fenced code blocks (``` or ~~~); an unclosed fence runs to the end.
const prose = (s) => { let f = false; return text(s).split('\n').filter((l) => (/^ {0,3}(```|~~~)/.test(l) ? (f = !f, false) : !f)).join('\n'); };
const words = (s) => text(s).split(/\s+/).filter(Boolean).length;
const hasLine = (s, key) => new RegExp(`^${key}[ \\t]*\\S`, 'm').test(prose(s));
const firstLine = (s) => String(s ?? '').replace(/\r\n/g, '\n').split('\n')[0].trim();
const labels = (x) => (x?.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name));
const esc = (repo) => String(repo).replace(/[.\\]/g, '\\$&'); // owner/name from GITHUB_REPOSITORY, never PR text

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

// Every link outside a code fence: a keyword GitHub closes on (close, fix, resolve and their forms) or `Part of`, an
// optional colon, then #N, owner/repo#N or a same-repo http(s) or www issue URL; kind CLOSE keeps the closing ones.
const CLOSE = 'close[sd]?|fix(?:e[sd])?|resolve[sd]?'; // links: the distinct numbers
export const issueLinks = (body, repo, kind = `${CLOSE}|part of`) => [...prose(body).matchAll(new RegExp(`\\b(?:${kind}):?[ \\t]+(?:#|${esc(repo)}#|(?:https?://(?:www\\.)?|www\\.)github\\.com/${esc(repo)}/issues/)(\\d+)\\b`, 'gi'))].map((m) => Number(m[1]));
export const links = (body, repo) => [...new Set(issueLinks(body, repo))];
export const maxLane = (ls) => (ls.length && ls.every(Boolean) ? ls.reduce((a, b) => (LANES.indexOf(a) < LANES.indexOf(b) ? b : a)) : null);

// The rules: 'release' (into a promotion.to other than default), 'bot' (Dependabot authored it and every verified commit), 'work', or null.
export const kind = (manifest, pull, commits) => { const to = manifest?.branches?.promotion?.to;
  if (to && to !== manifest?.branches?.default && pull.base?.ref === to) return 'release';
  if (pull.base?.ref !== manifest?.branches?.default) return null;
  return pull.user?.login === BOT && commits.length > 0 && commits.every((c) => c.author?.login === BOT && c.commit?.verification?.verified === true) ? 'bot' : 'work'; };

// The comment id the issue's "Owner has seen it" field links, or null.
export const seenLink = (issue, repo) => Number(new RegExp(`https://github\\.com/${esc(repo)}/(?:issues|pull)/\\d+#issuecomment-(\\d+)`).exec(section(issue?.body, 'Owner has seen it'))?.[1]) || null;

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

// A comment that counts as the maintainer's (a review.approvers login, not via an app, unedited, no Claude Code footer),
// and one whose first line is `ok <12 or more hex of head>`.
export const approves = (review, c) => Boolean(c) && (review?.approvers ?? []).some((a) => String(a).toLowerCase() === String(c.user?.login).toLowerCase())
  && c.performed_via_github_app == null && c.updated_at === c.created_at && !FOOTER.test(c.body ?? '');
export const okAt = (review, head, c) => approves(review, c) && head.startsWith(/^ok ([0-9a-f]{12,40})$/.exec(firstLine(c.body))?.[1] ?? '-');

// ctx: { manifest, repo 'owner/name', pull (GET pulls/{n}), commits (GET pulls/{n}/commits), files (changed paths;
// null over CAP), issues (GET issues/{n} for each of links(), in order; issue alone stands for one), comments (the
// PR's conversation comments, oldest first), seen (the comment the issue's "Owner has seen it" field links, or null),
// owed (live-run-owed PRs merged in a release range), rangeTotal (commits in a release range) }. Returns { state, lane, errors }.
export function check({ manifest, repo, pull, commits = [], files = [], issue = null, issues = [issue], comments = [], seen = null, owed = [], rangeTotal = 0 }) {
  const errors = []; const fail = (rule, fix) => errors.push(`${rule}; ${fix}`);
  const head = String(pull.head?.sha ?? ''); const short = head.slice(0, 7); const ok = `\`ok ${head.slice(0, 12)}\``;
  const review = manifest?.review ?? {}; const k = kind(manifest, pull, commits); const release = k === 'release'; const bot = k === 'bot';
  if (!k) return { state: 'success', lane: null, errors, skip: 'not a PR into branches.default or a promotion' };
  const body = pull.body;
  let lane = release ? 'release' : null;

  if (labels(pull).includes('hold')) fail('the PR is labelled hold', 'a maintainer removes the label when it may merge');
  if (release) {
    const first = text(body).split('\n').find((l) => l.trim()) ?? '';
    const named = /^Verdict:[ \t]*\S/.test(first) && /\b[0-9a-f]{7,40}\b/.exec(first)?.[0];
    if (words(body) > 500) fail(`the release body is ${words(body)} words`, 'cut it to 500; link the PRs instead of restating them');
    if (!/^Verdict:[ \t]*\S/.test(first)) fail('the release body does not open with its verdict', 'make the first line `Verdict: go|go-with-notes|no-go at <head sha>: <reason>`');
    else if (!named || !head.startsWith(named)) fail(`the verdict names ${named || 'no commit'}, not the head ${short}`, `check the range at ${short} and name it in the Verdict line`);
    for (const k of ['Not run:', 'Roll back:', 'Cannot be undone:']) if (!hasLine(body, k)) fail(`the release body has no \`${k}\` line`, `add \`${k} <text>\` outside a code fence (the release PR template)`);
    if (rangeTotal > RANGE) fail(`the range is too large to verify (${rangeTotal} commits; the check reads ${RANGE})`, 'promote in smaller steps');
    for (const n of owed) fail(`#${n} in the range is labelled live-run-owed`, 'run it against the real store and remove the label, or leave it out of this release');
  } else if (!bot) {
    const title = String(pull.title ?? '');
    if (title.length > 70) fail(`the title is ${title.length} characters`, 'state the outcome in 70 or fewer');
    if (words(body) > 200) fail(`the body is ${words(body)} words`, 'cut it to 200: what changed and why, Verified, Not run, Surprises, the issue link');
    for (const k of ['Verified:', 'Not run:']) if (!hasLine(body, k)) fail(`the body has no \`${k}\` line`, `add \`${k} <text>\` outside a code fence (the PR template)`);
    const ids = links(body, repo); const all = issueLinks(body, repo); const many = ids.length > 1;
    if (!ids.length || (all.length > 1 && issueLinks(body, repo, CLOSE).length < all.length)) {
      fail(`the body has ${all.length} issue links`, 'keep exactly one `Closes #<n>` or `Part of #<n>`, or two to five `Closes #<n>` lines, outside a code fence');
    } else if (ids.length > BATCH) fail(`the body links ${ids.length} issues`, `split it into PRs of at most ${BATCH} \`Closes #<n>\` lines`);
    else {
      const lanes = ids.map((n, i) => {
        const it = issues[i];
        if (!it || it.pull_request) { fail(`#${n} is not an issue`, 'link the issue this PR works'); return null; }
        if (labels(it).includes('hold')) fail(`issue #${it.number} is labelled hold`, 'a maintainer removes the label when it may merge');
        if (!section(it.body, 'Acceptance criteria')) fail(`issue #${it.number} has no Acceptance criteria`, 'write them in its `### Acceptance criteria` section');
        const l = issueLane(it);
        if (!l) fail(`issue #${it.number} has no lane`, 'give it one lane:* label (trivial, standard, complex, ui, guarded)');
        else if (many && LANES.indexOf(l) > 1) { fail(`issue #${it.number} is lane:${l}, which cannot share a PR`, `split #${it.number} into its own PR`); return null; }
        return l;
      });
      lane = maxLane(lanes);
    }
    const match = (key, f) => (review[key] ?? []).some((g) => globToRegExp(g).test(f));
    const always = files === null || files.some((f) => ALWAYS.some((g) => new RegExp(globToRegExp(g).source, 'i').test(f)));
    const hit = (key) => files === null || files.some((f) => match(key, f) && !match(`${key}Except`, f)); // over CAP, no exception
    const floor = always || hit('guarded') ? 'guarded' : hit('ui') ? 'ui' : null;
    const what = floor === 'guarded' ? `the review.guarded paths (less review.guardedExcept) or the always-guarded ${ALWAYS.join(', ')}` : 'the review.ui paths (less review.uiExcept)';
    if (many && floor) fail(`the batch changes files at the lane:${floor} floor, ${what}`, 'split those files and their issue into their own PR');
    else if (lane && floor && LANES.indexOf(lane) < LANES.indexOf(floor)) fail(`lane:${lane} is below the lane:${floor} floor of ${what} it changes`, `relabel the issue lane:${floor} and follow that lane`);
  }

  const approvers = (review.approvers ?? []).map((a) => String(a).toLowerCase());
  const counts = (c) => approves(review, c);
  const who = approvers.length ? `a review.approvers login (${approvers.join(', ')})` : 'a login listed in review.approvers (the list is empty)';
  if (lane && !['trivial', 'release'].includes(lane)) {
    const mark = comments.map((c) => MARKER.exec(firstLine(c.body))).filter((m) => m && m[1] === head).pop();
    if (mark?.[2] !== 'pass') fail(`lane:${lane} has no kit-review marker with verdict=pass at ${short}${mark ? ` (verdict=${mark[2]})` : ''}`, 'run the review workflow on the head; it comments the marker');
  }
  // The yes sits on the UI issue or this PR, by the fetched comment's issue_url, never the link text; `yes` is its first word.
  const ui = issues.length === 1 ? issues[0] : null;
  const on = (c) => [ui?.number, pull.number].some((n) => String(c.issue_url).toLowerCase().endsWith(`/repos/${repo}/issues/${n}`.toLowerCase()));
  if (lane === 'ui' && !(ui && seenLink(ui, repo) && counts(seen) && on(seen) && /^yes(?:[\s.,!;:]|$)/i.test(firstLine(seen.body)))) {
    fail('lane:ui has no yes from the maintainer', `${who} comments on ${ui ? `issue #${ui.number}` : 'the one UI issue'} or this PR, after seeing the screens and copy, a new, unedited comment whose first line is \`yes\`, and the issue's "Owner has seen it" field links that comment; a comment on this PR or a push re-runs the check`);
  }
  if (['guarded', 'release'].includes(lane) && !comments.some((c) => okAt(review, head, c))) {
    fail(`${lane === 'release' ? 'the release' : 'lane:guarded'} has no ${ok}`, `${who} comments a new, unedited comment whose first line is ${ok}; a push needs a new one`);
  }
  return { state: errors.length ? 'failure' : 'success', lane, errors };
}

const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, ' ').slice(0, 140);
export const description = (res) => ascii(res.skip ? `not checked: ${res.skip}` : res.errors.length ? `${res.errors.length} to fix: ${res.errors[0]}`
  : `${res.lane ? `${res.lane === 'release' ? 'release' : `lane:${res.lane}`} ` : ''}passes`);

// ------------------------------------------------------------------------------------------------------------ CLI
async function main() {
  const env = process.env; const repo = env.GITHUB_REPOSITORY;
  const rec = env.PR_CHECK_RECORDED ? JSON.parse(fs.readFileSync(env.PR_CHECK_RECORDED, 'utf8')) : null;
  const call = async (path, post) => {
    if (rec && post) { console.log(`POST ${path} ${JSON.stringify(post)}`); return null; }
    if (rec) { if (!(path in rec)) throw new Error(`GET ${path}: no recorded response`); return rec[path]; }
    const r = await fetch(`${env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}${path}`, { method: post ? 'POST' : 'GET', body: post && JSON.stringify(post),
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'shopify-app-kit-pr-check' } });
    if (!r.ok) throw new Error(`${post ? 'POST' : 'GET'} ${path}: HTTP ${r.status}`);
    return r.json();
  };
  const pages = async (path) => { const all = []; for (let p = 1; p <= CAP / 100; p++) { const b = await call(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${p}`); all.push(...b); if (b.length < 100) break; } return all; };
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const n = event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : null);
  if (!Number.isInteger(n)) { console.log('not a pull request; nothing to check'); return 0; }
  let sha = event.pull_request?.head?.sha; // until the live PR is read; an issue_comment payload carries none
  const post = (state, desc) => call(`/statuses/${sha}`, { state, context: CONTEXT, description: ascii(desc),
    target_url: `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` });
  try {
    const pull = await call(`/pulls/${n}`); // always live: a re-run reuses an old payload
    sha = pull.head.sha;
    if (pull.draft) { console.log('draft PR; checked when it is marked ready for review'); return 0; }
    const manifest = JSON.parse(fs.readFileSync('.claude/shopify-app.json', 'utf8'));
    const commits = await pages(`/pulls/${n}/commits`); const k = kind(manifest, pull, commits);
    if (!k) { console.log('not into branches.default or promotion.to; no status'); return 0; }
    const ids = k === 'work' ? links(pull.body, repo) : []; // only where the issue rules apply
    const issues = ids.length <= BATCH ? await Promise.all(ids.map((i) => call(`/issues/${i}`))) : [];
    const issue = ids.length === 1 ? issues[0] : null; const seenId = seenLink(issue, repo);
    const files = pull.changed_files > CAP ? null : (await pages(`/pulls/${n}/files`)).flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
    const comments = await pages(`/issues/${n}/comments`);
    const seen = seenId ? await call(`/issues/comments/${seenId}`) : null;
    const owed = []; let rangeTotal = 0;
    if (k === 'release') {
      const cmp = await call(`/compare/${pull.base.sha}...${pull.head.sha}`);
      rangeTotal = cmp.total_commits;
      const range = new Set(cmp.commits.map((c) => c.sha));
      for (const i of (await pages('/issues?labels=live-run-owed&state=all')).filter((i) => i.pull_request)) {
        const p = await call(`/pulls/${i.number}`);
        if (range.has(p.merge_commit_sha) || range.has(p.head?.sha)) owed.push(i.number);
      }
    }
    const res = check({ manifest, repo, pull, commits, files, issue, issues, comments, seen, owed, rangeTotal });
    for (const e of res.errors) console.log(`::error::${e}`);
    console.log(description(res));
    await post(res.state, description(res));
    return res.state === 'failure' ? 1 : 0;
  } catch (e) {
    if (sha) await post('failure', `pr-check could not read the PR; re-run it: ${e.message}`);
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().then((code) => process.exit(code), (e) => { console.log(`::error::pr-check failed: ${String(e.message).replace(/[\r\n%]/g, ' ')}`); process.exit(1); });
}
