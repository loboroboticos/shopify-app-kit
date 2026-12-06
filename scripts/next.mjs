#!/usr/bin/env node
// shopify-app-kit v0.23.10
// next.mjs: what a dispatcher session can start, what waits on the maintainer, and a release range's rework. Reads
// GitHub through REST only (`gh api`), writes nothing. Zero dependencies; node 20+. Vendored by /shopify-app-kit:sync
// to .github/kit/next.mjs, beside pr-check.mjs and preflight.mjs, whose issue-section, lane and glob parsing it imports.
//   node next.mjs [--repo <owner/name>]            ready issues, then every other open issue with its first reason
//   node next.mjs --owner                          what waits on the maintainer
//   node next.mjs rework <base>..<head> [--baseline <file.json>]
// Ready: one lane:* label, an Acceptance criteria section, no open issue under Blocked by, no hold label, no open PR
// naming it, no Touches glob matching a file an open PR changes, and `preflight.mjs --can <work type>` exits 0. The
// work type is the issue's `code only`, `agent:*` or `human:*` label, else its Required capabilities field.
// --owner: `human:*` issues, lane:ui issues with no "Owner has seen it" link, and open lane:guarded or release PRs with
// no `ok <head sha>` comment from a review.approvers login.
// rework: for the PRs merged in the range, review rounds (changes-requested reviews plus kit-review markers that are
// not a pass), reverts, fix-the-fix PRs (a fix or follow-up title naming another PR of the range), issues reopened,
// and words per thread; each beside the baseline file's roundsPerPr, reverts, fixTheFix, reopened, wordsPerThread.
//   NEXT_RECORDED=<file.json> answers every GET from that file ({ "<path>": response }); NEXT_PREFLIGHT=<file> names the
//   preflight script to run in place of the one beside this file.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const beside = (name) => [path.join(here, name), path.join(here, '..', 'hooks', name)].find((f) => fs.existsSync(f));
const { section, issueLane, issueLinks, seenLink, globToRegExp, MARKER } = await import(pathToFileURL(beside('pr-check.mjs')).href);

