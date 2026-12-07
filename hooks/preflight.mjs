#!/usr/bin/env node
// shopify-app-kit v0.23.22
// preflight.mjs: probes what this surface (a session or CI) can actually run, from the manifest's `preflight` section,
// before a task finds a blocker halfway. Vendored by /shopify-app-kit:sync to .github/kit/preflight.mjs; registered
// as a SessionStart hook (the consumer's settings, and the plugin's with --parent-only) and run as one CI step.
// kit-version and single-repo are built in and run on every manifest. Probes run at once, except full-tier `command` probes, which run one at a time in manifest order; in --hook each is capped at 5 s and the whole run at 20 s.
// Zero dependencies; node 20+. Never throws: a broken probe is a `fail` with the error as its evidence.
//   node preflight.mjs [--full] [--json] [--hook] [--parent-only] [--can <lane>] [--only <cap,cap>] [--root <dir>]
// Exit: 0 no required capability failed, 1 one did, 2 usage or an unreadable manifest. --can: 0 runnable, 1 not, 2 an
// unknown lane. --hook (stdin: the hook JSON) runs the fast tier, ignores --json and --can, prints at most HOOK_CAP
// characters and always exits 0.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK_CAP = 1500;
const MANIFEST = path.join('.claude', 'shopify-app.json');
const FULL_BY_DEFAULT = ['host', 'command'];
const PROBE_MS = 5000, HOOK_MS = 20000; // in --hook each probe is capped at PROBE_MS and the whole run at HOOK_MS
const BUILT_IN = ['kit-version', 'single-repo'];
const FIX = { 'kit-version': 'run /shopify-app-kit:sync, or update the plugin when it is the older side', 'single-repo': 'start a session with one repository' };
const NEEDS = { tool: ['bin'], env: ['names', 'array'], file: ['path'], plugin: ['name'], host: ['url'], command: ['run'] }; // required probe fields
const ci = process.env.GITHUB_ACTIONS === 'true';
const surface = ci ? 'ci' : 'session';
const trunc = (s, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const lastLine = (s) => trunc((String(s ?? '').split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '(no output)'));
const inside = (dir, root) => { const r = path.relative(real(root), real(dir)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

function parseArgs(argv) {
  const o = { full: false, json: false, hook: false, parentOnly: false, can: null, only: null, root: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--full') o.full = true; else if (a === '--json') o.json = true; else if (a === '--hook') o.hook = true;
    else if (a === '--parent-only') o.parentOnly = true; else if (a === '--can') o.can = val(); else if (a === '--root') o.root = val();
    else if (a === '--only') o.only = val().split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

// Consumers: [{ root, label }]; `nested` says whether they came from the child-directory scan.
function findConsumers(opts, start) {
  const one = (manifest, root) => ({ consumers: [{ manifest, root, label: path.basename(root) }], nested: false });
  if (opts.root) return one(path.join(path.resolve(opts.root), MANIFEST), path.resolve(opts.root));
  const env = process.env.SHOPIFY_APP_KIT_MANIFEST;
  if (env) return one(path.resolve(env), process.env.SHOPIFY_APP_KIT_ROOT || path.dirname(path.dirname(path.resolve(env))));
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, MANIFEST))) return one(path.join(d, MANIFEST), d);
    if (path.dirname(d) === d) break;
  }
  return { consumers: childConsumers(start), nested: true };
}

const version = (s) => (String(s).match(/(\d+)\.(\d+)(?:\.(\d+))?/) ?? []).slice(1).map((x) => Number(x ?? 0));
const atLeast = (have, min) => { const m = String(min).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((have[i] ?? 0) !== (m[i] ?? 0)) return (have[i] ?? 0) > (m[i] ?? 0); } return true; };

