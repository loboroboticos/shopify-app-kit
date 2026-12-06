#!/usr/bin/env node
// shopify-app-kit v0.23.12
// changelog-watch.mjs: opens one issue per run listing the Shopify changelog posts of the last 8 days that announce a
// requirement or a deprecation and that no issue in the repository cites yet. Zero dependencies, no shell.
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=<owner>/<repo> node .github/kit/changelog-watch.mjs
// The workflow that runs it grants `issues: write` and `contents: read`; no secret.
// Selects a post whose category is "Action Required" or "Deprecation announcement", or whose title holds one of the
// whole words required, deprecat*, removed, removal, sunset or must. The feed is text other people write: it is read
// with linear indexOf scans, no post text is copied, a title is cleaned and capped, only
// https://shopify.dev/changelog/<slug> links are used, and no pattern is built from feed text.
// Exit 0: ran (an issue opened, or nothing to list). 1: the feed failed or held no item, a search or the create
// failed. 2: GITHUB_TOKEN or GITHUB_REPOSITORY missing, or GITHUB_API_URL not https.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const FEED_URL = 'https://shopify.dev/changelog/feed.xml';
export const WINDOW_MS = 8 * 24 * 60 * 60 * 1000;
export const MAX_BYTES = 16 * 1024 * 1024;
export const MAX_ITEMS = 5000;
export const MAX_LISTED = 50;
export const MAX_SEARCHES = 200;
export const TITLE_CAP = 140;
const MAX_CATEGORIES = 50, MAX_RAW = 4096, MAX_FILES = 20000, MAX_FILE_BYTES = 1024 * 1024, MAX_CITING = 20;
const CATEGORIES = new Set(['action required', 'deprecation announcement']);
const TITLE_WORDS = /\b(?:required|deprecat\w*|removed|removal|sunset|must)\b/i;
const POST_URL = /^https:\/\/shopify\.dev\/changelog\/[a-z0-9_-]{1,200}$/;
const NOT_PLAIN = /[^\p{L}\p{N} .,:;'"()/+_&-]/gu;
const SLUG_CHAR = /[a-z0-9_-]/;
const PLAIN_NAME = /^[\p{L}\p{N} .,:;'"()/+_&-]+$/u;

// Index of `<name` followed by whitespace or `>` in [from, end), else -1. Each probe moves forward: linear.
function openAt(text, name, from, end) {
  for (let i = text.indexOf(`<${name}`, from); i >= 0 && i < end; i = text.indexOf(`<${name}`, i + 1)) {
    if (/[\s>]/.test(text[i + name.length + 1] ?? '')) return i;
  }
  return -1;
}

// The content of the first <name ...>...</name> in [from, end) as { value, next }, or null when absent or unclosed.
function readTag(text, name, from, end) {
  const i = openAt(text, name, from, end);
  if (i < 0) return null;
  const start = text.indexOf('>', i);
  const close = start < 0 ? -1 : text.indexOf(`</${name}>`, start);
  if (close < 0 || close >= end) return null;
  return { value: text.slice(start + 1, close), next: close + name.length + 3 };
}

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
// Unwraps CDATA and decodes entities once; input is cut to 4 KB first.
export function decode(s) {
  let raw = String(s ?? '').slice(0, MAX_RAW), out = '';
  for (let i = 0; i < raw.length;) {
    const a = raw.indexOf('<![CDATA[', i);
    if (a < 0) { out += raw.slice(i); break; }
    const b = raw.indexOf(']]>', a + 9);
    if (b < 0) { out += raw.slice(i, a) + raw.slice(a + 9); break; }
    out += raw.slice(i, a) + raw.slice(a + 9, b);
    i = b + 3;
  }
  return out.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? ' ';
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  });
}

// A link is used only when its trimmed text is exactly https://shopify.dev/changelog/<slug>.
export const safeUrl = (raw) => { const t = decode(raw).trim(); return POST_URL.test(t) ? t : null; };

// Plain letters, digits and a few marks; no markdown, HTML, @mention, #reference or control character survives.
export function cleanTitle(raw, cap = TITLE_CAP) {
  const plain = decode(raw).normalize('NFC').replace(NOT_PLAIN, ' ').replace(/ {2,}/g, ' ').trim();
  const chars = Array.from(plain);
  return chars.length > cap ? `${chars.slice(0, cap - 3).join('').trimEnd()}...` : plain;
}

// An RFC 822 or ISO 8601 date read strictly; one with no zone is UTC, not the runner's local time. Else NaN.
const MONTHS = 'janfebmaraprmayjunjulaugsepoctnovdec';
const offset = (z) => { const m = /^([+-])(\d{2}):?(\d{2})$/.exec(z ?? ''); return m ? (m[1] === '-' ? -1 : 1) * (m[2] * 60 + +m[3]) * 60000 : 0; };
export function parseDate(raw) {
  const s = decode(raw).trim().slice(0, 100);
  let m = /^(?:[A-Za-z]{3}, *)?(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?(?: (?:GMT|UTC|UT|Z|([+-]\d{4})))?$/.exec(s);
  if (m) { const mo = MONTHS.indexOf(m[2].toLowerCase()); return mo < 0 || mo % 3 ? NaN : Date.UTC(+m[3], mo / 3, +m[1], +m[4], +m[5], +(m[6] ?? 0)) - offset(m[7]); }
  m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) - offset(m[7]) : NaN;
}

