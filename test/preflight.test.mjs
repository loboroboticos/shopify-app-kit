// hooks/preflight.mjs: each probe type passing and failing, tiers and --full, surfaces under GITHUB_ACTIONS, the exit
// codes, --can, --hook (always 0, under its cap), env values never printed, the child-directory scan and --parent-only,
// a manifest without the section, the schema and the doctor accepting it. No network: curl and claude are PATH stubs.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kitRoot, read } from './lib/fs.mjs';
import { KIT_VERSION, run } from './lib/kit.mjs';
import { schema, validate } from './lib/schema-validate.mjs';

const script = path.join(kitRoot, 'hooks', 'preflight.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-preflight-'));
const base = { ...JSON.parse(read('test', 'fixtures', 'manifests', 'npm-root-app.json')), kit: { schemaVersion: 1, version: KIT_VERSION } };
const MARKER = 'pf-secret-value-7f3a9c';
let n = 0;

// A consumer root (optionally under `parent`) whose manifest carries `preflight` (omitted when undefined).
function consumer(preflight, { parent = tmp, name = `c${n++}`, raw } = {}) {
  const root = path.join(parent, name);
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'shopify-app.json'), raw ?? JSON.stringify(preflight === undefined ? base : { ...base, preflight }));
  return root;
}
// Stubs: curl prints a status picked by the URL (and sleeps for "slow"); claude prints a plugin list.
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nfor a; do u="$a"; done\ncase "$u" in *slow*) sleep 1; printf 200;; *ok*) printf 200;; *down*) printf 503;; *teapot*) printf 418;; *) printf 000; exit 7;; esac\n', { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n[ -n "$FAKE_CLAUDE_FAIL" ] && { echo "boom: no session" >&2; exit 3; }\necho \'[{"id":"shopify-app-kit@shopify-app-kit","version":"9.9.9","enabled":true},{"id":"other@m","enabled":false}]\'\n', { mode: 0o755 });
const empty = fs.mkdtempSync(path.join(tmp, 'empty-'));

function pf(args, { cwd = tmp, env = {}, input } = {}) {
  const e = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...env };
  for (const k of ['SHOPIFY_APP_KIT_MANIFEST', 'SHOPIFY_APP_KIT_ROOT', 'CLAUDE_PROJECT_DIR', 'CLAUDE_PLUGIN_ROOT', 'GITHUB_ACTIONS']) if (!(k in env)) delete e[k];
  return run(process.execPath, [script, ...args], { cwd, env: e, input: input === undefined ? '' : JSON.stringify(input) });
}
const json = (r) => JSON.parse(r.stdout);
const cap = (r, name, i = 0) => json(r).consumers[i].capabilities.find((c) => c.name === name);
const one = (probe, args = ['--full'], opts = {}) => cap(pf(['--json', '--root', consumer({ capabilities: { x: probe } }), ...args], opts), 'x');