// Async spawn that kills the whole process group at `timeout`; resolves { status, stdout, stderr, error, timedOut }, never rejects.
const exec = (cmd, args, { cwd, timeout }) => new Promise((resolve) => {
  let stdout = '', stderr = '', done = false;
  const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const fin = (r) => { if (done) return; done = true; clearTimeout(timer); resolve({ stdout, stderr, status: null, ...r }); };
  const timer = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* already gone */ } fin({ timedOut: true }); }, timeout);
  p.stdout.on('data', (d) => { stdout = (stdout + d).slice(-65536); });
  p.stderr.on('data', (d) => { stderr = (stderr + d).slice(-65536); });
  p.on('error', (error) => fin({ error }));
  p.on('close', (status) => fin({ status }));
});
const secs = (ms) => `${ms / 1000}s`;
let chain = Promise.resolve(), outDir = null, seq = 0; // full-tier command probes queue on chain, across consumers; a failure's output goes in outDir

// A small JSON Schema walk over the keywords schemas/shopify-app.v1.schema.json uses; the problems as strings.
function schemaErrors(v, s, root, at = '$') {
  const e = [], t = v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (s.$ref) e.push(...schemaErrors(v, s.$ref.slice(2).split('/').reduce((o, k) => o[k], root), root, at));
  if (s.type && ![].concat(s.type).some((x) => x === t || (x === 'number' && t === 'integer'))) e.push(`${at}: expected ${[].concat(s.type).join('|')}`);
  if ('const' in s && !same(v, s.const)) e.push(`${at}: must equal ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.some((x) => same(x, v))) e.push(`${at}: must be one of ${s.enum.join(' | ')}`);
  if (t === 'string' && ((s.pattern && !new RegExp(s.pattern).test(v)) || v.length < (s.minLength ?? 0))) e.push(`${at}: must match ${s.pattern ?? `${s.minLength}+ characters`}`);
  if (t === 'array') { if (v.length < (s.minItems ?? 0)) e.push(`${at}: needs ${s.minItems}+ items`); if (s.items) v.forEach((x, i) => e.push(...schemaErrors(x, s.items, root, `${at}[${i}]`))); }
  if (t === 'object') {
    for (const r of s.required ?? []) if (!(r in v)) e.push(`${at}: missing ${r}`);
    for (const [k, x] of Object.entries(v)) { const sub = s.properties?.[k] ?? s.additionalProperties; if (sub === false) e.push(`${at}: unexpected ${k}`); else if (sub && sub !== true) e.push(...schemaErrors(x, sub, root, `${at}.${k}`)); }
  }
  for (const a of s.allOf ?? []) e.push(...schemaErrors(v, a, root, at));
  if (s.if && s.then && !schemaErrors(v, s.if, root, at).length) e.push(...schemaErrors(v, s.then, root, at));
  return e;
}

async function listPlugins(ctx) {
  if (ci) return { na: 'no plugins in CI' };
  const r = await exec('claude', ['plugin', 'list', '--json'], { timeout: ctx.limit(30000) });
  if (r.error?.code === 'ENOENT') return { na: 'claude is not on PATH' };
  if (r.timedOut) return { fail: `claude plugin list timed out after ${secs(ctx.limit(30000))}` };
  if (r.error || r.status !== 0) return { fail: `claude plugin list failed: ${lastLine(r.error?.message ?? r.stderr)}` };
  return { list: JSON.parse(r.stdout) };
}
const childConsumers = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').map((e) => e.name).sort().filter((k) => fs.existsSync(path.join(dir, k, MANIFEST))).map((k) => ({ manifest: path.join(dir, k, MANIFEST), root: path.join(dir, k), label: k })); } catch { return []; } };
const vendored = (root) => [['.claude/hooks/kit', /\.sh$/], ['.github/kit', /./], ['.github/workflows', /^kit-.*\.yml$/]].flatMap(([d, re]) => { try { return fs.readdirSync(path.join(root, d)).filter((f) => re.test(f)).map((f) => `${d}/${f}`); } catch { return []; } });

// Each probe returns { status, evidence }. ctx: { root, sessionDir, manifest, limit(ms) } (limit caps a timeout in a hook).
const PROBES = {
  async tool(c, ctx) {
    const r = await exec(c.bin, ['--version'], { timeout: ctx.limit(15000) });
    if (r.timedOut) return { status: 'fail', evidence: `${c.bin} --version timed out after ${secs(ctx.limit(15000))}` };
    if (r.error) return { status: 'fail', evidence: r.error.code === 'ENOENT' ? `${c.bin} is not on PATH` : r.error.message };
    const v = version(`${r.stdout}\n${r.stderr}`);
    if (!c.min) return { status: r.status === 0 ? 'pass' : 'fail', evidence: v.length ? `${c.bin} ${v.join('.')}` : `${c.bin} exit ${r.status}` };
    if (!v.length) return { status: 'fail', evidence: `${c.bin} printed no version (need ${c.min})` };
    return { status: atLeast(v, c.min) ? 'pass' : 'fail', evidence: `${c.bin} ${v.join('.')} (need ${c.min})` };
  },
  env(c) {
    const names = Array.isArray(c.names) ? c.names : [];
    const missing = names.filter((n) => !process.env[n]);
    return missing.length ? { status: 'fail', evidence: `unset or empty: ${missing.join(', ')}` } : { status: 'pass', evidence: `set: ${names.join(', ')}` };
  },
  file(c, ctx) { const ok = fs.existsSync(path.resolve(ctx.root, String(c.path))); return { status: ok ? 'pass' : 'fail', evidence: `${c.path} ${ok ? 'exists' : 'is missing'}` }; },
  async plugin(c, ctx) {
    const l = await listPlugins(ctx);
    if (l.na || l.fail) return l.na ? { status: 'n/a', evidence: l.na } : { status: 'fail', evidence: l.fail };
    const hit = l.list.find((p) => p.id === c.name || String(p.id).startsWith(`${c.name}@`));
    if (!hit) return { status: 'fail', evidence: `${c.name} is not installed` };
    return hit.enabled || hit.projectEnabled ? { status: 'pass', evidence: `${hit.id} ${hit.version ?? ''} enabled`.replace('  ', ' ') } : { status: 'fail', evidence: `${hit.id} is installed but disabled` };
  },
  guards(c, ctx) {
    if (ci) return { status: 'n/a', evidence: 'CI has no session hooks' };
    if (!ctx.sessionDir) return { status: 'n/a', evidence: 'the session directory is unknown (no hook cwd, no CLAUDE_PROJECT_DIR)' };
    if (inside(ctx.sessionDir, ctx.root)) return { status: 'pass', evidence: `session directory ${ctx.sessionDir} is inside the consumer` };
    return { status: 'fail', evidence: `session started in ${ctx.sessionDir}, so ${path.join(ctx.root, '.claude', 'settings.json')} did not load: guard hooks are inactive` };
  },
  'single-repo'(c, ctx) {
    if (ci) return { status: 'n/a', evidence: 'CI checks out one repository' };
    if (!ctx.sessionDir) return { status: 'n/a', evidence: 'the session directory is unknown (no hook cwd, no CLAUDE_PROJECT_DIR)' };
    const all = [...(fs.existsSync(path.join(ctx.sessionDir, MANIFEST)) ? [{ label: '.' }] : []), ...childConsumers(ctx.sessionDir)].map((x) => x.label);
    return all.length < 2 ? { status: 'pass', evidence: `${all.length} consumer checkout under ${ctx.sessionDir}` } : { status: 'fail', evidence: `${all.length} consumer checkouts under ${ctx.sessionDir} (${all.join(', ')}): guards and permission rules are not loaded; start a session with one repository` };
  },
  // The manifest, the loaded plugin and every vendored file's line-2 header agree on one kit version; the manifest fits the schema.
  async 'kit-version'(c, ctx) {
    const want = ctx.manifest?.kit?.version, bad = [], skipped = [], pr = process.env.CLAUDE_PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), pj = path.join(pr, '.claude-plugin', 'plugin.json');
    let have = null;
    if (fs.existsSync(pj)) have = JSON.parse(fs.readFileSync(pj, 'utf8')).version;
    try { const s = JSON.parse(fs.readFileSync(path.join(pr, 'schemas', 'shopify-app.v1.schema.json'), 'utf8')); bad.push(...schemaErrors(ctx.manifest, s, s).slice(0, 3).map((e) => `manifest ${e}`)); } catch { skipped.push('schema not checked (not beside this copy)'); }
    if (!fs.existsSync(pj)) {
      const l = await listPlugins(ctx);
      if (l.fail) bad.push(`the plugin version could not be read: ${l.fail}`); else if (l.na) skipped.push(`plugin not checked (${l.na})`);
      have = l.list?.find((p) => String(p.id).startsWith('shopify-app-kit@'))?.version ?? null;
    }
    if (want && have && have !== want) bad.unshift(atLeast(version(have), want) ? `the plugin is v${have}, newer than the manifest's kit.version ${want}; run /shopify-app-kit:sync` : `the plugin is v${have}, older than the manifest's kit.version ${want}; update the plugin`);
    const files = vendored(ctx.root);
    if (want) for (const f of files) { const v = fs.readFileSync(path.join(ctx.root, f), 'utf8').split('\n')[1]?.match(/^[#/]* shopify-app-kit v(\S+)/)?.[1]; if (v !== want) bad.push(`${f} ${v ? `is v${v}` : 'has no version header'}, not ${want}; run /shopify-app-kit:sync`); }
    return bad.length ? { status: 'fail', evidence: bad.join('; ') } : { status: 'pass', evidence: `kit ${want ?? 'unset'}: plugin ${have ?? 'version unknown'}, ${files.length} vendored files, ${skipped.length ? skipped.join('; ') : 'manifest valid'}` };
  },
  async command(c, ctx) {
    const cwd = path.resolve(ctx.root, String(c.cwd ?? '.'));
    if (!inside(cwd, ctx.root)) return { status: 'fail', evidence: `cwd ${c.cwd} is outside the consumer root` };
    const ms = ctx.limit(Number(c.timeout ?? 600) * 1000);
    const r = await exec('bash', ['-c', `exec 2>&1\n${c.run}`], { cwd, timeout: ms });
    const keep = () => { // a failure's captured output (the tail exec kept): one file per capability in a directory made for this run under the temp directory; --hook writes none
      if (ctx.hook) return '';
      try { outDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'kit-preflight-')); const f = path.join(outDir, `${ctx.name.replace(/[^\w.-]/g, '_').slice(0, 64)}.${seq++}.log`); fs.writeFileSync(f, r.stdout); return ` (output: ${f})`; } catch { return ' (output not kept)'; }
    };
    if (r.timedOut) return { status: 'fail', evidence: `timed out after ${secs(ms)}: ${lastLine(r.stdout)}${keep()}` };
    if (r.error) return { status: 'fail', evidence: r.error.message };
    return { status: r.status === 0 ? 'pass' : 'fail', evidence: trunc(`${r.status === 0 ? '' : `exit ${r.status}: `}${lastLine(r.stdout)}`) + (r.status === 0 ? '' : keep()) };
  },
  // curl honours the environment's proxy (node's fetch does not); every host probe runs at once.
  async host(c, ctx) {
    const ms = ctx.limit(6000), r = await exec('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', String(ms / 1000), String(c.url)], { timeout: ms + 1000 });
    if (r.error) return { status: 'fail', evidence: r.error.code === 'ENOENT' ? 'curl is not on PATH' : r.error.message };
    const status = Number(r.stdout.trim());
    if (!status) return { status: 'fail', evidence: `no response from ${c.url} (curl exit ${r.status})` };
    const ok = Array.isArray(c.expect) ? c.expect.map(Number).includes(status) : status < 500;
    return { status: ok ? 'pass' : 'fail', evidence: `HTTP ${status}${Array.isArray(c.expect) ? ` (expect ${c.expect.join('|')})` : ''}` };
  },
};

async function check(consumer, opts, sessionDir) {
  let m;
  try { m = JSON.parse(fs.readFileSync(consumer.manifest, 'utf8')); } catch (e) { return { ...consumer, error: `cannot read ${consumer.manifest}: ${e.message}` }; }
  const pf = m?.preflight && typeof m.preflight === 'object' ? m.preflight : {};
  const own = Object.entries(pf.capabilities ?? {}); // kit-version and single-repo are built in: they run on every manifest
  const caps = [...own, ...BUILT_IN.map((b) => [b, { probe: b }])].filter(([name]) => !opts.only || opts.only.includes(name));
  const results = await Promise.all(caps.map(([name, raw]) => {
    const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const tier = c.tier ?? (FULL_BY_DEFAULT.includes(c.probe) ? 'full' : 'fast');
    const base = { name, probe: c.probe, tier, required: c.required !== false, owner: c.owner ?? 'agent', fix: c.fix ?? FIX[c.probe] ?? '' };
    if (Array.isArray(c.surfaces) && !c.surfaces.includes(surface)) return { ...base, status: 'n/a', evidence: `not a ${surface} capability` };
    if (tier === 'full' && !opts.full) return { ...base, status: 'not run', evidence: 'full tier; run with --full' };
    const run = async () => {
      try {
        if (c !== raw) return { status: 'fail', evidence: `the capability must be an object, not ${JSON.stringify(raw)}` };
        if (!PROBES[c.probe]) return { status: 'fail', evidence: `unknown probe type ${JSON.stringify(c.probe)}` };
        const [field, kind] = NEEDS[c.probe] ?? [];
        if (field && !(kind === 'array' ? Array.isArray(c[field]) && c[field].length : typeof c[field] === 'string' && c[field])) return { status: 'fail', evidence: `probe ${c.probe} needs ${field} (${kind === 'array' ? 'a non-empty array of names' : 'a string'})` };
        return await PROBES[c.probe](c, { root: consumer.root, sessionDir, name, hook: opts.hook, manifest: m, limit: (ms) => (opts.hook ? Math.min(ms, PROBE_MS) : ms) });
      } catch (e) { return { status: 'fail', evidence: `probe error: ${trunc(e.message)}` }; }
    };
    return (c.probe === 'command' && tier === 'full' ? (chain = chain.then(run)) : run()).then((r) => ({ ...base, ...r }));
  }));
  const by = Object.fromEntries(results.map((r) => [r.name, r]));
  const lanes = Object.entries(pf.lanes ?? {}).map(([label, names]) => {
    const list = Array.isArray(names) ? names : [];
    const declared = (n) => (pf.capabilities ?? {})[n] !== undefined;
    if (opts.only && list.some((n) => declared(n) && !opts.only.includes(n))) return null; // --only left part of this lane out
    const missing = list.filter((n) => !declared(n) || by[n]?.status === 'fail').map((n) => (declared(n) ? n : `${n} (undeclared)`));
    const notRun = list.filter((n) => declared(n) && (!by[n] || by[n].status === 'not run'));
    return { label, status: missing.length ? 'not runnable' : notRun.length ? 'unknown' : 'runnable', missing, notRun };
  }).filter(Boolean);
  const count = (s) => results.filter((r) => r.status === s).length;
  const summary = { pass: count('pass'), fail: count('fail'), requiredFail: results.filter((r) => r.status === 'fail' && r.required).length, na: count('n/a'), notRun: count('not run') };
  return { ...consumer, capabilities: results, lanes, summary };
}

const laneLine = (l) => (l.status === 'runnable' ? `lane ${l.label}: runnable`
  : l.status === 'not runnable' ? `lane ${l.label}: not runnable here (missing: ${l.missing.join(', ')})`
    : `lane ${l.label}: unknown until --full (not run: ${l.notRun.join(', ')})`);
const summaryLine = (r, opts) => `preflight ${r.label} (${surface}, ${opts.full ? 'full' : 'fast'} tier): ${r.summary.pass} pass, ${r.summary.fail} fail (${r.summary.requiredFail} required), ${r.summary.na} n/a, ${r.summary.notRun} not run`;
const fixLine = (c) => `fix (${c.owner}${c.required ? '' : ', optional'}): ${c.fix || 'none declared; add one to the manifest'}`;

function table(r, opts) {
  const w1 = Math.max(10, ...r.capabilities.map((c) => c.name.length));
  const pad = (s, n) => s.padEnd(n);
  const out = [`${pad('capability', w1)}  ${pad('status', 7)}  evidence`];
  for (const c of r.capabilities) {
    out.push(`${pad(c.name, w1)}  ${pad(c.status, 7)}  ${c.evidence}`);
    if (c.status === 'fail') out.push(`${' '.repeat(w1 + 11)}${fixLine(c)}`);
  }
  return [...out, summaryLine(r, opts), ...r.lanes.map(laneLine)].join('\n');
}

function hookText(reports, opts) {
  const lines = [];
  for (const r of reports) {
    if (r.error) { lines.push(`preflight ${r.label}: ${r.error}`); continue; }
    lines.push(summaryLine(r, opts));
    for (const c of r.capabilities.filter((x) => x.status === 'fail')) { const l = trunc(`- ${c.name}: ${c.evidence}; ${fixLine(c)}`, 320); if (!lines.includes(l)) lines.push(l); } // a failure every checkout shares prints once
    lines.push(...r.lanes.map(laneLine));
  }
  let text = '';
  for (const [i, l] of lines.entries()) {
    const tail = `\n(${lines.length - i} more lines cut; run preflight without --hook for the rest)`;
    if (text.length + l.length + 1 + tail.length > HOOK_CAP) return text + tail;
    text += (text ? '\n' : '') + l;
  }
  return text;
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`preflight: ${e.message}\nusage: node preflight.mjs [--full] [--json] [--hook] [--parent-only] [--can <lane>] [--only <cap,cap>] [--root <dir>]`); return process.argv.includes('--hook') ? 0 : 2; }
  let input = {};
  if (opts.hook) { Object.assign(opts, { full: false, json: false, can: null }); try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { input = {}; } }
  if (opts.hook) setTimeout(() => { console.log(`preflight: stopped after ${HOOK_MS / 1000}s; a probe did not finish`); process.exit(0); }, HOOK_MS).unref();
  const start = input.cwd || process.cwd();
  const sessionDir = input.cwd || process.env.CLAUDE_PROJECT_DIR || null;
  const { consumers, nested } = findConsumers(opts, start);
  const quiet = (msg) => { if (!opts.hook) console.log(msg); return 0; };
  if (opts.parentOnly && !nested) return 0;
  if (!consumers.length) return quiet('preflight: no .claude/shopify-app.json here, above or in a child directory; nothing to check.');
  if (opts.can) {
    const owners = [];
    for (const c of consumers) { try { if (JSON.parse(fs.readFileSync(c.manifest, 'utf8')).preflight?.lanes?.[opts.can]) owners.push(c); } catch { /* reported below */ } }
    if (!owners.length) { console.error(`preflight: no lane ${opts.can} in the manifest's preflight.lanes`); return 2; }
    let code = 0;
    for (const c of owners) {
      const lane = JSON.parse(fs.readFileSync(c.manifest, 'utf8')).preflight.lanes[opts.can];
      const r = await check(c, { ...opts, full: true, only: Array.isArray(lane) ? lane : [] }, sessionDir);
      const l = r.lanes.find((x) => x.label === opts.can);
      console.log(opts.json ? JSON.stringify({ consumer: r.label, ...l }) : `${consumers.length > 1 ? `${r.label}: ` : ''}${laneLine(l)}`);
      if (l.status !== 'runnable') code = 1;
    }
    return code;
  }
  const reports = await Promise.all(consumers.map((c) => check(c, opts, sessionDir)));
  if (opts.only && !reports.some((r) => r.capabilities?.length)) { console.error(`preflight: no capability named ${opts.only.join(', ')}`); return opts.hook ? 0 : 2; }
  const code = Math.max(0, ...reports.map((r) => (r.error ? 2 : r.summary?.requiredFail ? 1 : 0)));
  if (opts.json) { console.log(JSON.stringify({ surface, tier: opts.full ? 'full' : 'fast', exit: code, consumers: reports.map(({ manifest, ...r }) => r) }, null, 2)); return code; }
  if (opts.hook) { console.log(hookText(reports, opts)); return 0; }
  console.log(reports.map((r) => (r.error ? `preflight ${r.label}: ${r.error}` : table(r, opts))).join('\n\n'));
  return code;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.log(`preflight: internal error: ${e.message}`); process.exitCode = process.argv.includes('--hook') ? 0 : 2; });
