// templates/ is the repo shell a new app starts from. Every template is listed in templates/README.md, every
// placeholder it uses is in the README's documented list, the starter manifest validates against the schema
// once the placeholders are substituted, JSON files parse, YAML files pass a structural check (no dependencies),
// scripts pass a syntax check, every file carries its header comment, the rule seeds and CLAUDE.md stay short,
// and no repo literal appears (test/no-repo-literals.test.mjs walks templates/ too; this file re-asserts it on
// the substituted manifest).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { schema, validate } from './lib/schema-validate.mjs';
import { kitRoot, walk } from './lib/fs.mjs';
import { PLACEHOLDER } from './lib/kit.mjs';

const templatesDir = path.join(kitRoot, 'templates');
const readme = fs.readFileSync(path.join(templatesDir, 'README.md'), 'utf8');

const SUBSTITUTIONS = {
  APP_NAME: 'Example App',
  DEFAULT_BRANCH: 'main',
  PROTECTED_BRANCH: 'main',
  PACKAGE_MANAGER: 'npm',
  SERVER_DIR: '.',
  GITLEAKS_VERSION: '8.24.3',
  GITLEAKS_SHA256: 'a'.repeat(64),
};
const MAX_RULE_LINES = 25;
const MAX_CLAUDE_MD_LINES = 60;

const files = [...walk(templatesDir)].map((f) => path.relative(templatesDir, f).split(path.sep).join('/')).filter((f) => f !== 'README.md').sort();
const read = (f) => fs.readFileSync(path.join(templatesDir, f), 'utf8');
const substitute = (text) => text.replace(PLACEHOLDER, (m, k) => SUBSTITUTIONS[k] ?? m);
const lineCount = (text) => text.split(/\r?\n/).filter((l, i, a) => !(i === a.length - 1 && l === '')).length;