describe('preflight probes', () => {
  test('the script carries the kit version header on line 2', () => assert.equal(read('hooks', 'preflight.mjs').split('\n')[1], `// shopify-app-kit v${KIT_VERSION}`));

  for (const [label, probe, status, evidence, opts] of [
    ['tool: version at or above min', { probe: 'tool', bin: 'node', min: '18' }, 'pass', /^node \d+\.\d+\.\d+ \(need 18\)$/],
    ['tool: version below min', { probe: 'tool', bin: 'node', min: '999.1' }, 'fail', /need 999\.1/],
    ['tool: not on PATH', { probe: 'tool', bin: 'no-such-bin-xyz' }, 'fail', /not on PATH/],
    ['env: every name set', { probe: 'env', names: ['PF_A'] }, 'pass', /^set: PF_A$/, { env: { PF_A: MARKER } }],
    ['env: a name unset or empty', { probe: 'env', names: ['PF_A', 'PF_B'] }, 'fail', /^unset or empty: PF_B$/, { env: { PF_A: MARKER, PF_B: '' } }],
    ['file: exists', { probe: 'file', path: '.claude/shopify-app.json' }, 'pass', /exists/],
    ['file: missing', { probe: 'file', path: 'node_modules' }, 'fail', /node_modules is missing/],
    ['plugin: listed and enabled', { probe: 'plugin', name: 'shopify-app-kit' }, 'pass', /shopify-app-kit@shopify-app-kit 9\.9\.9 enabled/],
    ['plugin: installed but disabled', { probe: 'plugin', name: 'other' }, 'fail', /disabled/],
    ['plugin: not installed', { probe: 'plugin', name: 'absent' }, 'fail', /not installed/],
    ['plugin: n/a without claude on PATH', { probe: 'plugin', name: 'x' }, 'n/a', /not on PATH/, { env: { PATH: empty } }],
    ['plugin: n/a in CI', { probe: 'plugin', name: 'x' }, 'n/a', /CI/, { env: { GITHUB_ACTIONS: 'true' } }],
    ['guards: n/a when the session directory is unknown', { probe: 'guards' }, 'n/a', /unknown/],
    ['guards: n/a in CI', { probe: 'guards' }, 'n/a', /CI/, { env: { GITHUB_ACTIONS: 'true', CLAUDE_PROJECT_DIR: tmp } }],
    ['guards: CLAUDE_PROJECT_DIR outside the consumer', { probe: 'guards' }, 'fail', /session started in .*did not load: guard hooks are inactive/, { env: { CLAUDE_PROJECT_DIR: empty } }],
    ['host: a status below 500', { probe: 'host', url: 'https://ok.test/' }, 'pass', /^HTTP 200$/],
    ['host: a 5xx', { probe: 'host', url: 'https://down.test/' }, 'fail', /^HTTP 503$/],
    ['host: a listed status', { probe: 'host', url: 'https://teapot.test/', expect: [418] }, 'pass', /HTTP 418/],
    ['host: a status not listed', { probe: 'host', url: 'https://ok.test/', expect: [204] }, 'fail', /HTTP 200 \(expect 204\)/],
    ['host: no response', { probe: 'host', url: 'https://nothing.test/' }, 'fail', /no response .*curl exit 7/],
    ['command: exit 0, evidence the last non-empty line', { probe: 'command', run: 'echo one; echo two >&2; echo' }, 'pass', /^two$/],
    ['command: non-zero exit', { probe: 'command', run: 'echo broken; exit 4' }, 'fail', /^exit 4: broken \(output: .+\)$/],
    ['command: timeout', { probe: 'command', run: 'echo started; sleep 5', timeout: 1 }, 'fail', /timed out after 1s/],
    ['command: cwd outside the root', { probe: 'command', run: 'true', cwd: '..' }, 'fail', /outside/],
    ['an unknown probe type is a fail, never a throw', { probe: 'telepathy' }, 'fail', /unknown probe type "telepathy"/],
    ['a probe missing its field is a fail naming it', { probe: 'tool' }, 'fail', /^probe tool needs bin \(a string\)$/],
    ['env: no names is a fail, not a vacuous pass', { probe: 'env' }, 'fail', /^probe env needs names/],
    ['command: no run is a fail, not bash running "undefined"', { probe: 'command' }, 'fail', /^probe command needs run/],
    ['a non-object capability is a fail, never a throw', null, 'fail', /^the capability must be an object, not null$/],
  ]) test(label, () => { const c = one(probe, ['--full'], opts); assert.equal(c.status, status, c.evidence); assert.match(c.evidence, evidence); });

  test('command evidence is truncated to 160 characters', () => assert.ok(one({ probe: 'command', run: `printf '${'x'.repeat(400)}'` }).evidence.length <= 160));

  test('guards from the hook cwd: inside passes, the parent fails', () => {
    const root = consumer({ capabilities: { g: { probe: 'guards' } } });
    const at = (cwd) => pf(['--hook', '--root', root], { input: { cwd } }).stdout;
    assert.match(at(path.join(root, '.claude')), /: 3 pass, 0 fail/);
    assert.match(at(tmp), new RegExp(`session started in ${tmp}, so ${root}/\\.claude/settings\\.json did not load`));
  });

  test('host probes run concurrently', () => {
    const t = Date.now();
    const r = pf(['--full', '--root', consumer({ capabilities: Object.fromEntries([1, 2, 3].map((i) => [`h${i}`, { probe: 'host', url: `https://slow${i}.test/` }])) })]);
    assert.equal(r.status, 0, r.stdout);
    assert.ok(Date.now() - t < 2500, `three one-second probes took ${Date.now() - t} ms`);
  });
});

