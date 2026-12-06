#!/usr/bin/env node
// shopify-app-kit v0.23.12
// changelog-watch.mjs: opens one issue per run listing the Shopify changelog posts of the last 8 days that announce a
// requirement or a deprecation and that no issue in the repository cites yet. Zero dependencies, no shell.
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=<owner>/<repo> node .github/kit/changelog-watch.mjs
// Selects a post whose category is "Action Required" or "Deprecation announcement", or whose title holds one of the
// whole words required, deprecat*, removed, removal, sunset or must. The feed is text other people write: no post
// text is copied, a title is cleaned and capped before it is listed, only https://shopify.dev/changelog/<slug> links
// are used, and no pattern is built from feed text. The token needs only `issues: write`.
// Exit 0: ran (an issue opened, or nothing to list). 1: the feed failed or held no item, a search or the create
// failed. 2: GITHUB_TOKEN or GITHUB_REPOSITORY missing.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const FEED_URL = 'https://shopify.dev/changelog/feed.xml';
export const WINDOW_MS = 8 * 24 * 60 * 60 * 1000;
export const MAX_BYTES = 16 * 1024 * 1024;
export const MAX_ITEMS = 5000;
export const MAX_LISTED = 50;
export const TITLE_CAP = 140;
const MAX_CATEGORIES = 50, MAX_FILES = 20000, MAX_FILE_BYTES = 1024 * 1024, MAX_CITING = 20;
const CATEGORIES = new Set(['action required', 'deprecation announcement']);
const TITLE_WORDS = /\b(?:required|deprecat\w*|removed|removal|sunset|must)\b/i;
const SLUG_PATH = /^\/changelog\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
export function decode(s) {
  return String(s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? ' ';
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  });
}

// A link is used only as https://shopify.dev/changelog/<slug>, rebuilt from its parts; anything else is null.
export function safeUrl(raw) {
  const text = decode(raw).trim();
  let u;
  try { u = new URL(text); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== 'shopify.dev' || u.port || u.username || u.password) return null;
  if (u.search || u.hash || /[?#]/.test(text) || u.pathname.length > 200 || !SLUG_PATH.test(u.pathname)) return null;
  return `https://shopify.dev${u.pathname}`;
}

// Plain letters, digits and a few marks; no markdown, HTML, @mention, #reference, control character or entity survives.
export function cleanTitle(raw, cap = TITLE_CAP) {
  const plain = decode(raw).normalize('NFC').replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N} .,:;'"()/+_-]/gu, ' ').replace(/ {2,}/g, ' ').trim();
  const chars = Array.from(plain);
  return chars.length > cap ? `${chars.slice(0, cap - 3).join('').trimEnd()}...` : plain;
}

const tag = (block, name) => { const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`)); return m ? m[1] : ''; };

// Returns { items, skipped } or throws when the text is not an RSS feed or holds no item.
export function parseFeed(text) {
  if (typeof text !== 'string' || !/^\s*(?:<\?xml[^>]*\?>\s*)?<rss[\s>]/.test(text) || !text.includes('</channel>')) {
    throw new Error('the feed is not RSS (no <rss> root or no </channel>)');
  }
  const items = [], open = /<item[\s>]/g;
  let skipped = 0;
  for (let n = 0; n < MAX_ITEMS; n++) {
    const m = open.exec(text);
    if (!m) break;
    const end = text.indexOf('</item>', m.index);
    if (end < 0) break;
    const block = text.slice(m.index, end);
    open.lastIndex = end;
    const published = Date.parse(decode(tag(block, 'pubDate')).trim()) || Date.parse(decode(tag(block, 'atom:published')).trim());
    const link = tag(block, 'link');
    if (!Number.isFinite(published) || !link) { skipped++; continue; }
    const categories = [], cat = /<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/g;
    for (let c = 0, k; c < MAX_CATEGORIES && (k = cat.exec(block)); c++) categories.push(decode(k[1]).replace(/\s+/g, ' ').trim().toLowerCase());
    items.push({ title: tag(block, 'title'), link, published, categories });
  }
  if (items.length === 0) throw new Error('the feed held no item');
  return { items, skipped };
}

// The posts to check, newest first, one per URL; an item off the window or with an unsafe link is counted in `skipped`.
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

// True when text holds the URL whole (not as the prefix of a longer slug).
export function cites(text, url) {
  if (typeof text !== 'string') return false;
  for (let i = text.indexOf(url), n = 0; i >= 0 && n < 10000; i = text.indexOf(url, i + 1), n++) {
    if (!/[a-z0-9-]/.test(text[i + url.length] ?? '')) return true;
  }
  return false;
}

// Tracked files of the checkout that cite each URL, at most MAX_CITING per URL.
export function citingFiles(root, urls) {
  const found = new Map(urls.map((u) => [u, []]));
  let files;
  try { files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean); } catch { return found; }
  for (const rel of files.slice(0, MAX_FILES)) {
    if (/[`\n\r]/.test(rel)) continue;
    let text;
    try { const p = path.join(root, rel); if (fs.statSync(p).size > MAX_FILE_BYTES) continue; text = fs.readFileSync(p, 'utf8'); } catch { continue; }
    for (const u of urls) { const list = found.get(u); if (list.length < MAX_CITING && cites(text, u)) list.push(rel); }
  }
  return found;
}

