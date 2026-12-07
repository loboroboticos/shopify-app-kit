#!/usr/bin/env node
// shopify-app-kit v0.24.0
// ratchet.mjs: holds every size ceiling in ratchets.json and lowers it as weight is cut. Zero dependencies.
//   node scripts/ratchet.mjs --check [--base <ref>]   fail over a ceiling, or under one by more than 2%
//   node scripts/ratchet.mjs --write                  lower every ceiling to its measured value; never raises
// --check --base <ref> also lists every raise against <ref>'s copy and fails one without a new `reason`.
// Options: --root <dir> (default: the current directory), --config <file> (default: <root>/ratchets.json).
// ratchets.json: { "ratchets": { "<id>": { "metric", "glob", "per", "max", "reason" } } }
//   metric   lines (as wc -l counts them), words, bytes, files (a count), or always-loaded (bytes of CLAUDE.md,
//            unscoped .claude/rules/*.md and the frontmatter description of every agents/*.md and skills/*/SKILL.md, except a skill with `disable-model-invocation: true`: its description is not in context)
//   glob     a pattern or an array: * ? ** match; a leading ! removes files; dotfiles included, .git and node_modules skipped
//   per      "total" (default: the sum over the matches) or "file" (the largest single match)
//   max      the ceiling; a raise sets `reason` to a sentence naming what paid for the room
// Exit 0 when clean, 1 on a failure or a bad argument.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const UNDER = 0.02;
const args = process.argv.slice(2);
const opt = { mode: '', base: '', root: process.cwd(), config: '' };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--check' || a === '--write') opt.mode = a.slice(2);
  else if (a === '--base' && args[i + 1]) opt.base = args[++i];
  else if (a === '--root' && args[i + 1]) opt.root = path.resolve(args[++i]);
  else if (a === '--config' && args[i + 1]) opt.config = path.resolve(args[++i]);
  else die(`unknown argument ${a}\nusage: ratchet.mjs --check [--base <ref>] | --write [--root <dir>] [--config <file>]`);
}
if (!opt.mode) die('usage: ratchet.mjs --check [--base <ref>] | --write [--root <dir>] [--config <file>]');
if (opt.base && opt.mode !== 'check') die('--base goes with --check');
const configFile = opt.config || path.join(opt.root, 'ratchets.json');
const rel = path.relative(opt.root, configFile).split(path.sep).join('/');

function die(msg) { console.error(`ratchet: ${msg}`); process.exit(1); }

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '.git' && e.name !== 'node_modules') walk(p); } else if (e.isFile()) files.push(path.relative(opt.root, p).split(path.sep).join('/'));
  }
})(opt.root);