describe('preflight in the SessionStart hook: concurrency and time limits', () => {
  const sleeper = (n, run, extra = {}) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, { probe: 'command', tier: 'fast', run, ...extra }]));
  test('10 probes that each sleep 2 s finish together, well inside the hook limit', () => {
    const cwd = consumer({ capabilities: sleeper(10, 'sleep 2; echo woke') });
    const t = Date.now();
    const r = pf(['--hook'], { cwd, input: { cwd } });
    assert.equal(r.status, 0);
    assert.ok(Date.now() - t < 4500, `ten two-second probes took ${Date.now() - t} ms`);
    assert.match(r.stdout, /: 12 pass, 0 fail/, 'the 10 sleepers and the two built-in probes');
  });

  test('a probe that hangs is killed at 5 s and reported, and the others still report', () => {
    const cwd = consumer({ capabilities: { hung: { probe: 'command', tier: 'fast', run: 'sleep 60', timeout: 600 }, quick: { probe: 'file', path: '.claude' } } });
    const t = Date.now();
    const r = pf(['--hook'], { cwd, input: { cwd } });
    assert.equal(r.status, 0);
    assert.ok(Date.now() - t < 9000, `took ${Date.now() - t} ms`);
    assert.match(r.stdout, /3 pass, 1 fail/);
    assert.match(r.stdout, /- hung: timed out after 5s/);
  });

  test('outside --hook the declared timeout stands', () => assert.match(one({ probe: 'command', run: 'sleep 5', timeout: 1 }).evidence, /timed out after 1s/));
});

