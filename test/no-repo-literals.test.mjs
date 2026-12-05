// The kit is generic developer tooling. Nothing repo-specific (store handles, app client ids, hosting app names,
// business or product names, real workflow ids) may land here. Fixtures use invented names.
// Scans every file in the repo (excluding node_modules, .git and this test). Private names are matched by hash
// so the kit's public source never spells them out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { kitRoot, walk } from './lib/fs.mjs';

const self = fileURLToPath(import.meta.url);

// Generic hosts that betray a real store or deployment, spelled out.
const FORBIDDEN = ['myshopify.com', 'fly.dev'];

// Private product, owner and id terms, kept as [length, first 16 hex of sha256(NFC lowercase term)] so this
// public test never names them. To add one: node -e "console.log(require('crypto').createHash('sha256')
// .update('<term>'.normalize('NFC').toLowerCase()).digest('hex').slice(0, 16))" and its length.
const FORBIDDEN_HASHED = [
  [15, 'abc7e65fc267770b'],
  [14, '359a6ba21b793fe0'],
  [11, '0402b16e21ec6ae2'],
  [10, 'e3e6abdc7ec7fd23'],
  [9, '680789d1fdf08148'],
  [3, 'e0a66dd065522cf4'],
  [6, 'd5e7d945ccf8829e'],
  [6, '1f9fc9efc1f5462e'],
  [8, '0bb865860b1f3e5a'],
  [8, 'edb55bba993bd616'],
  [8, '294555a37002060d'],
  [11, '09049c4615162561'],
  // The separator-free form of a hyphenated or dotted term above (a spelling without separators).
  [12, '90306b3689eb481b'],
  // Two app client ids (32 characters).
  [32, 'd8b2bfdaf32cc312'],
  [32, 'c8466ff7a81f90c4'],
];
// An app client id is 32 characters; that length is windowed whether or not an entry has it, so a hashed id
// added later is found inside a longer run.
const CLIENT_ID_LENGTH = 32;
const digest = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
// Every hashed term is made of these characters, so only runs of them are windowed.
const RUN = /[a-z0-9\u00c0-\u024f.-]+/g;

// privateTermHits(text, table): line and hash of every window of `text` matching a table entry, 32 characters included.
export function privateTermHits(text, table = FORBIDDEN_HASHED) {
  const hashes = new Set(table.map(([, h]) => h));
  const lengths = [...new Set([...table.map(([n]) => n), CLIENT_ID_LENGTH])];
  const hits = [];
  const norm = text.normalize('NFC').toLowerCase();
  for (const m of norm.matchAll(RUN)) {
    const run = m[0];
    for (const n of lengths) {
      for (let i = 0; i + n <= run.length; i++) {
        const h = digest(run.slice(i, i + n));
        if (hashes.has(h)) hits.push({ line: norm.slice(0, m.index + i).split('\n').length, hash: h });
      }
    }
  }
  return hits;
}

test('no repo-specific literals anywhere in the kit', () => {
  const hits = [];
  for (const file of walk(kitRoot)) {
    if (file === self) continue;
    const text = fs.readFileSync(file, 'utf8').normalize('NFC').toLowerCase();
    for (const term of FORBIDDEN) {
      const needle = term.normalize('NFC').toLowerCase();
      let idx = text.indexOf(needle);
      while (idx !== -1) {
        const line = text.slice(0, idx).split('\n').length;
        hits.push(`${path.relative(kitRoot, file)}:${line} contains "${term}"`);
        idx = text.indexOf(needle, idx + needle.length);
      }
    }
    for (const { line, hash } of privateTermHits(text)) hits.push(`${path.relative(kitRoot, file)}:${line} contains a private term (hash ${hash})`);
  }
  assert.deepEqual(hits, [], `repo-specific literals found:\n${hits.join('\n')}`);
});

test('the fixtures use invented names', () => {
  const dir = path.join(kitRoot, 'test', 'fixtures', 'manifests');
  for (const f of fs.readdirSync(dir)) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const handle of Object.values(m.app.handles ?? {})) assert.match(handle, /^(example|sample)/, `${f} handle ${handle}`);
  }
});

test('no private term in the commit messages of the PR range', (t) => {
  const git = (...a) => execFileSync('git', a, { cwd: kitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let log;
  try {
    const base = process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : 'origin/main';
    log = git('log', '--format=%B', `${base}..HEAD`);
  } catch {
    // Relies on CI checking out full history (fetch-depth: 0) so origin/<base> exists; locally it skips.
    return t.skip('no origin/main to take the range from');
  }
  const hits = [...privateTermHits(log), ...FORBIDDEN.filter((f) => log.toLowerCase().includes(f))];
  assert.deepEqual(hits, [], 'a commit message in the PR range names a private term; reword it');
});

test('windows: 32-character and separator-free spellings are found (invented terms)', () => {
  const entry = (term) => [term.length, digest(term)];
  const id = 'q7x2k9m4v8c1b5n3z6p0l2d9f4h8j1a7';
  assert.equal(privateTermHits(`client_id: zz${id}zz`, [entry(id)]).length, 1);
  const hexId = '0123456789abcdef0123456789abcdef'; // invented; flagged when its hash is in a copy of the list
  assert.equal(privateTermHits(`id=${hexId}`, [...FORBIDDEN_HASHED, entry(hexId)]).length, 1);
  assert.equal(privateTermHits(`id=${hexId}`).length, 0);
  const table = [entry('acme-widget'), entry('acmewidget')];
  assert.equal(privateTermHits('see Acme-Widget and ACMEWIDGET', table).length, 2);
  assert.equal(privateTermHits('see acme widget here', table).length, 0);
});
