#!/usr/bin/env node
// shopify-app-kit v0.23.13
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

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
// Decodes the five XML entities and character references once. Any other entity, such as one a DOCTYPE declares,
// becomes a space: it is never expanded.
export function decode(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e] ?? ' ';
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  });
}

// A link is used only when its trimmed text is exactly https://shopify.dev/changelog/<slug>.
export const safeUrl = (text) => { const t = String(text ?? '').trim(); return POST_URL.test(t) ? t : null; };

// Plain letters, digits and a few marks; no markdown, HTML, @mention, #reference or control character survives.
export function cleanTitle(text, cap = TITLE_CAP) {
  const plain = String(text ?? '').normalize('NFC').replace(NOT_PLAIN, ' ').replace(/ {2,}/g, ' ').trim();
  const chars = Array.from(plain);
  return chars.length > cap ? `${chars.slice(0, cap - 3).join('').trimEnd()}...` : plain;
}

// An RFC 822 or ISO 8601 date read strictly; one with no zone is UTC, not the runner's local time. A date that
// cannot exist (31 Feb, hour 25, month 13) is NaN.
const MONTHS = 'janfebmaraprmayjunjulaugsepoctnovdec';
const offset = (z) => { const m = /^([+-])(\d{2}):?(\d{2})$/.exec(z ?? ''); return m ? (m[1] === '-' ? -1 : 1) * (m[2] * 60 + +m[3]) * 60000 : 0; };
function utc(y, mo, d, h, mi, sec, zone) {
  if (!(mo >= 0 && mo <= 11 && d >= 1 && h <= 23 && mi <= 59 && sec <= 59)) return NaN;
  const t = Date.UTC(y, mo, d, h, mi, sec);
  return new Date(t).getUTCDate() === d ? t - offset(zone) : NaN;
}
export function parseDate(text) {
  const s = String(text ?? '').trim().slice(0, 100);
  let m = /^(?:[A-Za-z]{3}, *)?(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?(?: (?:GMT|UTC|UT|Z|([+-]\d{4})))?$/.exec(s);
  if (m) { const mo = MONTHS.indexOf(m[2].toLowerCase()); return mo < 0 || mo % 3 ? NaN : utc(+m[3], mo / 3, +m[1], +m[4], +m[5], +(m[6] ?? 0), m[7]); }
  m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  return m ? utc(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0), m[7]) : NaN;
}

const FIELDS = new Set(['title', 'link', 'pubDate', 'atom:published', 'category']);
const NAME = /[A-Za-z_][\w.:-]*/y;

// Reads the feed in one pass: a tokenizer (comments, CDATA, processing instructions, a DOCTYPE, tags, text) and a
// stack of open elements. An item's fields are the text of its direct children. Every scan starts where the last
// ended, so no part of the feed is read twice. Returns { items, skipped }; throws on anything not a well-formed
// <rss><channel> document, on more than MAX_ITEMS items, or on no item.
export function parseFeed(text) {
  if (typeof text !== 'string') throw new Error('the feed is not text');
  const stack = [], items = [], fail = (why) => { throw new Error(`the feed is malformed: ${why}`); };
  const upto = (s, from, what) => { const j = text.indexOf(s, from); return j < 0 ? fail(`an unclosed ${what}`) : j; };
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0, rooted = false, channel = false, item = null, field = null, skipped = 0;
  const collecting = () => field && stack.at(-1) === field.el && field.text.length < MAX_RAW;
  const add = (chunk) => { field.text += chunk.slice(0, MAX_RAW - field.text.length); };
  while (i < text.length) {
    const lt = text.indexOf('<', i), stop = lt < 0 ? text.length : lt;
    if (stop > i) {
      if (!stack.length && text.slice(i, stop).trim()) fail('text outside the root');
      if (collecting()) add(decode(text.slice(i, Math.min(stop, i + MAX_RAW))));
      i = stop;
    } else if (text.startsWith('<!--', i)) i = upto('-->', i + 4, 'comment') + 3;
    else if (text.startsWith('<![CDATA[', i)) {
      if (!stack.length) fail('CDATA outside the root');
      const j = upto(']]>', i + 9, 'CDATA section');
      if (collecting()) add(text.slice(i + 9, Math.min(j, i + 9 + MAX_RAW)));
      i = j + 3;
    } else if (text.startsWith('<?', i)) i = upto('?>', i + 2, 'processing instruction') + 2;
    else if (text.startsWith('<!DOCTYPE', i)) {
      if (rooted) fail('a DOCTYPE after the root');
      let j = i + 9;
      for (let q; (q = text[j]) !== '>'; j++) {
        if (q === undefined) fail('an unclosed DOCTYPE');
        if (q === '"' || q === "'") j = upto(q, j + 1, 'DOCTYPE literal');
        else if (q === '[') j = upto(']', j + 1, 'DOCTYPE internal subset');
      }
      i = j + 1;
    } else if (text[i + 1] === '/') {
      const j = upto('>', i + 2, 'close tag'), name = text.slice(i + 2, j).trim(), el = stack.pop();
      if (el !== name) fail(`</${name.slice(0, 40)}> closes <${String(el).slice(0, 40)}>`);
      if (field && name === field.el && stack.at(-1) === 'item') {
        const v = field.text;
        if (name === 'category') { if (item.categories.length < MAX_CATEGORIES) item.categories.push(v.slice(0, 200).replace(/\s+/g, ' ').trim().toLowerCase()); }
        else item[name] = v;
        field = null;
      } else if (item && name === 'item' && stack.length === 2) {
        const published = [item.pubDate, item['atom:published']].map(parseDate).find(Number.isFinite);
        if (Number.isFinite(published) && item.link) items.push({ title: item.title, link: item.link, published, categories: item.categories });
        else skipped++;
        item = null;
      }
      i = j + 1;
    } else {
      NAME.lastIndex = i + 1;
      const name = NAME.exec(text)?.[0] ?? fail('a tag with no name');
      let j = i + 1 + name.length;
      for (let q; (q = text[j]) !== '>'; j++) {
        if (q === undefined) fail(`an unclosed <${name.slice(0, 40)}> tag`);
        if (q === '"' || q === "'") j = upto(q, j + 1, 'attribute value');
      }
      const empty = text[j - 1] === '/', parent = stack.at(-1);
      if (!stack.length) { if (rooted) fail('a second root'); if (name !== 'rss') fail(`the root is <${name.slice(0, 40)}>, not <rss>`); rooted = true; }
      if (name === 'channel' && parent === 'rss' && stack.length === 1) channel = true;
      if (name === 'item' && parent === 'channel' && stack.length === 2 && !empty) {
        if (items.length + skipped === MAX_ITEMS) fail(`more than ${MAX_ITEMS} items`);
        item = { title: '', link: '', pubDate: '', 'atom:published': '', categories: [] };
      }
      if (!empty) {
        if (item && parent === 'item' && stack.length === 3 && FIELDS.has(name)) field = { el: name, text: '' };
        stack.push(name);
      }
      i = j + 1;
    }
  }
  if (stack.length) fail(`<${stack.at(-1).slice(0, 40)}> is not closed`);
  if (!rooted || !channel) throw new Error('the feed is not RSS (no <rss> root with a <channel>)');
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
    if (!it.categories.some((c) => CATEGORIES.has(c)) && !TITLE_WORDS.test(it.title)) continue;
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