describe('the kit-version and single-repo probes', () => {
  test('the plugin registers only preflight at SessionStart, with a timeout above its 20 s run limit', () => {
    const hooks = JSON.parse(read('hooks', 'hooks.json')).hooks.SessionStart.flatMap((g) => g.hooks);
    assert.deepEqual(hooks.map((h) => h.command), ['node "${CLAUDE_PLUGIN_ROOT}/hooks/preflight.mjs" --hook --parent-only']);
    assert.ok(hooks[0].timeout > 20);
  });

  const stamp = (v, dir = '.github/kit/x.mjs', root) => { fs.mkdirSync(path.dirname(path.join(root, dir)), { recursive: true }); fs.writeFileSync(path.join(root, dir), `#!/usr/bin/env node\n// shopify-app-kit v${v}\n`); };
  const withKit = (kit, extra = {}) => consumer(undefined, { raw: JSON.stringify({ ...base, kit, ...extra }) });
  const plugin = (version) => { const d = fs.mkdtempSync(path.join(tmp, 'plugin-')); fs.mkdirSync(path.join(d, '.claude-plugin')); fs.writeFileSync(path.join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'shopify-app-kit', version })); fs.cpSync(path.join(kitRoot, 'schemas'), path.join(d, 'schemas'), { recursive: true }); return d; };
  const kv = (root, version = KIT_VERSION) => { const r = pf(['--json', '--root', root], { env: { CLAUDE_PLUGIN_ROOT: plugin(version) } }); return cap(r, 'kit-version'); };

  test('passes when the manifest, the plugin and every vendored header agree', () => {
    const root = withKit({ schemaVersion: 1, version: KIT_VERSION });
    stamp(KIT_VERSION, '.github/kit/x.mjs', root); stamp(KIT_VERSION, '.claude/hooks/kit/guard-a.sh', root);
    const c = kv(root);
    assert.equal(c.status, 'pass', c.evidence); assert.match(c.evidence, /2 vendored files, manifest valid/);
  });

  test('fails on a plugin older or newer than the manifest, naming the fix', () => {
    const root = withKit({ schemaVersion: 1, version: '0.23.7' });
    assert.match(kv(root, '0.23.6').evidence, /plugin is v0\.23\.6, older than the manifest's kit\.version 0\.23\.7; update the plugin/);
    assert.match(kv(root, '0.24.1').evidence, /newer than the manifest's kit\.version 0\.23\.7; run \/shopify-app-kit:sync/);
    assert.equal(kv(root, '0.23.7').status, 'pass');
  });

  test('fails on a vendored file whose header is stale or missing', () => {
    const root = withKit({ schemaVersion: 1, version: '0.23.7' });
    stamp('0.23.5', '.claude/hooks/kit/guard-a.sh', root);
    fs.mkdirSync(path.join(root, '.github', 'kit'), { recursive: true }); fs.writeFileSync(path.join(root, '.github', 'kit', 'bare.mjs'), 'no header\n');
    const c = kv(root, '0.23.7');
    assert.equal(c.status, 'fail');
    assert.match(c.evidence, /\.claude\/hooks\/kit\/guard-a\.sh is v0\.23\.5, not 0\.23\.7/);
    assert.match(c.evidence, /\.github\/kit\/bare\.mjs has no version header/);
  });

  test('fails when the manifest does not satisfy the schema', () => {
    const c = kv(withKit({ schemaVersion: 1, version: KIT_VERSION }, { apiVersion: { expected: 'soon' } }));
    assert.equal(c.status, 'fail'); assert.match(c.evidence, /manifest \$\.apiVersion\.expected: must match/);
  });

  test('the plugin comes from `claude plugin list` when no plugin root is beside the script', () => {
    const vendoredCopy = path.join(fs.mkdtempSync(path.join(tmp, 'vendored-')), 'preflight.mjs');
    fs.copyFileSync(script, vendoredCopy);
    const root = withKit({ schemaVersion: 1, version: '10.0.0' }); // the stub claude lists shopify-app-kit 9.9.9
    const r = run(process.execPath, [vendoredCopy, '--json', '--root', root], { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_PLUGIN_ROOT: '', GITHUB_ACTIONS: '' } });
    assert.match(cap(r, 'kit-version').evidence, /plugin is v9\.9\.9, older than the manifest's kit\.version 10\.0\.0/);
  });

  test('a vendored copy says when it could not read the plugin or check the schema, never passing silently', () => {
    const vendoredCopy = path.join(fs.mkdtempSync(path.join(tmp, 'vendored-')), 'preflight.mjs');
    fs.copyFileSync(script, vendoredCopy);
    const at = (kit, env) => cap(run(process.execPath, [vendoredCopy, '--json', '--root', withKit({ schemaVersion: 1, version: kit })], { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_PLUGIN_ROOT: '', GITHUB_ACTIONS: '', ...env } }), 'kit-version');
    const ok = at('9.9.9', {});
    assert.equal(ok.status, 'pass'); assert.match(ok.evidence, /schema not checked/);
    const dead = at('9.9.9', { FAKE_CLAUDE_FAIL: '1' });
    assert.equal(dead.status, 'fail'); assert.match(dead.evidence, /plugin version could not be read: claude plugin list failed: boom: no session/);
    assert.match(at('9.9.9', { GITHUB_ACTIONS: 'true' }).evidence, /plugin not checked \(no plugins in CI\)/);
  });

  test('single-repo fails with two consumer checkouts in the session directory, passes with one', () => {
    const parent = fs.mkdtempSync(path.join(tmp, 'two-'));
    const a = consumer(undefined, { parent, name: 'alpha-app' });
    const one = pf(['--hook', '--parent-only'], { cwd: parent, input: { cwd: parent } }).stdout;
    assert.match(one, /: 2 pass, 0 fail/);
    consumer(undefined, { parent, name: 'beta-app' });
    const r = pf(['--hook', '--parent-only'], { cwd: parent, input: { cwd: parent } });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /- single-repo: 2 consumer checkouts under .* \(alpha-app, beta-app\): guards and permission rules are not loaded; start a session with one repository/);
    assert.equal(pf(['--root', a, '--json'], { env: { CLAUDE_PROJECT_DIR: parent } }).status, 1, 'required: preflight exits 1');
    assert.equal(cap(pf(['--root', a, '--json'], { env: { CLAUDE_PROJECT_DIR: a } }), 'single-repo').status, 'pass');
  });
});