// Returns { items, skipped } or throws when the text is not a whole RSS feed or holds no item.
export function parseFeed(text) {
  if (typeof text !== 'string' || !/^\s*(?:<\?xml[^>]*\?>\s*)?<rss[\s>]/.test(text.slice(0, 512))) throw new Error('the feed is not RSS (no <rss> root)');
  const body = text.trimEnd(), channelEnd = body.lastIndexOf('</channel>');
  if (!body.endsWith('</rss>') || channelEnd < 0 || body.slice(channelEnd + 10, -6).trim()) throw new Error('the feed is truncated or malformed (it must end </channel></rss>)');
  const items = [];
  let skipped = 0;
  for (let n = 0, at = 0; n < MAX_ITEMS; n++) {
    const open = openAt(body, 'item', at, channelEnd);
    if (open < 0) break;
    const end = body.indexOf('</item>', open);
    if (end < 0 || end > channelEnd) throw new Error('an <item> is not closed');
    if (openAt(body, 'item', open + 5, end) >= 0) throw new Error('an <item> opens inside another');
    at = end + 7;
    const desc = readTag(body, 'description', open, end);
    const descAt = desc ? openAt(body, 'description', open, end) : -1;
    const block = desc ? body.slice(open, descAt) + body.slice(desc.next, end) : body.slice(open, end);
    const pub = readTag(block, 'pubDate', 0, block.length), atom = readTag(block, 'atom:published', 0, block.length);
    const published = [pub, atom].map((t) => (t ? parseDate(t.value) : NaN)).find(Number.isFinite);
    const link = readTag(block, 'link', 0, block.length), title = readTag(block, 'title', 0, block.length);
    if (!Number.isFinite(published) || !link) { skipped++; continue; }
    const categories = [];
    for (let c = 0, from = 0, t; c < MAX_CATEGORIES && (t = readTag(block, 'category', from, block.length)); c++, from = t.next) {
      categories.push(decode(t.value.slice(0, 200)).replace(/\s+/g, ' ').trim().toLowerCase());
    }
    items.push({ title: title ? title.value.slice(0, MAX_RAW) : '', link: link.value.slice(0, 1024), published, categories });
  }
  if (items.length === 0) throw new Error('the feed held no item');
  return { items, skipped };
}

// The posts to check, newest first, one per URL; an item in the window with an unsafe link is counted in `skipped`.
export function select(items, now) {
  const seen = new Set(), posts = [];
  let skipped = 0;
  for (const it of items.slice(0, MAX_ITEMS)) {
    const age = now - it.published;
    if (age < 0 || age > WINDOW_MS) continue;
    if (!it.categories.some((c) => CATEGORIES.has(c)) && !TITLE_WORDS.test(decode(it.title))) continue;
    const url = safeUrl(it.link);
    if (!url) { skipped++; continue; }
    if (seen.has(url)) continue;
    seen.add(url);
    posts.push({ url, date: new Date(it.published).toISOString().slice(0, 10), published: it.published, title: cleanTitle(it.title) || `changelog ${url.slice(url.lastIndexOf('/') + 1)}` });
  }
  return { posts: posts.sort((a, b) => b.published - a.published), skipped };
}

// True when text holds the URL whole: the next character cannot continue a slug (a `.` counts when a letter follows).
export function cites(text, url) {
  if (typeof text !== 'string') return false;
  for (let i = text.indexOf(url), n = 0; i >= 0 && n < 10000; i = text.indexOf(url, i + 1), n++) {
    const next = text[i + url.length] ?? '', after = text[i + url.length + 1] ?? '';
    if (!SLUG_CHAR.test(next) && !(next === '.' && /[a-z0-9]/i.test(after))) return true;
  }
  return false;
}

// Tracked regular files of the checkout that cite each URL, at most MAX_CITING per URL. A file whose name holds a
// character outside the plain set is skipped and counted.
export function citingFiles(root, urls) {
  const files = new Map(urls.map((u) => [u, []]));
  let names, skipped = 0;
  try { names = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean); } catch { return { files, skipped }; }
  for (const rel of names.slice(0, MAX_FILES)) {
    if (!PLAIN_NAME.test(rel)) { skipped++; continue; }
    let text;
    try {
      const p = path.join(root, rel), st = fs.lstatSync(p);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      text = fs.readFileSync(p, 'utf8');
    } catch { continue; }
    for (const u of urls) { const list = files.get(u); if (list.length < MAX_CITING && cites(text, u)) list.push(rel); }
  }
  return { files, skipped };
}