export function issueFor(posts, left, citing, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const lines = [`Posts from ${FEED_URL} of the 8 days to ${day} in Action Required or Deprecation announcement, or whose title names a requirement, that no issue here cites yet. Read each post and say whether this app is affected.`, ''];
  for (const p of posts) {
    lines.push(`- ${p.date} \`${p.title}\` ${p.url}`);
    for (const f of citing.get(p.url) ?? []) lines.push(`  - cited by \`${f}\``);
  }
  if (left > 0) lines.push('', `${left} more selected post${left === 1 ? ' was' : 's were'} left out: the list stops at ${MAX_LISTED}. The next run lists them.`);
  return { title: `Shopify changelog: ${posts.length} post${posts.length === 1 ? '' : 's'} to check, ${day}`, body: lines.join('\n') };
}

async function readCapped(res) {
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

export async function fetchFeed() {
  const res = await fetch(FEED_URL, { redirect: 'error', signal: AbortSignal.timeout(60000) });
  if (res.status !== 200) throw new Error(`the feed answered ${res.status}`);
  if (!/xml/i.test(res.headers.get('content-type') ?? '')) throw new Error(`the feed is ${res.headers.get('content-type')}, not XML`);
  return readCapped(res);
}

export function restClient(token, api = 'https://api.github.com') {
  return async (method, route, body) => {
    const res = await fetch(`${api}/${route}`, { method, signal: AbortSignal.timeout(30000), headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'shopify-app-kit-changelog-watch', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
}

// deps: { repo, rest(method, route, body) -> { status, json }, fetchFeed() -> text, citing(urls) -> Map, now, pause, log, error }
// Searches are spaced by `pause` ms (default 2,100): the search API allows 30 a minute.
export async function main(deps) {
  const { repo, rest, now = Date.now(), pause = 2100, log = console.log, error = console.error } = deps;
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !rest) { error('changelog-watch: set GITHUB_TOKEN and GITHUB_REPOSITORY (<owner>/<repo>)'); return 2; }
  let parsed;
  try { parsed = parseFeed(await (deps.fetchFeed ?? fetchFeed)()); } catch (e) { error(`changelog-watch: ${e.message}`); return 1; }
  const { posts, skipped } = select(parsed.items, now);
  log(`changelog-watch: ${parsed.items.length} items, ${posts.length} selected, ${parsed.skipped + skipped} skipped (no date, no link or a link off shopify.dev)`);
  const fresh = [];
  for (const p of posts) {
    if (fresh.length === MAX_LISTED) break;
    if (posts.indexOf(p) > 0 && pause > 0) await new Promise((ok) => setTimeout(ok, pause));
    let r;
    try { r = await rest('GET', `search/issues?q=${encodeURIComponent(`repo:${repo} is:issue "${p.url}"`)}&per_page=50`); } catch (e) { r = { status: 0, json: { message: e.message } }; }
    if (r.status !== 200 || !Array.isArray(r.json?.items)) { error(`changelog-watch: the issue search failed for ${p.url} (${r.status}); no issue opened`); return 1; }
    if (!r.json.items.some((i) => cites(i.title, p.url) || cites(i.body, p.url))) fresh.push(p);
  }
  const checked = posts.indexOf(fresh[fresh.length - 1]) + 1, left = fresh.length === MAX_LISTED ? posts.length - checked : 0;
  if (fresh.length === 0) { log('changelog-watch: every selected post is already cited; no issue opened'); return 0; }
  const issue = issueFor(fresh, left, (deps.citing ?? ((urls) => citingFiles(process.cwd(), urls)))(fresh.map((p) => p.url)), now);
  let r;
  try { r = await rest('POST', `repos/${repo}/issues`, { ...issue, labels: ['platform'] }); } catch (e) { r = { status: 0, json: { message: e.message } }; }
  if (r.status !== 201) { error(`changelog-watch: creating the issue failed (${r.status})`); return 1; }
  log(`changelog-watch: opened ${r.json?.html_url ?? 'an issue'} listing ${fresh.length} post(s)`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const token = process.env.GITHUB_TOKEN;
  process.exitCode = await main({ repo: process.env.GITHUB_REPOSITORY, rest: token ? restClient(token, process.env.GITHUB_API_URL || undefined) : null });
}
