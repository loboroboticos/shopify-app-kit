#!/usr/bin/env node
// shopify-app-kit v0.23.17
// next.mjs: what a dispatcher session can start, what waits on the maintainer, and a release range's rework. Reads
// GitHub through REST only (`gh api`), writes nothing. Zero dependencies; node 20+. Vendored by /shopify-app-kit:sync
// to .github/kit/next.mjs, beside pr-check.mjs and preflight.mjs, whose issue-section, lane and approval parsing it imports.
//   node next.mjs [--repo <owner/name>]            ready issues, then every other open issue with its first reason
//   node next.mjs --owner                          what waits on the maintainer
//   node next.mjs rework <base>..<head> [--baseline <file.json>]
// Ready: one lane:* label, an Acceptance criteria section, no open issue under Blocked by, no hold label, no open PR
// naming it, no Touches line whose literal prefix (up to its first glob character) starts a file an open PR changes, and
// `preflight.mjs --can <work type>` exits 0. The
// work type is the issue's `code only`, `agent:*` or `human:*` label, else its Required capabilities field; any other
// value is a reason and never a preflight argument.
// --owner: `human:*` issues (label or Required capabilities field), lane:ui issues with no "Owner has seen it" link, and open lane:guarded or release PRs with
// no `ok <head sha>` comment pr-check would count (it is pr-check's own predicate); a PR whose issue or comments cannot be
// read, or whose body has other than one closing link, is listed with that reason. It needs a readable manifest.
// rework: for the PRs merged in the range, review rounds (changes-requested reviews plus kit-review markers that are
// not a pass), reverts, fix-the-fix PRs (a fix or follow-up title naming another PR of the range), issues reopened
// inside the range's commit dates,
// and words per thread; each beside the baseline file's roundsPerPr, reverts, fixTheFix, reopened, wordsPerThread.
//   NEXT_RECORDED=<file.json> answers every GET from that file ({ "<path>": response }); NEXT_PREFLIGHT=<file> names the
//   preflight script to run in place of the one beside this file.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const beside = (name) => [path.join(here, name), path.join(here, '..', 'hooks', name)].find((f) => fs.existsSync(f));
const { section, issueLane, issueLinks, links, maxLane, seenLink, okAt, MARKER } = await import(pathToFileURL(beside('pr-check.mjs')).href);