export function issueFor(posts, left, files, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const lines = [`Shopify changelog posts of the 8 days to ${day} in Action Required or Deprecation announcement, or whose title names a requirement, that no issue here cites yet. Read each post and say whether this app is affected.`, ''];
  for (const p of posts) {
    lines.push(`- ${p.date} \`${p.title}\` ${p.url}`);
    for (const f of files.get(p.url) ?? []) lines.push(`  - cited by \`${f}\``);
  }
  if (left > 0) lines.push('', `${left} more selected post${left === 1 ? ' is' : 's are'} not listed: the list stops at ${MAX_LISTED}.`);
  return { title: `Shopify changelog: ${posts.length} post${posts.length === 1 ? '' : 's'} to check, ${day}`, body: lines.join('\n') };
}

export async function fetchFeed(fetchImpl = fetch) {
  const res = await fetchImpl(FEED_URL, { redirect: 'error', signal: AbortSignal.timeout(60000) });
  if (res.status !== 200) throw new Error(`the feed answered ${res.status}`);
  if (!/xml/i.test(res.headers.get('content-type') ?? '')) throw new Error(`the feed is ${res.headers.get('content-type')}, not XML`);
  const reader = res.body.getReader(), parts = [];
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); throw new Error(`the feed is over ${MAX_BYTES} bytes`); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

export function restClient(token, api = 'https://api.github.com') {
  return async (method, route, body) => {
    const res = await fetch(`${api}/${route}`, { method, signal: AbortSignal.timeout(30000), headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'shopify-app-kit-changelog-watch', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
}

// Whether an issue already cites the URL; throws when the search cannot say.
async function cited(rest, repo, url) {
  let r;
  try { r = await rest('GET', `search/issues?q=${encodeURIComponent(`repo:${repo} is:issue "${url}"`)}&per_page=100`); } catch (e) { throw new Error(`the issue search failed for ${url} (${e.message})`); }
  const { items, incomplete_results: partial, total_count: total } = r.json ?? {};
  if (r.status !== 200 || !Array.isArray(items) || partial !== false) throw new Error(`the issue search failed or was incomplete for ${url} (${r.status})`);
  if (items.some((i) => cites(i.title, url) || cites(i.body, url))) return true;
  if (total > items.length) throw new Error(`the issue search for ${url} matched ${total} issues, more than one page`);
  return false;
}

// deps: { repo, rest(method, route, body) -> { status, json }, fetchFeed() -> text, citing(urls) -> { files, skipped },
// now, pause, log, error }. Searches are spaced by `pause` ms (default 2,100): the search API allows 30 a minute.
export async function main(deps) {
  const { repo, rest, now = Date.now(), pause = 2100, log = console.log, error = console.error } = deps;
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !rest) { error('changelog-watch: set GITHUB_TOKEN, GITHUB_REPOSITORY (<owner>/<repo>) and an https GITHUB_API_URL if any'); return 2; }
  let parsed;
  try { parsed = parseFeed(await (deps.fetchFeed ?? fetchFeed)()); } catch (e) { error(`changelog-watch: ${e.message}`); return 1; }
  const { posts, skipped } = select(parsed.items, now);
  log(`changelog-watch: ${parsed.items.length} items, ${posts.length} selected, ${parsed.skipped + skipped} skipped (no date, no link or a link off shopify.dev/changelog)`);
  const fresh = [];
  let checked = 0;
  try {
    for (const p of posts) {
      if (fresh.length === MAX_LISTED) break;
      if (checked === MAX_SEARCHES) throw new Error(`more than ${MAX_SEARCHES} searches would be needed`);
      if (checked > 0 && pause > 0) await new Promise((ok) => setTimeout(ok, pause));
      checked++;
      if (!(await cited(rest, repo, p.url))) fresh.push(p);
    }
  } catch (e) { error(`changelog-watch: ${e.message}; no issue opened`); return 1; }
  if (fresh.length === 0) { log('changelog-watch: every selected post is already cited; no issue opened'); return 0; }
  const { files, skipped: odd } = (deps.citing ?? ((urls) => citingFiles(process.cwd(), urls)))(fresh.map((p) => p.url));
  if (odd) log(`changelog-watch: ${odd} tracked file name(s) outside the plain character set were not searched`);
  const issue = issueFor(fresh, posts.length - checked, files, now);
  let r;
  try { r = await rest('POST', `repos/${repo}/issues`, { ...issue, labels: ['platform'] }); } catch (e) { r = { status: 0 }; }
  if (r.status !== 201) { error(`changelog-watch: creating the issue failed (${r.status})`); return 1; }
  log(`changelog-watch: opened ${r.json?.html_url ?? 'an issue'} listing ${fresh.length} post(s)`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const token = process.env.GITHUB_TOKEN, api = process.env.GITHUB_API_URL || 'https://api.github.com';
  process.exitCode = await main({ repo: process.env.GITHUB_REPOSITORY, rest: token && api.startsWith('https://') ? restClient(token, api) : null });
}