describe('preflight tiers, surfaces and exit codes', () => {
  const caps = { fast: { probe: 'file', path: 'nope', fix: 'create it', owner: 'human' }, slow: { probe: 'command', run: 'true' }, forced: { probe: 'command', run: 'true', tier: 'fast' }, opt: { probe: 'file', path: 'nope', required: false } };
  test('fast mode runs the fast tier and reports the full tier as not run; --full runs everything', () => {
    const root = consumer({ capabilities: caps });
    const fast = json(pf(['--json', '--root', root])).consumers[0].capabilities;
    assert.deepEqual(fast.map((c) => c.status), ['fail', 'not run', 'pass', 'fail', 'pass', 'n/a']);
    assert.deepEqual(json(pf(['--json', '--full', '--root', root])).consumers[0].capabilities.map((c) => c.status), ['fail', 'pass', 'pass', 'fail', 'pass', 'n/a']);
  });

  test('a capability outside the current surface is n/a', () => {
    const root = consumer({ capabilities: { s: { probe: 'file', path: 'nope', surfaces: ['session'] }, c: { probe: 'file', path: 'nope', surfaces: ['ci'] } } });
    const statuses = (env) => json(pf(['--json', '--root', root], { env })).consumers[0].capabilities.map((c) => c.status);
    assert.deepEqual(statuses({ GITHUB_ACTIONS: 'true' }), ['n/a', 'fail', 'pass', 'n/a']);
    assert.deepEqual(statuses({}), ['fail', 'n/a', 'pass', 'n/a']);
  });

  test('exit 1 on a failed required capability, 0 when only an optional one failed, 2 on usage or an unreadable manifest', () => {
    const r = pf(['--root', consumer({ capabilities: caps })]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /fix \(human\): create it/);
    assert.match(r.stdout, /fix \(agent, optional\)/);
    assert.match(r.stdout, /2 fail \(1 required\)/);
    assert.equal(pf(['--only', 'opt', '--root', consumer({ capabilities: caps })]).status, 0);
    assert.equal(pf(['--bogus']).status, 2);
    assert.equal(pf(['--only', 'nothing-by-that-name', '--root', consumer({ capabilities: caps })]).status, 2);
    assert.equal(pf(['--root', consumer(undefined, { raw: '{ not json' })]).status, 2);
  });

  test('--can: 0 runnable, 1 not runnable naming the missing capabilities, 2 an unknown lane; it runs the full tier', () => {
    const root = consumer({ capabilities: caps, lanes: { ok: ['slow', 'forced'], blocked: ['fast', 'slow', 'ghost'] } });
    const ok = pf(['--can', 'ok', '--root', root]);
    assert.equal(ok.status, 0); assert.match(ok.stdout, /lane ok: runnable/);
    const blocked = pf(['--can', 'blocked', '--root', root]);
    assert.equal(blocked.status, 1); assert.match(blocked.stdout, /lane blocked: not runnable here \(missing: fast, ghost \(undeclared\)\)/);
    assert.equal(pf(['--can', 'nope', '--root', root]).status, 2);
  });

  test('lane lines: runnable, not runnable, unknown until --full', () => {
    const out = pf(['--root', consumer({ capabilities: caps, lanes: { a: ['forced'], b: ['fast'], c: ['slow'] } })]).stdout;
    for (const l of ['lane a: runnable', 'lane b: not runnable here (missing: fast)', 'lane c: unknown until --full (not run: slow)']) assert.ok(out.includes(l), `${l}\n${out}`);
    const only = pf(['--full', '--only', 'forced', '--root', consumer({ capabilities: caps, lanes: { a: ['forced'], b: ['fast', 'forced'] } })]).stdout;
    assert.match(only, /lane a: runnable/); assert.doesNotMatch(only, /lane b/, 'a lane --only cut is left out, not "unknown until --full"');
  });
});