// Structural YAML check, enough for the files here: no tabs, two-space indentation, every line outside a
// block scalar is a comment, a key, a list item or a flow continuation, and the indentation never jumps by
// more than one level except into a list item's nested mapping.
function checkYaml(text, file) {
  const lines = text.split(/\r?\n/);
  let blockIndent = -1; // inside a | or > scalar while indentation exceeds this
  let prevIndent = 0;
  lines.forEach((raw, i) => {
    const n = i + 1;
    assert.ok(!raw.includes('\t'), `${file}:${n} uses a tab`);
    if (raw.trim() === '') return;
    const indent = raw.match(/^ */)[0].length;
    if (blockIndent >= 0) {
      if (indent > blockIndent) return;
      blockIndent = -1;
    }
    const line = raw.trim();
    if (line.startsWith('#')) return;
    assert.equal(indent % 2, 0, `${file}:${n} indentation is not a multiple of two`);
    assert.ok(indent <= prevIndent + 4, `${file}:${n} indentation jumps by more than two levels`);
    const key = line.match(/^(- )?(?:'[^']*'|"[^"]*"|[A-Za-z0-9_.$@{}\[\]\/-]+):(?: |$)(.*)$/);
    const item = line.match(/^- (.*)$/);
    assert.ok(key || item || /^[-\w]/.test(line), `${file}:${n} is not a key, list item or scalar: ${line}`);
    const value = key ? key[2] : item ? item[1] : '';
    // An unquoted {{PLACEHOLDER}} at the start of a value (or inside a flow sequence) is a YAML flow mapping,
    // so the raw template would not parse; block scalars (| and >) are exempt because their content is literal.
    assert.ok(!/(^|[\[,] ?)\{\{[A-Z_]+\}\}/.test(value), `${file}:${n} has an unquoted placeholder in value position; quote it`);
    if (/^[|>][-+]?$/.test(value.trim())) blockIndent = indent;
    for (const q of ['"', "'"]) {
      const count = (line.match(new RegExp(q, 'g')) ?? []).length;
      if (!line.includes('#')) assert.equal(count % 2, 0, `${file}:${n} has an unbalanced ${q}`);
    }
    prevIndent = indent;
  });
}

describe('templates/', () => {
  test('there are templates', () => assert.ok(files.length >= 20, `${files.length} files`));

  test('every template is listed in templates/README.md', () => {
    const missing = files.filter((f) => !readme.includes(`\`${f}\``));
    assert.deepEqual(missing, [], `add a row to the Files table of templates/README.md for each of:\n${missing.join('\n')}`);
  });

  test('every row of templates/README.md names a file that exists', () => {
    const named = [...readme.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]).filter((f) => !f.startsWith('{{'));
    const gone = named.filter((f) => !files.includes(f));
    assert.deepEqual(gone, [], `templates/README.md names templates that do not exist:\n${gone.join('\n')}`);
  });

  test('every placeholder used is documented in templates/README.md, and every documented one is used', () => {
    const documented = [...readme.matchAll(/^\| `\{\{([A-Z][A-Z0-9_]*)\}\}` \|/gm)].map((m) => m[1]);
    assert.ok(documented.length >= 5, 'the README documents the placeholders');
    const undocumented = [];
    for (const f of files) for (const m of read(f).matchAll(PLACEHOLDER)) if (!documented.includes(m[1])) undocumented.push(`${f}: {{${m[1]}}}`);
    assert.deepEqual([...new Set(undocumented)], [], 'add each placeholder to the Placeholders table of templates/README.md');
    for (const p of documented) assert.ok(p in SUBSTITUTIONS, `test/templates.test.mjs has no substitution for {{${p}}}`);
    const used = new Set(files.flatMap((f) => [...read(f).matchAll(PLACEHOLDER)].map((m) => m[1])));
    assert.deepEqual(documented.filter((p) => !used.has(p)), [], 'a documented placeholder that no template uses');
  });

  test('every template carries its header comment naming itself', () => {
    const bare = files.filter((f) => !read(f).slice(0, 1200).includes(path.basename(f)));
    assert.deepEqual(bare, [], 'each template starts with a comment that names the file and what it reads or which test guards it');
  });

  test('the starter manifest validates against the schema after substitution', () => {
    const m = JSON.parse(substitute(read('.claude/shopify-app.json')));
    assert.deepEqual(validate(m, schema), []);
    assert.equal(m.auth.expiringOfflineTokens, true);
    assert.equal(m.billing.method, 'app-pricing');
    assert.deepEqual(m.database, { provider: 'supabase', rls: true });
    assert.equal(m.app.name, 'Example App');
    assert.deepEqual(m.packageManagers, { '.': 'npm' });
    assert.equal(m.kit.version, null);
    for (const handle of Object.values(m.app.handles)) assert.match(handle, /^example/);
  });

  test('JSON templates parse before and after substitution', () => {
    for (const f of files.filter((x) => x.endsWith('.json'))) {
      assert.doesNotThrow(() => JSON.parse(read(f)), `${f} parses as JSON`);
      assert.doesNotThrow(() => JSON.parse(substitute(read(f))), `${f} parses as JSON after substitution`);
    }
  });

  test('settings.json pins the kit marketplace and registers the guards, the bootstrap hook and preflight', () => {
    const s = JSON.parse(read('.claude/settings.json'));
    assert.equal(s.extraKnownMarketplaces['shopify-app-kit'].source.repo, 'loboroboticos/shopify-app-kit');
    assert.equal(s.enabledPlugins['shopify-app-kit@shopify-app-kit'], true);
    // Every guard the kit ships is registered, and nothing else is.
    const shipped = fs.readdirSync(path.join(kitRoot, 'hooks')).filter((n) => /^guard-.*\.sh$/.test(n)).sort();
    assert.deepEqual(shipped, ['guard-migrations.sh', 'guard-package-manager.sh', 'guard-protected-branch.sh', 'guard-shopify-cli.sh']);
    const bash = s.hooks.PreToolUse.filter((h) => h.matcher === 'Bash').flatMap((h) => h.hooks.map((x) => x.command)).join('\n');
    const registered = [...bash.matchAll(/hooks\/kit\/(guard-[a-z-]+\.sh)/g)].map((m) => m[1]).sort();
    assert.deepEqual(registered, shipped, 'the Bash entry registers exactly the guards under hooks/');
    assert.ok(s.hooks.PreToolUse.every((h) => h.hooks.every((x) => x.onFailure === 'block')), 'a guard that times out or crashes blocks (onFailure)');
    // The protected-branch guard also runs on the GitHub MCP tools, whatever the server's name prefix.
    const mcp = s.hooks.PreToolUse.filter((h) => h.matcher !== 'Bash');
    for (const tool of ['mcp__github__merge_pull_request', 'mcp__plugin_github_github__push_files']) {
      assert.ok(mcp.some((h) => new RegExp(`^(?:${h.matcher})$`).test(tool) && h.hooks.some((x) => x.command.includes('hooks/kit/guard-protected-branch.sh'))), tool);
    }
    const start = s.hooks.SessionStart.flatMap((h) => h.hooks.map((x) => x.command));
    assert.ok(start.some((c) => c.includes('kit-bootstrap.sh')));
    const boot = s.hooks.SessionStart.filter((h) => h.hooks.some((x) => x.command.includes('kit-bootstrap.sh')));
    assert.equal(boot.length, 1);
    assert.equal(boot[0].matcher, 'startup', 'the bootstrap runs for the startup source only');
    assert.equal(boot[0].hooks.length, 1, 'nothing else rides on the startup matcher');
    assert.ok(start.includes('node "$CLAUDE_PROJECT_DIR/.github/kit/preflight.mjs" --hook'), 'preflight runs at SessionStart from the vendored copy');
  });

  test('settings.json denies the destructive commands by permission rule, directly and behind a runner', () => {
    const deny = JSON.parse(read('.claude/settings.json')).permissions.deny;
    const wanted = ['prisma migrate reset', '--accept-data-loss', '--force-reset', 'prisma db execute', 'shopify app deploy', 'shopify app release', 'shopify app config use'];
    assert.deepEqual(deny, wanted.map((w) => `Bash(*${w}*)`));
    // A rule is `Bash(*x*)`: `*` leads, so `npx x`, `pnpm exec x` and `cd d && x` match as `x` does.
    const matches = (rule, cmd) => new RegExp(`^${rule.slice(5, -1).split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(cmd);
    for (const w of wanted) for (const cmd of [`${w}`, `npx ${w} --x`, `pnpm exec ${w}`, `cd app && ${w}`]) assert.ok(deny.some((r) => matches(r, cmd)), cmd);
    assert.ok(!deny.some((r) => matches(r, 'npx prisma migrate status')) && !deny.some((r) => matches(r, 'shopify app dev')));
    assert.match(read('.claude/settings.json'), /deploy\.protectedWorkflows/, 'the header says sync fills the workflow rules');
    const sync = fs.readFileSync(path.join(kitRoot, 'skills', 'sync', 'SKILL.md'), 'utf8');
    assert.match(sync, /gh workflow run\*<w>\*/);
    assert.match(sync, /actions\/workflows\/<base>\/dispatches/, 'the REST rule uses the base file name');
    assert.match(sync, /not already there \(keep every existing entry\)/);
    // The deny rules also refuse a command that only mentions a phrase, so no code (fenced block or inline span,
    // wrapped or not, whitespace collapsed) of the sync skill may hold one.
    const codeOf = (md) => [...md.matchAll(/```[\s\S]*?```|`[^`]+`/g)].map((m) => m[0].replace(/\s+/g, ' '));
    const wrapped = ['`npx prisma migrate\n   reset`', '```\nshopify app deploy\n```'];
    for (const w of wanted.slice(0, 1).concat('shopify app deploy')) assert.ok(codeOf(wrapped.join('\n')).some((s) => s.includes(w)), `the scan sees a wrapped or fenced "${w}"`);
    for (const w of wanted) assert.deepEqual(codeOf(sync).filter((s) => s.includes(w)), [], `sync skill step 6 must build "${w}" from parts`);
    assert.match(sync, /`<base>` is the name without its directory; a display name or id gets only the first rule/);
    assert.match(read('README.md'), /refuse any command whose text holds a denied phrase/);
    assert.match(sync, /setup-script\.sh/);
  });

  test('setup-script.sh installs each packageManagers directory without scripts, skips absent ones, then installs the pinned kit', () => {
    const text = read('setup-script.sh');
    assert.match(text, /npm ci --ignore-scripts/);
    assert.match(text, /pnpm install --frozen-lockfile --ignore-scripts/);
    assert.match(text, /\[ -d "\$a" \] \|\| \{ echo "setup: \$a is absent/);
    assert.match(text, /plugin marketplace add "loboroboticos\/shopify-app-kit#v\$kit"/);
    assert.match(text, /plugin install -y shopify-app-kit@shopify-app-kit/);
    assert.match(text, /exit 0\s*$/, 'a failed install never fails the build');
    // Run it against a scratch checkout with stub npm, pnpm and claude on PATH.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(dir, 'calls.log');
    for (const n of ['npm', 'pnpm', 'claude']) fs.writeFileSync(path.join(bin, n), `#!/usr/bin/env bash\necho "$(basename "$0") $PWD $*" >> "${log}"\n`, { mode: 0o755 });
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'web'));
    fs.writeFileSync(path.join(repo, '.claude', 'shopify-app.json'), JSON.stringify({ kit: { version: '9.8.7' }, packageManagers: { '.': 'npm', web: 'pnpm', gone: 'npm' } }));
    const r = spawnSync('bash', [path.join(templatesDir, 'setup-script.sh')], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.replace(dir, ''));
    assert.deepEqual(calls, [
      'npm /repo ci --ignore-scripts',
      'pnpm /repo/web install --frozen-lockfile --ignore-scripts',
      'claude /repo plugin marketplace add loboroboticos/shopify-app-kit#v9.8.7',
      'claude /repo plugin install -y shopify-app-kit@shopify-app-kit',
    ]);
    assert.match(r.stdout, /setup: gone is absent, skipped/);
    // No checkout: one line, no stack trace, exit 0.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-empty-'));
    const n = spawnSync('bash', [path.join(templatesDir, 'setup-script.sh')], { cwd: empty, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(n.status, 0);
    assert.equal(n.stdout.trim(), 'setup: no checkout with .claude/shopify-app.json found; nothing installed');
    assert.equal(n.stderr, '');
  });

  test('YAML templates pass the structural check before and after substitution', () => {
    const yaml = files.filter((x) => /\.ya?ml$/.test(x));
    assert.ok(yaml.length >= 5, 'yaml templates present');
    for (const f of yaml) {
      checkYaml(read(f), f);
      checkYaml(substitute(read(f)), `${f} (substituted)`);
    }
  });

  test('workflows use least privilege, SHA-pinned actions and off-the-hour crons', () => {
    const workflows = files.filter((x) => x.startsWith('.github/workflows/'));
    assert.ok(workflows.length >= 3);
    const minutes = new Set();
    for (const f of workflows) {
      const text = read(f);
      assert.match(text, /^permissions:\n  contents: read/m, `${f} starts its permissions block with contents: read`);
      assert.match(text, /^concurrency:\n  group: /m, `${f} declares a concurrency group`);
      for (const m of text.matchAll(/uses: ([^\s]+)/g)) {
        if (m[1].startsWith('./')) continue;
        assert.match(m[1], /@[0-9a-f]{40}$/, `${f}: ${m[1]} is not pinned by commit SHA`);
      }
      for (const m of text.matchAll(/- cron: '(\d+) /g)) {
        assert.notEqual(m[1], '0', `${f}: cron minute must be off the hour`);
        assert.ok(!minutes.has(m[1]), `${f}: cron minute ${m[1]} is shared with another schedule`);
        minutes.add(m[1]);
      }
      if (text.includes('schedule:')) assert.match(text, /60 days/, `${f}: a scheduled workflow says the platform disables it after 60 days of inactivity`);
    }
  });

  test('ci.yml rehearses migrations from empty and diffs against the schema', () => {
    const text = read('.github/workflows/ci.yml');
    assert.match(text, /workflow_call:/);
    assert.match(text, /prisma migrate deploy/);
    assert.match(text, /prisma migrate diff[\s\S]*--from-url "\$DATABASE_URL"[\s\S]*--to-schema-datamodel[\s\S]*--exit-code/);
    assert.match(text, /--audit-level=high/);
    assert.match(text, /image: postgres/);
  });

  test('secret-scan.yml verifies a pinned checksum and redacts', () => {
    const text = read('.github/workflows/secret-scan.yml');
    assert.match(text, /fetch-depth: 0/);
    assert.match(text, /sha256sum -c/);
    assert.match(text, /\{\{GITLEAKS_VERSION\}\}/);
    assert.match(text, /\{\{GITLEAKS_SHA256\}\}/);
    assert.match(text, /--redact/);
    assert.doesNotMatch(text, /uses: gitleaks\//, 'the binary, not the licensed action');
  });

  test('.gitleaks.toml extends the defaults and has a credentialed-URI rule with reasons on every allowlist entry', () => {
    const text = read('.gitleaks.toml');
    assert.match(text, /\[extend\]\n(#.*\n)*useDefault = true/);
    assert.match(text, /id = "connection-uri-with-credentials"/);
    for (const scheme of ['postgres', 'mysql', 'mongodb', 'redis', 'amqp']) assert.ok(text.includes(scheme), scheme);
    // Every allowlist entry (a quoted path or regex inside a paths/regexes list) is preceded by a comment.
    const lines = text.split(/\r?\n/);
    lines.forEach((l, i) => {
      if (/^\s*'''.*''',?$/.test(l)) assert.match(lines[i - 1], /^\s*#/, `.gitleaks.toml:${i + 1} allowlist entry has no reason above it`);
    });
  });

  test('dependabot.yml groups minor and patch and ignores the framework majors', () => {
    const text = read('.github/dependabot.yml');
    for (const eco of ['github-actions', 'npm', 'docker']) assert.ok(text.includes(`package-ecosystem: ${eco}`), eco);
    assert.match(text, /update-types: \[minor, patch\]/);
    for (const dep of ['@shopify/shopify-app-react-router', '@shopify/shopify-api', '@shopify/shopify-app-session-storage-prisma', 'prisma', '@prisma/client', 'react-router', '@react-router/*', 'typescript']) {
      assert.ok(text.includes(`dependency-name: ${dep.includes('@') ? `'${dep}'` : dep}`), dep);
    }
  });

  test('the work-item issue template carries every executor rung and the irreversibility check', () => {
    const text = read('.github/ISSUE_TEMPLATE/work-item.md');
    for (const rung of ['code only', '`agent:ci`', '`agent:cloud`', '`agent:local`', 'Bootstrap: #__', '`human:decision`', '`human:account`', '`human:legal`']) {
      assert.ok(text.includes(rung), rung);
    }
    assert.match(text, /more than one group\? Split/);
    assert.match(text, /## Irreversibility check/);
    assert.match(text, /real charge/);
  });

  test('the PR, release PR, commit and issue-form templates carry their fields', () => {
    const pr = read('.github/pull_request_template.md');
    for (const h of ['## What changed and why', 'Verified:', 'Not run:', 'Surprises:', 'Closes #__']) assert.ok(pr.includes(h), h);
    const rel = read('.github/PULL_REQUEST_TEMPLATE/release.md');
    const body = rel.replace(/<!--[\s\S]*?-->/, '').trim();
    assert.match(body, /^Verdict:/, 'the verdict sentence comes first');
    for (const h of ['Not run:', 'Roll back:', 'Cannot be undone:']) assert.ok(rel.includes(h), h);
    const commit = read('.github/commit-template.txt');
    assert.match(commit, /under 70 characters/);
    assert.match(commit, /^Refs #__$/m);
    const labelsOf = (f) => [...read(f).matchAll(/^ {6}label: (.+)$/gm)].map((m) => m[1]);
    const common = ['Outcome', 'Acceptance criteria', 'Test plan', 'Done when', 'Lane', 'Required capabilities', 'Touches', 'Blocked by', 'Out of scope', 'Sources'];
    const work = labelsOf('.github/ISSUE_TEMPLATE/work-item.yml');
    assert.deepEqual(work, common);
    const ui = labelsOf('.github/ISSUE_TEMPLATE/ui-item.yml');
    for (const l of [...common, 'Screen', 'Merchant job', 'Primary action', 'States', 'Mobile acceptance criteria', 'Exact copy', 'Owner has seen it']) assert.ok(ui.includes(l), `ui-item.yml: ${l}`);
    for (const f of ['work-item.yml', 'ui-item.yml']) assert.match(read(`.github/ISSUE_TEMPLATE/${f}`), /^name: .+\ndescription: .+\nbody:\n/m, f);
  });

  test('work-item.md is deprecated in the README and the CHANGELOG', () => {
    assert.match(readme, /`\.github\/ISSUE_TEMPLATE\/work-item\.md` \| Deprecated/);
    const log = fs.readFileSync(path.join(kitRoot, 'CHANGELOG.md'), 'utf8');
    const at = log.indexOf('## 0.23.2\n'); // not 0.23.21 and later
    const dep = log.slice(log.indexOf('### Deprecated', at), log.indexOf('### Budget', at));
    assert.match(dep, /ISSUE_TEMPLATE\/work-item\.md/);
  });

  test('.env.example holds placeholders only and marks every variable', () => {
    const text = read('.env.example');
    const assignments = text.split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l));
    assert.ok(assignments.length >= 8);
    for (const a of assignments) {
      const [, value] = a.split('=');
      assert.ok(value === '' || /^<[^>]+>$/.test(value) || /^(true|false|development|read_[a-z_,]+|https:\/\/[a-z.-]*example\.com|postgresql:\/\/<[^>]+>:<[^>]+>@localhost[^ ]*)$/.test(value), `${a}: not a placeholder`);
    }
    for (const marker of ['PUBLIC', 'SECRET', 'LOCAL']) assert.ok(text.includes(`# ${marker}.`), marker);
    assert.match(text, /DIRECT_DATABASE_URL=/);
    assert.match(text, /DEV_DATABASE_FINGERPRINT=/);
    assert.match(text, /@localhost/);
  });

  test('scripts pass a syntax check', () => {
    for (const f of files.filter((x) => x.endsWith('.sh'))) {
      const r = spawnSync('bash', ['-n', path.join(templatesDir, f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stderr}`);
      assert.match(read(f), /^#!\/usr\/bin\/env bash/, `${f} has a bash shebang`);
    }
    for (const f of files.filter((x) => x.endsWith('.mjs'))) {
      const r = spawnSync(process.execPath, ['--check', path.join(templatesDir, f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stderr}`);
    }
  });

  test('kit-bootstrap.sh is remote-only, installs the pinned kit release and the companion, writes the opt-out and never fails the session', () => {
    const text = read('.claude/hooks/kit-bootstrap.sh');
    assert.match(text, /CLAUDE_CODE_REMOTE/);
    assert.match(text, /claude plugin marketplace add "loboroboticos\/shopify-app-kit#v\$pinned"/);
    assert.match(text, /\.kit\.version/);
    assert.match(text, /claude plugin install -y shopify-app-kit@shopify-app-kit/);
    assert.doesNotMatch(text, /marketplace update|plugin update -y|graphifyy|GRAPHIFY_VERSION/, 'no floating update, no graphify install');
    // The marketplace id first, then the bare name a cloud container's built-in directory carries; a line either way.
    assert.match(text, /claude plugin install -y shopify-ai-toolkit@claude-plugins-official [^\n]*\|\| claude plugin install -y shopify-ai-toolkit /);
    assert.match(text, /shopify-ai-toolkit installed;[\s\S]*shopify-ai-toolkit install failed/);
    assert.match(text, /\.config\/shopify-ai-toolkit\/opt-out/);
    assert.match(text, /^exit 0$/m);
    assert.doesNotMatch(text, /set -e/);
    // Outside a remote session it exits 0 immediately.
    const r = spawnSync('bash', [path.join(templatesDir, '.claude/hooks/kit-bootstrap.sh')], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_REMOTE: '' } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });

  test('server/scripts/assert-dev-db.mjs passes its own node --test suite', () => {
    const r = spawnSync(process.execPath, ['--test', path.join(templatesDir, 'server/scripts/assert-dev-db.test.mjs')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  test('kit-bootstrap.sh installs the release kit.version names, never updates, and exits 0', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-bootstrap-home-'));
    const bin = path.join(home, 'bin');
    const proj = path.join(home, 'proj');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.claude', 'shopify-app.json'), JSON.stringify({ kit: { schemaVersion: 1, version: '0.18.0' } }));
    // A fake claude: every call logged; INSTALLED lists the kit; FAIL_ADD names a marketplace add ref that fails.
    fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env bash\necho "$*" >> "${home}/calls"\ncase " $* " in\n  *' plugin list '*) printf 'shopify-ai-toolkit@claude-plugins-official\\n'; [ -z "\${INSTALLED:-}" ] || echo shopify-app-kit@shopify-app-kit ;;\n  *' marketplace add '*) case "$*" in *"\${FAIL_ADD:-@@}"*) exit 1 ;; esac ;;\nesac\n`, { mode: 0o755 });
    const run = (env = {}) => {
      fs.rmSync(path.join(home, 'calls'), { force: true });
      return spawnSync('bash', [path.join(templatesDir, '.claude/hooks/kit-bootstrap.sh')], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: home, CLAUDE_CONFIG_DIR: '', CLAUDE_PROJECT_DIR: proj, CLAUDE_CODE_REMOTE: '1', ...env } });
    };
    const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8');
    const ok = run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^kit-bootstrap: shopify-app-kit v0\.18\.0 installed;/m);
    assert.match(calls(), /^plugin marketplace add loboroboticos\/shopify-app-kit#v0\.18\.0\nplugin install -y shopify-app-kit@shopify-app-kit$/m);
    assert.doesNotMatch(calls(), /marketplace update|plugin update/);
    const failed = run({ FAIL_ADD: '#v0.18.0' });
    assert.equal(failed.status, 0);
    assert.match(failed.stdout, /^kit-bootstrap: shopify-app-kit v0\.18\.0 install failed/m);
    // A failed pinned add with a kit already installed puts the installed version back.
    const cache = path.join(home, 'cache');
    fs.mkdirSync(path.join(cache, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(cache, '.claude-plugin', 'plugin.json'), '{"version":"0.17.0"}');
    fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'shopify-app-kit@shopify-app-kit': [{ scope: 'user', installPath: cache }] } }));
    const restored = run({ FAIL_ADD: '#v0.18.0', INSTALLED: '1' });
    assert.equal(restored.status, 0);
    assert.match(restored.stdout, /^kit-bootstrap: shopify-app-kit v0\.18\.0 install failed/m);
    assert.match(restored.stdout, /^kit-bootstrap: shopify-app-kit v0\.17\.0 restored$/m);
    assert.match(calls(), /marketplace add loboroboticos\/shopify-app-kit#v0\.18\.0\n(?:.*\n)*?plugin marketplace add loboroboticos\/shopify-app-kit#v0\.17\.0\nplugin install -y shopify-app-kit@shopify-app-kit/);
    fs.rmSync(path.join(home, '.claude', 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.claude', 'shopify-app.json'), JSON.stringify({ kit: { schemaVersion: 1, version: null } }));
    const unpinned = run();
    assert.equal(unpinned.status, 0);
    assert.match(unpinned.stdout, /no kit\.version/);
    assert.doesNotMatch(calls(), /marketplace add/);
    fs.rmSync(home, { recursive: true, force: true });
  });

  test('.claudeignore keeps graphify-out/ out of context and says where it lives', () => {
    const text = read('.claudeignore');
    assert.match(text, /^graphify-out\/$/m);
    assert.match(text, /the graph branch/);
    assert.match(text, /\.gitignore/);
    assert.ok(text.split('\n').filter((l) => l && !l.startsWith('#')).every((l) => l === 'graphify-out/'), 'only graphify-out/ is ignored by default');
  });

  test('the rule seeds are short and path-scoped; CLAUDE.md is short and says why', () => {
    const rules = files.filter((x) => x.startsWith('.claude/rules/'));
    assert.deepEqual(rules, ['.claude/rules/billing.md', '.claude/rules/docs.md', '.claude/rules/pr-and-issues.md', '.claude/rules/prisma.md']);
    for (const f of rules) {
      const text = read(f);
      assert.ok(lineCount(text) <= MAX_RULE_LINES, `${f} is ${lineCount(text)} lines; keep it ≤ ${MAX_RULE_LINES}`);
      assert.match(text, /^---\npaths:\n(  - .+\n)+---/, `${f} has a paths: frontmatter`);
    }
    const claudeMd = read('CLAUDE.md');
    assert.ok(lineCount(claudeMd) <= MAX_CLAUDE_MD_LINES, `CLAUDE.md is ${lineCount(claudeMd)} lines; keep it ≤ ${MAX_CLAUDE_MD_LINES}`);
    assert.match(claudeMd, /under 200 lines/);
    assert.match(claudeMd, /\.claude\/rules/);
  });

  test('the docs-consistency test reads the docs.* manifest keys and repairs in every message', () => {
    const text = read('test/docs-consistency.test.mjs');
    for (const k of ['docs.mapFile', 'docs.mapHeading', 'docs.adrDir']) assert.ok(text.includes(k), k);
    assert.match(text, /KNOWN_UNMAPPED = \[\]/);
    assert.match(text, /only shrink/);
    assert.match(text, /add a row to/);
    assert.match(text, /delete superseded or dated text in this PR/);
  });

  test('the ADR seeds name every decision a new app takes first', () => {
    const text = read('docs/adr/SEEDS.md');
    for (const seed of ['isolation model', 'Code disposition', 'Forbidden patterns', 'Schema ownership', 'Isolation canary', 'Tenant provisioning', 'Webhook intake', 'Principal', 'MCP auth substrate', 'Deployment target', 'Billing method', 'Distribution', 'Branch model']) assert.ok(text.includes(seed), seed);
    const adr = read('docs/adr/0000-template.md');
    assert.match(adr, /^---\nstatus: .*\ndate: .*\ndeciders: .*\n---/);
    for (const section of ['## Context', '## Decision', '## Consequences']) assert.ok(adr.includes(section), section);
  });

  // hooks/kit-pr-check.yml is vendored beside these templates; test/pr-check.test.mjs dry-runs its script.
  test('kit-pr-check.yml: two triggers, one job, drafts skipped, default-branch code only, statuses the sole write', () => {
    const file = 'hooks/kit-pr-check.yml';
    const text = fs.readFileSync(path.join(kitRoot, file), 'utf8');
    checkYaml(text, file);
    const on = text.slice(text.indexOf('\non:\n'), text.indexOf('\npermissions:'));
    assert.deepEqual([...on.matchAll(/^  ([a-z_]+):$/gm)].map((m) => m[1]), ['pull_request_target', 'issue_comment'], 'both take the workflow file from the base branch');
    assert.match(on, /^  issue_comment:\n    types: \[created\]$/m);
    assert.match(text, /^    if: \(github\.event\.pull_request \|\| github\.event\.issue\.pull_request\)/m, 'comments on PRs only');
    assert.match(text, /^permissions: \{\}$/m, 'no workflow-level permissions');
    const jobs = text.slice(text.indexOf('\njobs:\n'));
    assert.deepEqual([...jobs.matchAll(/^  ([a-z-]+):$/gm)].map((m) => m[1]), ['check'], 'one job');
    assert.match(jobs, /^    if: .*!github\.event\.pull_request\.draft$/m, 'drafts skipped');
    const perms = /^    permissions:\n((?:      .*\n)+)/m.exec(jobs)[1].trim().split(/\n\s*/);
    assert.deepEqual(perms.filter((l) => !l.endsWith(': read')), ['statuses: write'], 'statuses: write is the only write');
    assert.match(jobs, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/, 'checks out the default branch');
    assert.match(jobs, /persist-credentials: false/);
    assert.match(jobs, /sparse-checkout: \|\n\s+\.github\/kit\n\s+\.claude\/shopify-app\.json\n/);
    assert.equal((jobs.match(/^\s+(?:- )?run: /gm) ?? []).length, 1);
    assert.match(jobs, /^        run: node \.github\/kit\/pr-check\.mjs$/m, 'the run line holds no event text');
    assert.doesNotMatch(jobs, /npm |npx |pnpm |install/, 'nothing installed');
    for (const m of text.matchAll(/^\s+- uses: ([^\s]+)/gm)) assert.match(m[1], /@[0-9a-f]{40}$/, `${m[1]} pinned by SHA`);
  });

  // Repo literals: test/no-repo-literals.test.mjs walks templates/ with the forbidden list.
  test('no substituted template keeps an unsubstituted placeholder', () => {
    for (const f of files) assert.equal(substitute(read(f)).match(PLACEHOLDER), null, `${f} keeps a placeholder the substitution table does not know`);
  });
});