const names = (x) => (x?.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name));
const words = (s) => String(s ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\s+/).filter(Boolean).length;
const nums = (s) => [...String(s ?? '').matchAll(/(?:#|\/(?:issues|pull)\/)(\d+)\b/g)].map((m) => Number(m[1]));
const workType = (issue) => names(issue).find((n) => n === 'code only' || /^(agent|human):/.test(n)) ?? (section(issue.body, 'Required capabilities').split('\n')[0].trim() || null);
const firstLine = (s) => String(s ?? '').replace(/\r\n/g, '\n').split('\n')[0].trim();

// First reason this open issue cannot start now, or null. data: { issues (open, no PRs), pulls: [{ pull, files }] };
// can(workType) is preflight's exit code.
export function reason(issue, { issues, pulls }, can) {
  const own = names(issue).filter((n) => /^lane:/.test(n));
  if (names(issue).some((n) => /^human:/.test(n))) return 'waits on the maintainer (human:* work)';
  if (own.length !== 1 || !issueLane(issue)) return `${own.length} lane:* labels; give it exactly one`;
  if (!section(issue.body, 'Acceptance criteria')) return 'no Acceptance criteria section';
  const open = new Set(issues.map((i) => i.number));
  const blocker = nums(section(issue.body, 'Blocked by')).find((n) => open.has(n) && n !== issue.number);
  if (blocker) return `blocked by open issue #${blocker}`;
  if (names(issue).includes('hold')) return 'labelled hold';
  const naming = pulls.find(({ pull }) => nums(pull.body).includes(issue.number) || Number(/^claude\/(\d+)-/.exec(pull.head?.ref ?? '')?.[1]) === issue.number);
  if (naming) return `open PR #${naming.pull.number} names it`;
  const globs = section(issue.body, 'Touches').split('\n').map((l) => l.trim()).filter(Boolean);
  for (const { pull, files } of pulls) {
    const f = files.find((x) => globs.some((g) => globToRegExp(g).test(x)));
    if (f) return `Touches overlaps ${f}, changed by open PR #${pull.number}`;
  }
  const type = workType(issue);
  const code = type ? can(type) : 0;
  return code === 0 ? null : `preflight --can "${type}" exits ${code}`;
}

// What waits on the maintainer: [{ kind, number, why }].
export function owner(data, repo, approvers, comments) {
  const out = [];
  for (const i of data.issues) {
    if (names(i).some((n) => /^human:/.test(n))) out.push({ kind: 'issue', number: i.number, why: `${names(i).find((n) => /^human:/.test(n))} work` });
    else if (issueLane(i) === 'ui' && !seenLink(i, repo)) out.push({ kind: 'issue', number: i.number, why: 'lane:ui with no "Owner has seen it" link' });
  }
  const ok = approvers.map((a) => a.toLowerCase());
  for (const { pull, lane } of data.pulls) {
    if (pull.draft || !['guarded', 'release'].includes(lane)) continue;
    const head = pull.head.sha;
    const said = (comments[pull.number] ?? []).some((c) => ok.includes(String(c.user?.login).toLowerCase()) && c.updated_at === c.created_at && head.startsWith(/^ok ([0-9a-f]{7,40})$/.exec(firstLine(c.body))?.[1] ?? '-'));
    if (!said) out.push({ kind: 'PR', number: pull.number, why: `${lane} PR awaiting \`ok ${head.slice(0, 7)}\`` });
  }
  return out;
}

// Rework numbers for PRs: [{ pull, reviews, comments (conversation), threads (review comments), commits }] and the
// closing issues' events: { <issue>: [event names] }.
export function rework(prs, events) {
  const inRange = new Set(prs.map((p) => p.pull.number));
  const rows = prs.map(({ pull, reviews = [], comments = [], threads = [], commits = [] }) => {
    const marks = comments.map((c) => MARKER.exec(firstLine(c.body))).filter((m) => m && m[2] !== 'pass').length;
    const rounds = reviews.filter((r) => r.state === 'CHANGES_REQUESTED').length + marks;
    const named = nums(`${pull.title}\n${pull.body}`).some((n) => n !== pull.number && inRange.has(n));
    const revert = /^revert\b/i.test(pull.title) || commits.some((c) => /This reverts commit/.test(c.commit?.message ?? ''));
    const roots = threads.filter((t) => !t.in_reply_to_id);
    const text = [...comments, ...threads].map((c) => words(c.body)).reduce((a, b) => a + b, 0);
    return { number: pull.number, title: pull.title, rounds, revert, fixFix: !revert && named && /\b(fix|follow-?up)/i.test(pull.title), words: text, threads: comments.length + roots.length };
  });
  const reopened = Object.values(events).reduce((n, e) => n + e.filter((x) => x === 'reopened').length, 0);
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const total = { roundsPerPr: rows.length ? +(sum('rounds') / rows.length).toFixed(2) : 0, reverts: rows.filter((r) => r.revert).length,
    fixTheFix: rows.filter((r) => r.fixFix).length, reopened, wordsPerThread: sum('threads') ? +(sum('words') / sum('threads')).toFixed(1) : 0 };
  return { rows, total };
}

export function render({ rows, total }, baseline = {}) {
  const lines = rows.map((r) => `PR ${r.number}: ${r.rounds} review rounds${r.revert ? ', revert' : ''}${r.fixFix ? ', fix-the-fix' : ''}, ${r.threads ? (r.words / r.threads).toFixed(1) : 0} words per thread`);
  const beside = (k) => (k in baseline ? `${total[k]} (baseline ${baseline[k]})` : `${total[k]} (no baseline)`);
  return [...lines, `${rows.length} PRs merged in the range`, `review rounds per PR: ${beside('roundsPerPr')}`, `reverts: ${beside('reverts')}`,
    `fix-the-fix PRs: ${beside('fixTheFix')}`, `reopened issues: ${beside('reopened')}`, `words per thread: ${beside('wordsPerThread')}`].join('\n');
}

// ------------------------------------------------------------------------------------------------------------ CLI
async function main(argv) {
  const o = { owner: false, repo: process.env.GITHUB_REPOSITORY ?? '', baseline: '', range: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--owner') o.owner = true; else if (a === '--repo' && argv[i + 1]) o.repo = argv[++i]; else if (a === '--baseline' && argv[i + 1]) o.baseline = argv[++i];
    else if (a === 'rework' && argv[i + 1]) o.range = argv[++i];
    else { console.error(`next: unknown argument ${a}\nusage: next.mjs [--owner] [--repo <owner/name>] | rework <base>..<head> [--baseline <file>]`); return 2; }
  }
  if (o.range && !/^[^.\s]+\.\.[^.\s]+$/.test(o.range)) { console.error('next: the range is <base>..<head>'); return 2; }
  const rec = process.env.NEXT_RECORDED ? JSON.parse(fs.readFileSync(process.env.NEXT_RECORDED, 'utf8')) : null;
  const prefix = `repos/${o.repo || '{owner}/{repo}'}`;
  const call = (p) => {
    if (rec) { if (!(p in rec)) throw new Error(`GET ${p}: no recorded response`); return rec[p]; }
    const r = spawnSync('gh', ['api', '-X', 'GET', `${prefix}${p}`], { encoding: 'utf8', maxBuffer: 64 << 20 });
    if (r.status !== 0) throw new Error(`gh api GET ${p}: ${(r.stderr || r.error?.message || '').trim().slice(0, 200)}`);
    return JSON.parse(r.stdout);
  };
  const pages = (p) => { const all = []; for (let n = 1; n <= 10; n++) { const b = call(`${p}${p.includes('?') ? '&' : '?'}per_page=100&page=${n}`); all.push(...b); if (b.length < 100) break; } return all; };
  const link = (n) => `https://github.com/${o.repo}/issues/${n}`;
  let manifest = {}; try { manifest = JSON.parse(fs.readFileSync('.claude/shopify-app.json', 'utf8')); } catch { /* optional */ }

  if (o.range) {
    const [base, head] = o.range.split('..');
    const baseline = o.baseline ? JSON.parse(fs.readFileSync(o.baseline, 'utf8')) : {};
    const seen = new Map();
    for (const c of call(`/compare/${base}...${head}`).commits) for (const p of call(`/commits/${c.sha}/pulls`)) if (p.merged_at && !seen.has(p.number)) seen.set(p.number, p);
    const prs = [...seen.values()].map((p) => { const pull = call(`/pulls/${p.number}`); return { pull,
      reviews: pages(`/pulls/${p.number}/reviews`), comments: pages(`/issues/${p.number}/comments`), threads: pages(`/pulls/${p.number}/comments`), commits: pages(`/pulls/${p.number}/commits`) }; });
    const events = {};
    for (const { pull } of prs) for (const n of issueLinks(pull.body, o.repo)) events[n] ??= pages(`/issues/${n}/events`).map((e) => e.event);
    console.log(render(rework(prs, events), baseline));
    return 0;
  }

  const issues = pages('/issues?state=open').filter((i) => !i.pull_request);
  const pulls = pages('/pulls?state=open').map((pull) => ({ pull, files: pages(`/pulls/${pull.number}/files`).map((f) => f.filename), lane: null }));
  const data = { issues, pulls };
  if (o.owner) {
    const comments = {};
    for (const p of pulls) {
      const linked = issueLinks(p.pull.body, o.repo)[0];
      p.lane = manifest.branches?.promotion && p.pull.head.ref === manifest.branches.promotion.from && p.pull.base.ref === manifest.branches.promotion.to ? 'release'
        : issueLane(issues.find((i) => i.number === linked) ?? (linked ? call(`/issues/${linked}`) : null));
      if (['guarded', 'release'].includes(p.lane)) comments[p.pull.number] = pages(`/issues/${p.pull.number}/comments`);
    }
    const out = owner(data, o.repo, manifest.review?.approvers ?? [], comments);
    console.log(out.length ? out.map((x) => `${x.kind} ${link(x.number).replace('/issues/', x.kind === 'PR' ? '/pull/' : '/issues/')}: ${x.why}`).join('\n') : 'nothing waits on the maintainer');
    return 0;
  }
  const pre = process.env.NEXT_PREFLIGHT ?? beside('preflight.mjs');
  const can = (type) => (pre ? spawnSync(process.execPath, [pre, '--can', type], { encoding: 'utf8' }).status ?? 2 : 0);
  const lines = issues.map((i) => ({ i, why: reason(i, data, can) }));
  const ready = lines.filter((l) => !l.why);
  console.log(ready.length ? ready.map((l) => `ready ${link(l.i.number)} ${l.i.title}`).join('\n') : 'no issue is ready');
  for (const l of lines.filter((x) => x.why)) console.log(`not ready ${link(l.i.number)}: ${l.why}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`next: ${e.message}`); process.exitCode = 1; });
}