describe('preflight --hook and secrets', () => {
  test('--hook always exits 0 and stays under 1,500 characters with many failures, printing nothing for passes', () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`cap-${i}`, { probe: 'file', path: `missing-${i}`, fix: `create missing-${i} with a long explanation of how`.repeat(2) }]));
    const cwd = consumer({ capabilities: { ...many, good: { probe: 'file', path: '.claude' } }, lanes: { l: ['cap-1'] } });
    for (const extra of [['--json'], ['--can', 'l']]) { const x = pf(['--hook', ...extra], { input: { cwd } }); assert.ok(x.status === 0 && x.stdout.length <= 1500, `--hook ${extra.join(' ')}`); }
    const r = pf(['--hook'], { input: { cwd } });
    assert.equal(r.status, 0);
    assert.ok(r.stdout.length <= 1500, `${r.stdout.length} characters`);
    assert.match(r.stdout, /^preflight c\d+ \(session, fast tier\): 3 pass, 60 fail/);
    assert.match(r.stdout, /more lines cut/);
    assert.doesNotMatch(r.stdout, /\bgood\b/);
    assert.equal(pf(['--hook', '--root', consumer(undefined, { raw: '{' })]).status, 0);
    assert.equal(pf(['--hook', '--bogus']).status, 0);
  });

  test('an env value never appears in any output mode', () => {
    const root = consumer({ capabilities: { set: { probe: 'env', names: ['PF_SECRET'] }, unset: { probe: 'env', names: ['PF_SECRET', 'PF_NONE'] } }, lanes: { l: ['set', 'unset'] } });
    const env = { PF_SECRET: MARKER };
    for (const args of [[], ['--full'], ['--json'], ['--can', 'l'], ['--can', 'l', '--json']]) {
      const r = pf([...args, '--root', root], { env });
      assert.ok(!`${r.stdout}${r.stderr}`.includes(MARKER), `the value leaked with ${args.join(' ')}`);
    }
    const h = pf(['--hook'], { env, input: { cwd: root } });
    assert.ok(!`${h.stdout}${h.stderr}`.includes(MARKER), 'the value leaked with --hook');
  });
});

describe('preflight manifest resolution', () => {
  test('no manifest anywhere: --hook prints nothing, otherwise one line; exit 0', () => {
    assert.deepEqual([pf([], { cwd: empty }).status, pf([], { cwd: empty }).stdout.trim().split('\n').length], [0, 1]);
    const h = pf(['--hook'], { cwd: empty, input: { cwd: empty } });
    assert.deepEqual([h.status, h.stdout], [0, '']);
  });

  test('a manifest without a preflight section still gets the built-in probes, in --hook and otherwise', () => {
    const root = consumer(undefined);
    const hook = pf(['--hook'], { cwd: root, input: { cwd: root } });
    assert.equal(hook.status, 0); assert.match(hook.stdout, /^preflight c\d+ \(session, fast tier\): 2 pass, 0 fail/);
    assert.match(pf([], { cwd: root, env: { CLAUDE_PROJECT_DIR: root } }).stdout, /kit-version +pass[^\n]*\nsingle-repo +pass/);
  });

  test('from a parent directory each child consumer runs, labelled; --parent-only acts only there', () => {
    const parent = fs.mkdtempSync(path.join(tmp, 'multi-'));
    const a = consumer({ capabilities: { g: { probe: 'guards', fix: 'start the session in the repository' } } }, { parent, name: 'alpha-app' });
    consumer(undefined, { parent, name: 'beta-app' });
    const r = pf(['--hook', '--parent-only'], { cwd: parent, input: { cwd: parent } });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^preflight alpha-app \(session, fast tier\): 1 pass, 2 fail/);
    assert.match(r.stdout, /guard hooks are inactive; fix \(agent\): start the session in the repository/);
    assert.equal(r.stdout.split('single-repo: 2 consumer checkouts').length, 2, 'the shared failure prints once, not once per checkout');
    assert.match(r.stdout, /preflight beta-app \(session, fast tier\): 1 pass, 1 fail/, 'a child without the section gets the built-in probes');
    const plain = pf([], { cwd: parent, env: { CLAUDE_PROJECT_DIR: parent } });
    assert.equal(plain.status, 1);
    assert.match(plain.stdout, /preflight beta-app \(session, fast tier\): 1 pass, 1 fail/);
    assert.equal(pf(['--hook', '--parent-only'], { cwd: a, input: { cwd: a } }).stdout, '', 'inside a consumer the vendored copy speaks, not the plugin');
    assert.match(pf(['--hook'], { cwd: a, input: { cwd: a } }).stdout, /3 pass, 0 fail/);
  });

  test('SHOPIFY_APP_KIT_MANIFEST names the manifest', () => {
    const root = consumer({ capabilities: { f: { probe: 'file', path: '.claude' } } });
    assert.equal(json(pf(['--json'], { cwd: empty, env: { SHOPIFY_APP_KIT_MANIFEST: path.join(root, '.claude', 'shopify-app.json') } })).consumers[0].root, root);
  });
});