const toRe = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m])}$`);
const match = (glob) => {
  const gs = [].concat(glob ?? []);
  const yes = gs.filter((g) => !g.startsWith('!')).map(toRe);
  const no = gs.filter((g) => g.startsWith('!')).map((g) => toRe(g.slice(1)));
  return files.filter((f) => yes.some((r) => r.test(f)) && !no.some((r) => r.test(f)));
};
const text = (f) => fs.readFileSync(path.join(opt.root, f), 'utf8');
const front = (t) => t.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
const description = (t) => {
  const m = front(t).match(/^description:[ \t]*(.*)((?:\n[ \t]+.*|\n(?=\n))*)/m);
  const more = m ? m[2].split('\n').map((l) => l.trim()).filter(Boolean) : [];
  return !m ? '' : (/^[>|][+-]?$/.test(m[1].trim()) ? more : [m[1], ...more]).join('\n');
};
const hasPaths = (t) => /^paths:/m.test(front(t));

function measure(r) {
  if (r.metric === 'always-loaded') {
    const loaded = match(['CLAUDE.md', '.claude/CLAUDE.md', '.claude/rules/**/*.md']).filter((f) => !f.includes('/rules/') || !hasPaths(text(f)));
    const bytes = loaded.reduce((n, f) => n + Buffer.byteLength(text(f)), 0);
    return bytes + match(r.glob ?? ['skills/*/SKILL.md', 'agents/*.md']).reduce((n, f) => n + (f.endsWith('/SKILL.md') && /^disable-model-invocation:[ \t]*true[ \t]*$/m.test(front(text(f))) ? 0 : Buffer.byteLength(description(text(f)))), 0);
  }
  const hits = match(r.glob);
  if (r.metric === 'files') return hits.length;
  const one = { lines: (f) => (text(f).match(/\n/g) ?? []).length, words: (f) => text(f).split(/\s+/).filter(Boolean).length, bytes: (f) => fs.statSync(path.join(opt.root, f)).size }[r.metric];
  const sizes = hits.map(one);
  return r.per === 'file' ? Math.max(0, ...sizes) : sizes.reduce((a, b) => a + b, 0);
}

const load = (src) => Object.entries(JSON.parse(src).ratchets ?? {}).map(([id, r]) => ({ id, ...r }));
let doc;
try { doc = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (e) { die(`cannot read ${configFile}: ${e.message}`); }
const ratchets = load(JSON.stringify(doc));
if (!ratchets.length) die('ratchets is empty');
for (const r of ratchets) {
  if (!['lines', 'words', 'bytes', 'files', 'always-loaded'].includes(r.metric)) die(`${r.id}: unknown metric ${r.metric}`);
  if (r.per !== undefined && !['total', 'file'].includes(r.per)) die(`${r.id}: per is "total" or "file", not ${JSON.stringify(r.per)}`);
  if (r.metric !== 'always-loaded' && !r.glob?.length) die(`${r.id}: ${r.metric} needs a glob`);
}
for (const r of ratchets) { if (!Number.isInteger(r.max) || r.max < 0) die(`${r.id}: max must be a non-negative integer`); r.now = measure(r); }
const unit = (r) => (r.metric === 'files' ? 'files' : r.metric === 'always-loaded' ? 'bytes' : r.metric);
const what = (r) => `${r.id} (${r.per === 'file' ? 'largest file, ' : ''}${r.metric}${r.glob ? ` of ${[].concat(r.glob).join(', ')}` : ''})`;
const over = ratchets.filter((r) => r.now > r.max);
const under = ratchets.filter((r) => r.max - r.now > r.max * UNDER);
const cmd = `node ${path.relative(opt.root, process.argv[1]).split(path.sep).join('/')} --write${opt.config ? ` --config ${rel}` : ''}`; // the running file, as vendored: .github/kit/ratchet.mjs

if (opt.mode === 'write') {
  for (const r of ratchets.filter((x) => x.now < x.max)) { console.log(`lowered ${r.id}: ${r.max} -> ${r.now} ${unit(r)}`); doc.ratchets[r.id].max = r.now; }
  for (const r of over) console.error(`not raised: ${what(r)} is ${r.now} ${unit(r)}, over its ceiling of ${r.max}`);
  const val = (v) => (Array.isArray(v) ? `[${v.map(val).join(', ')}]` : JSON.stringify(v));
  const inline = (o) => `{ ${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${val(v)}`).join(', ')} }`;
  const body = Object.entries(doc.ratchets).map(([id, r]) => `    ${JSON.stringify(id)}: ${inline(r)}`);
  const head = Object.entries(doc).filter(([k]) => k !== 'ratchets').map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`).join('');
  fs.writeFileSync(configFile, `{\n${head}  "ratchets": {\n${body.join(',\n')}\n  }\n}\n`);
  process.exit(over.length ? 1 : 0);
}

let failed = false;
for (const r of over) { failed = true; console.error(`over: ${what(r)} is ${r.now} ${unit(r)}, over its ceiling of ${r.max}; cut ${r.now - r.max} or raise max in ${rel} with a \`reason\``); }
for (const r of under) { failed = true; console.error(`under: ${what(r)} is ${r.now} ${unit(r)}, ${r.max - r.now} under its ceiling of ${r.max} (more than 2%); run \`${cmd}\` to lower it`); }

if (opt.base) {
  let src = '';
  try { src = execFileSync('git', ['show', `${opt.base}:${rel}`], { cwd: opt.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) {
    if (!/exists on disk, but not in|does not exist in|Path '.*' does not exist/.test(String(e.stderr))) die(`cannot read ${rel} at ${opt.base}: ${String(e.stderr).trim()}`);
  }
  if (!src) console.log(`${rel} is not at ${opt.base}; no raise to compare`);
  else {
    const was = Object.fromEntries(load(src).map((r) => [r.id, r]));
    const shape = (r) => JSON.stringify([r.metric, r.per ?? 'total', r.glob ?? null]);
    const out = (ok, tag, r, text) => { if (!ok) failed = true; console.log(`${ok ? '' : 'FAIL '}${tag}: ${r.id} ${text}`); };
    for (const r of ratchets) {
      const w = was[r.id];
      if (!w) { console.log(`new: ${r.id} ${r.max} ${unit(r)}`); continue; }
      const changed = shape(r) !== shape(w);
      if (r.max <= w.max && !changed) continue;
      const ok = typeof r.reason === 'string' && r.reason.trim() && r.reason !== w.reason;
      out(ok, changed ? 'changed' : 'raise', r, `${changed ? 'definition changed, ' : ''}${w.max} -> ${r.max} ${unit(r)}${ok ? `: ${r.reason}` : `; set a new \`reason\` on it in ${rel}`}`);
    }
    for (const w of Object.values(was).filter((x) => !ratchets.some((r) => r.id === x.id))) out(w.metric !== 'always-loaded' && !match(w.glob).length, 'removed', w, `${w.max} ${unit(w)}${match(w.glob ?? []).length ? ' (its glob still matches files)' : ''}`);
  }
}
if (!failed) console.log(`ratchet: ${ratchets.length} ceilings held`);
process.exit(failed ? 1 : 0);