const names = (x) => (x?.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name));
const words = (s) => String(s ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\s+/).filter(Boolean).length;
const firstLine = (s) => String(s ?? '').replace(/\r\n/g, '\n').split('\n')[0].trim();
const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, ' ');
// Same-repository issue or PR numbers named in text: `#N` or a link into repo; a link into another repository is not.
const refs = (s, repo) => [...String(s ?? '').matchAll(new RegExp(`(?<![\\w/])#(\\d+)\\b|https://github\\.com/${repo.replace(/[.\\]/g, '\\$&')}/(?:issues|pull)/(\\d+)\\b`, 'g'))].map((m) => Number(m[1] ?? m[2]));
const human = (i) => [...names(i), section(i.body, 'Required capabilities').split('\n')[0].trim()].find((n) => /^human:/.test(n));
// A Touches line as its literal prefix (up to the first glob character), or null when it is not a path. Every pattern
// here is fixed and anchored; none is built from the text.
export function prefix(line) {
  const c = line.trim().replace(/^(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, '').replace(/^(["'`])(.*)\1$/, '$2').replace(/^(?:\.\/)+/, '');
  return /^[\w@.\-/*?{}[\],!]+$/.test(c) && !/^\/|\/\/|(?:^|\/)\.\.(?:\/|$)/.test(c) ? c.split(/[*?{}[\],!]/)[0] : null;
}
const workType = (issue) => names(issue).find((n) => n === 'code only' || /^(agent|human):/.test(n)) ?? (section(issue.body, 'Required capabilities').split('\n')[0].trim() || null);

// First reason this open issue cannot start now, or null. data: { repo, issues (open, no PRs), pulls: [{ pull, files, error }]
// (files null with the error when they could not be read) }; can(workType) is preflight's exit code, null when it cannot run.
export function reason(issue, { repo, issues, pulls }, can) {
  if (human(issue)) return 'waits on the maintainer (human:* work)';
  if (!issueLane(issue)) return 'no single lane: give it one lane:* label (or a valid Lane field)';
  if (!section(issue.body, 'Acceptance criteria')) return 'no Acceptance criteria section';
  const open = new Set(issues.map((i) => i.number));
  const blocker = refs(section(issue.body, 'Blocked by'), repo).find((n) => open.has(n) && n !== issue.number);
  if (blocker) return `blocked by open issue #${blocker}`;
  if (names(issue).includes('hold')) return 'labelled hold';
  const naming = pulls.find(({ pull }) => refs(pull.body, repo).includes(issue.number) || Number(/^claude\/(\d+)-/.exec(pull.head?.ref ?? '')?.[1]) === issue.number);
  if (naming) return `open PR #${naming.pull.number} names it`;
  const prefixes = section(issue.body, 'Touches').split('\n').filter((l) => l.trim()).map(prefix);
  if (prefixes.includes(null)) return 'a Touches line is not a path; write one path or glob per line';
  for (const { pull, files, error } of pulls) {
    if (prefixes.length && !files) return `cannot check Touches: the files of open PR #${pull.number} could not be read (${error})`;
    const f = (files ?? []).find((x) => prefixes.some((pre) => x.startsWith(pre) || x === pre.replace(/\/$/, '')));
    if (f) return `Touches overlaps ${f}, changed by open PR #${pull.number}`;
  }
  const type = workType(issue);
  if (!type) return 'no work type: add a code only, agent:* or human:* label, or a Required capabilities field';
  if (!/^(code only|(agent|human):[A-Za-z0-9-]+)$/.test(type)) return 'the work type is not `code only`, `agent:<name>` or `human:<name>`';
  const code = can(type);
  return code === 0 ? null : code === null ? 'preflight.mjs is not beside next.mjs' : `preflight --can "${type}" exits ${code}`;
}

// What waits on the maintainer: [{ kind, number, why }]. comments: { <pr number>: conversation comments }.
export function owner(data, repo, review, comments) {
  const out = [];
  for (const i of data.issues) {
    const h = human(i);
    if (h) out.push({ kind: 'issue', number: i.number, why: `${h} work` });
    else if (issueLane(i) === 'ui' && !seenLink(i, repo)) out.push({ kind: 'issue', number: i.number, why: 'lane:ui with no "Owner has seen it" link' });
  }
  for (const { pull, lane, problem } of data.pulls) {
    if (!pull.draft && problem) out.push({ kind: 'PR', number: pull.number, why: problem });
    else if (!pull.draft && ['guarded', 'release'].includes(lane) && !(comments[pull.number] ?? []).some((c) => okAt(review, pull.head.sha, c))) {
      out.push({ kind: 'PR', number: pull.number, why: `${lane} PR awaiting \`ok ${pull.head.sha.slice(0, 12)}\`` });
    }
  }
  return out;
}

// Rework for PRs [{ pull, reviews, comments (conversation), threads (review comments), commits }]; reopened is the
// number of issues reopened in the range.
export function rework(prs, reopened, repo) {
  const inRange = new Set(prs.map((p) => p.pull.number));
  const rows = prs.map(({ pull, reviews = [], comments = [], threads = [], commits = [] }) => {
    const marks = comments.map((c) => MARKER.exec(firstLine(c.body))).filter((m) => m && m[2] !== 'pass').length;
    const revert = /^revert\b/i.test(pull.title) || commits.some((c) => /This reverts commit/.test(c.commit?.message ?? ''));
    const roots = threads.filter((t) => !t.in_reply_to_id);
    const named = refs(`${pull.title}\n${pull.body}`, repo).some((n) => n !== pull.number && inRange.has(n));
    return { number: pull.number, rounds: reviews.filter((r) => r.state === 'CHANGES_REQUESTED').length + marks, revert, fixFix: !revert && named && /\b(fix|follow-?up)/i.test(pull.title),
      words: [...comments, ...threads].reduce((a, c) => a + words(c.body), 0), threads: comments.length + roots.length };
  });
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  return { rows, total: { roundsPerPr: rows.length ? +(sum('rounds') / rows.length).toFixed(2) : 0, reverts: rows.filter((r) => r.revert).length,
    fixTheFix: rows.filter((r) => r.fixFix).length, reopened, wordsPerThread: sum('threads') ? +(sum('words') / sum('threads')).toFixed(1) : 0 } };
}

export function render({ rows, total }, baseline = {}) {
  const lines = rows.map((r) => `PR ${r.number}: ${r.rounds} review rounds${r.revert ? ', revert' : ''}${r.fixFix ? ', fix-the-fix' : ''}, ${r.threads ? (r.words / r.threads).toFixed(1) : 0} words per thread`);
  const beside = (k) => `${total[k]} (${k in baseline ? `baseline ${baseline[k]}` : 'no baseline'})`;
  return [...lines, `${rows.length} PRs merged in the range`, `review rounds per PR: ${beside('roundsPerPr')}`, `reverts: ${beside('reverts')}`,
    `fix-the-fix PRs: ${beside('fixTheFix')}`, `reopened issues: ${beside('reopened')}`, `words per thread: ${beside('wordsPerThread')}`].join('\n');
}

// ------------------------------------------------------------------------------------------------------------ CLI
const USAGE = 'usage: next.mjs [--owner] [--repo <owner/name>] | rework <base>..<head> [--baseline <file>]';
async function main(argv) {
  const o = { owner: false, repo: process.env.GITHUB_REPOSITORY ?? '', baseline: '', range: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--owner') o.owner = true; else if (a === '--repo' && argv[i + 1]) o.repo = argv[++i]; else if (a === '--baseline' && argv[i + 1]) o.baseline = argv[++i];
    else if (a === 'rework' && argv[i + 1]) o.range = argv[++i];
    else { console.error(`next: unknown argument ${a}\n${USAGE}`); return 2; }
  }
  const m = /^(.+?)\.\.([^.].*)$/.exec(o.range);
  if (o.range && !m) { console.error('next: the range is <base>..<head>'); return 2; }
  o.repo ||= /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/.exec(spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout ?? '')?.[1] ?? '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo)) { console.error(`next: no repository; pass --repo <owner/name> or set GITHUB_REPOSITORY\n${USAGE}`); return 2; }
  const rec = process.env.NEXT_RECORDED ? JSON.parse(fs.readFileSync(process.env.NEXT_RECORDED, 'utf8')) : null;
  const call = (p) => {
    if (rec) { if (!(p in rec)) throw new Error(`GET ${p}: no recorded response`); return rec[p]; }
    const r = spawnSync('gh', ['api', '-X', 'GET', `repos/${o.repo}${p}`], { encoding: 'utf8', maxBuffer: 64 << 20 });
    if (r.status !== 0) throw new Error(`gh api GET ${p}: ${(r.stderr || r.error?.message || '').trim().slice(0, 200)}`);
    return JSON.parse(r.stdout);
  };
  // Up to 1,000 items; a full last page is an error, not a short list.
  const pages = (p) => { const all = []; for (let n = 1; ; n++) { const b = call(`${p}${p.includes('?') ? '&' : '?'}per_page=100&page=${n}`); all.push(...b); if (b.length < 100) return all; if (n === 10) throw new Error(`${p}: more than 1,000 items`); } };
  const url = (n, kind = 'issues') => `https://github.com/${o.repo}/${kind}/${n}`;
  const out = (lines) => console.log([lines].flat().map(ascii).join('\n')); // each line cleaned alone, so no text can start a new one
  const softly = (f, fallback) => { try { return f(); } catch (e) { return typeof fallback === 'function' ? fallback(e) : fallback; } };

  if (o.range) {
    const baseline = softly(() => JSON.parse(fs.readFileSync(o.baseline, 'utf8')), {});
    const ref = (r) => encodeURIComponent(r);
    const first = call(`/compare/${ref(m[1])}...${ref(m[2])}?per_page=100&page=1`);
    const commits = [...first.commits];
    for (let n = 2; commits.length < first.total_commits && n <= 30; n++) commits.push(...call(`/compare/${ref(m[1])}...${ref(m[2])}?per_page=100&page=${n}`).commits);
    if (commits.length < first.total_commits) throw new Error(`the range has ${first.total_commits} commits; only ${commits.length} could be read`);
    const seen = new Map();
    for (const c of commits) for (const p of call(`/commits/${c.sha}/pulls`)) if (p.merged_at && !seen.has(p.number)) seen.set(p.number, p);
    const prs = []; const skipped = [];
    for (const p of seen.values()) {
      try { prs.push({ pull: call(`/pulls/${p.number}`), reviews: pages(`/pulls/${p.number}/reviews`), comments: pages(`/issues/${p.number}/comments`), threads: pages(`/pulls/${p.number}/comments`), commits: pages(`/pulls/${p.number}/commits`) }); }
      catch (e) { skipped.push(`PR ${url(p.number, 'pull')} skipped: ${e.message}`); }
    }
    const [from, to] = [commits[0], commits[commits.length - 1]].map((c) => c?.commit?.committer?.date ?? '');
    const reopened = new Set();
    for (const { pull } of prs) {
      const links = issueLinks(pull.body, o.repo);
      if (links.length === 1) softly(() => pages(`/issues/${links[0]}/events`).some((e) => e.event === 'reopened' && e.created_at >= from && e.created_at <= to) && reopened.add(links[0]), null);
    }
    out([...render(rework(prs, reopened.size, o.repo), baseline).split('\n'), ...skipped]);
    return 0;
  }

  let manifest = {};
  if (o.owner) { try { manifest = JSON.parse(fs.readFileSync('.claude/shopify-app.json', 'utf8')); } catch (e) { console.error(`next: cannot read .claude/shopify-app.json (run from the repository root): ${e.message}`); return 2; } }
  const issues = pages('/issues?state=open').filter((i) => !i.pull_request);
  const pulls = pages('/pulls?state=open').map((pull) => ({ pull, lane: null, ...softly(() => ({ files: pages(`/pulls/${pull.number}/files`).flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)) }), (e) => ({ files: null, error: e.message })) }));
  const data = { repo: o.repo, issues, pulls };
  if (o.owner) {
    const comments = {}; const promo = manifest.branches?.promotion;
    for (const p of pulls) {
      try {
        if (promo && p.pull.head.ref === promo.from && p.pull.base.ref === promo.to) p.lane = 'release';
        else {
          const linked = links(p.pull.body, o.repo); let at; // pr-check's reading: one link, or a batch of up to five, the highest lane
          if (!linked.length || linked.length > 5) { p.problem = `${linked.length} closing links in the body; pr-check needs one to five, so its lane is unknown`; continue; }
          try { p.lane = maxLane(linked.map((k) => issueLane(issues.find((i) => i.number === k) ?? call(`/issues/${(at = k)}`)))); } catch (e) { p.problem = `its issue #${at} cannot be read (${e.message})`; continue; }
        }
        if (['guarded', 'release'].includes(p.lane)) comments[p.pull.number] = pages(`/issues/${p.pull.number}/comments`);
      } catch (e) { p.problem = `its comments cannot be read (${e.message})`; }
    }
    const waits = owner(data, o.repo, manifest.review ?? {}, comments);
    out(waits.length ? waits.map((x) => `${x.kind} ${url(x.number, x.kind === 'PR' ? 'pull' : 'issues')}: ${x.why}`) : 'nothing waits on the maintainer');
    return 0;
  }
  const pre = process.env.NEXT_PREFLIGHT ?? beside('preflight.mjs');
  const can = (type) => (pre ? spawnSync(process.execPath, [pre, '--can', type], { encoding: 'utf8' }).status ?? 2 : null);
  const lines = issues.map((i) => ({ i, why: softly(() => reason(i, data, can), (e) => `could not be read: ${e.message}`) }));
  const ready = lines.filter((l) => !l.why);
  out([...(ready.length ? ready.map((l) => `ready ${url(l.i.number)} ${l.i.title}`) : ['no issue is ready']), ...lines.filter((x) => x.why).map((l) => `not ready ${url(l.i.number)}: ${l.why}`)]);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`next: ${e.message}`); process.exitCode = 1; });
}