describe('the preflight section in the schema and the doctor', () => {
  const section = { capabilities: { node: { probe: 'tool', bin: 'node', min: '20', tier: 'fast', required: true, surfaces: ['session', 'ci'], fix: 'install node 20', owner: 'human' }, api: { probe: 'host', url: 'https://example.com/', expect: [200, 401] }, unit: { probe: 'command', run: 'npm test', cwd: 'web', timeout: 900 } }, lanes: { unit: ['node', 'unit'] } };
  test('the schema accepts the section and rejects a bad probe, tier or owner', () => {
    assert.deepEqual(validate({ ...base, preflight: section }, schema), []);
    for (const [k, v, re] of [['probe', 'magic', /probe: must be one of/], ['tier', 'slow', /tier: must be one of fast \| full/], ['owner', 'bot', /owner: must be one of agent \| human/]]) {
      const errs = validate({ ...base, preflight: { capabilities: { node: { ...section.capabilities.node, [k]: v } } } }, schema);
      assert.ok(errs.some((e) => re.test(e)), JSON.stringify(errs));
    }
  });

  test('the doctor passes a manifest carrying the section', () => {
    const root = consumer(section);
    const env = { ...process.env, PATH: `${empty}${path.delimiter}/usr/bin${path.delimiter}/bin` };
    for (const k of ['CLAUDE_PROJECT_DIR', 'SHOPIFY_APP_KIT_MANIFEST', 'SHOPIFY_APP_KIT_ROOT']) delete env[k];
    const r = run('bash', [path.join(kitRoot, 'hooks', 'doctor.sh')], { input: JSON.stringify({ cwd: root }), env });
    assert.match(r.stdout, /OK \(schema v1/, r.stdout);
    assert.doesNotMatch(r.stdout, /unknown top-level key/);
  });
});

// #233: full-tier command probes run one at a time; a failed command probe leaves its captured output in a file.
describe('preflight command probes run one at a time and keep a failed probe\'s output', () => {
  const timeline = (tier, extra = {}) => {
    const log = path.join(tmp, `timeline-${n++}`);
    const step = (id) => ({ probe: 'command', ...(tier ? { tier } : {}), run: `echo s${id} >> ${log}; sleep 0.4; echo e${id} >> ${log}`, ...extra });
    return { log, capabilities: { a: step('a'), b: step('b') } };
  };
  const lines = (log) => fs.readFileSync(log, 'utf8').trim().split('\n');

  test('--full: two full-tier commands start and end one after the other, in manifest order', () => {
    const { log, capabilities } = timeline();
    pf(['--json', '--full', '--root', consumer({ capabilities })]);
    assert.deepEqual(lines(log), ['sa', 'ea', 'sb', 'eb']);
  });

  test('fast-tier commands, and the other probes, still start at once', () => {
    const { log, capabilities } = timeline('fast');
    pf(['--json', '--full', '--root', consumer({ capabilities })]);
    assert.deepEqual(lines(log), ['sa', 'sb', 'ea', 'eb']);
    const t = Date.now();
    const mixed = { ...timeline().capabilities, slow: { probe: 'host', url: 'https://slow.test/', tier: 'full' } };
    pf(['--json', '--full', '--root', consumer({ capabilities: mixed })]);
    assert.ok(Date.now() - t < 1900, `host probe waited for the commands: ${Date.now() - t} ms`);
  });

  test('--hook runs the fast tier only, with the same 5 s limit', () => {
    const { log, capabilities } = timeline();
    const cwd = consumer({ capabilities });
    pf(['--hook'], { cwd, input: { cwd } });
    assert.ok(!fs.existsSync(log));
  });

  test('a failing or timed-out command names a file holding its captured output; a passing one names none', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'out-'));
    const env = { TMPDIR: dir };
    const failed = one({ probe: 'command', run: 'echo first; echo second >&2; exit 4' }, ['--full'], { env });
    const file = failed.evidence.match(/^exit 4: second \(output: (.+)\)$/)?.[1];
    assert.ok(file, failed.evidence);
    assert.equal(fs.readFileSync(file, 'utf8'), 'first\nsecond\n');
    assert.equal(path.dirname(path.dirname(file)), dir, 'a directory made for the run, under the temp directory');
    assert.match(path.basename(path.dirname(file)), /^kit-preflight-/);
    assert.match(path.basename(file), /^x\.\d+\.log$/);
    const hung = one({ probe: 'command', run: 'echo started; sleep 5', timeout: 1 }, ['--full'], { env });
    assert.match(hung.evidence, /^timed out after 1s: started \(output: .+\)$/);
    const files = (d) => fs.readdirSync(d).flatMap((f) => (fs.statSync(path.join(d, f)).isDirectory() ? files(path.join(d, f)) : [f]));
    assert.equal(files(dir).length, 2);
    const ok = one({ probe: 'command', run: 'echo fine' }, ['--full'], { env });
    assert.equal(ok.evidence, 'fine');
    assert.equal(files(dir).length, 2, 'a pass writes no file');
  });

  test('the file name is made safe for a path, and the file stays out of the consumer', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'out-'));
    const root = consumer({ capabilities: { 'a/../b c': { probe: 'command', run: 'exit 1' } } });
    const r = pf(['--json', '--full', '--root', root], { env: { TMPDIR: dir }, cwd: root });
    const file = json(r).consumers[0].capabilities.find((c) => c.name === 'a/../b c').evidence.match(/\(output: (.+)\)$/)[1];
    assert.equal(path.dirname(path.dirname(file)), dir);
    assert.ok(!fs.readdirSync(root).some((f) => f.startsWith('kit-preflight')));
  });
  test('two consumers\' full-tier commands do not overlap either', () => {
    const parent = fs.mkdtempSync(path.join(tmp, 'two-'));
    const log = path.join(tmp, `timeline-${n++}`);
    for (const id of ['a', 'b']) consumer({ capabilities: { x: { probe: 'command', run: `echo s${id} >> ${log}; sleep 0.4; echo e${id} >> ${log}` } } }, { parent, name: id });
    pf(['--json', '--full'], { cwd: parent });
    assert.deepEqual(lines(log), ['sa', 'ea', 'sb', 'eb']);
  });

  test('--hook prints what it printed before and writes no file, even for a failing fast-tier command', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'out-'));
    const cwd = consumer({ capabilities: { bad: { probe: 'command', tier: 'fast', run: 'echo nope; exit 2' } } });
    const r = pf(['--hook'], { cwd, input: { cwd }, env: { TMPDIR: dir } });
    assert.match(r.stdout, /^- bad: exit 2: nope; fix/m);
    assert.doesNotMatch(r.stdout, /output:/);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test('a 260-character capability name still names a file, cut to 64 characters', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'out-'));
    const ev = cap(pf(['--json', '--full', '--root', consumer({ capabilities: { ['n'.repeat(260)]: { probe: 'command', run: 'echo x; exit 1' } } })], { env: { TMPDIR: dir } }), 'n'.repeat(260)).evidence;
    const file = ev.match(/\(output: (.+)\)$/)[1];
    assert.ok(path.basename(file).startsWith('n'.repeat(64) + '.') && !path.basename(file).startsWith('n'.repeat(65)));
    assert.equal(fs.readFileSync(file, 'utf8'), 'x\n');
  });
  test('when the output cannot be kept, the evidence says so', () => {
    const missing = path.join(tmp, 'no-such-dir');
    const ev = one({ probe: 'command', run: 'echo x; exit 1' }, ['--full'], { env: { TMPDIR: missing } }).evidence;
    assert.equal(ev, 'exit 1: x (output not kept)');
  });
});
