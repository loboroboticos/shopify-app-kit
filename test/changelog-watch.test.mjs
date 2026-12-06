// scripts/changelog-watch.mjs opens one issue per run for the Shopify changelog posts of the last 8 days that announce
// a requirement or a deprecation and no issue cites yet. Feed text is untrusted: it is cleaned, capped and never copied.
// The saved feed is 16 real items read 2026-12-06 with their descriptions cut; the REST client is a stub.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kitRoot } from './lib/fs.mjs';
import { KIT_VERSION } from './lib/kit.mjs';
import { main, parseFeed, parseDate, select, cleanTitle, safeUrl, cites, citingFiles, fetchFeed, WINDOW_MS, MAX_BYTES, MAX_LISTED, MAX_SEARCHES } from '../scripts/changelog-watch.mjs';

const saved = fs.readFileSync(path.join(kitRoot, 'test', 'fixtures', 'changelog', 'feed.xml'), 'utf8');
const NOW = Date.parse('2026-12-06T07:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const rfc = (ms) => new Date(ms).toUTCString().replace('GMT', '+0000');
const item = ({ title = 'A post', at = NOW - DAY, cats = ['API'], link = 'https://shopify.dev/changelog/a-post', date } = {}) =>
  `<item><title>${title}</title><description><![CDATA[ <p>Body text @someone #12</p> ]]></description><pubDate>${date ?? rfc(at)}</pubDate>${cats.map((c) => `<category>${c}</category>`).join('')}<link>${link}</link></item>`;
const feed = (...items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items.join('\n')}</channel></rss>`;
const picked = (...items) => select(parseFeed(feed(...items)).items, NOW).posts;
const titled = (title) => picked(item({ title, cats: ['Action Required'] }))[0].title;

// A stub REST client: `cited` maps a URL to the issue that cites it; `failSearch`/`failCreate` make a call fail.
// `search` overrides the search answer's fields (incomplete_results, total_count).
function stub({ cited = {}, failSearch = false, failCreate = false, search = {} } = {}) {
  const calls = [];
  const rest = async (method, route, body) => {
    calls.push({ method, route, body });
    if (method === 'GET') {
      if (failSearch === true || (typeof failSearch === 'number' && calls.length === failSearch)) return { status: 403, json: { message: 'rate limited' } };
      const q = decodeURIComponent(route.slice(route.indexOf('q=') + 2));
      const items = Object.entries(cited).filter(([u]) => q.includes(u.slice(0, 40))).map(([, i]) => i);
      return { status: 200, json: { total_count: items.length, incomplete_results: false, items, ...search } };
    }
    if (failCreate) throw new Error('socket hang up');
    return { status: 201, json: { html_url: 'https://github.com/o/r/issues/9' } };
  };
  return { rest, calls, created: () => calls.filter((c) => c.method === 'POST').map((c) => c.body) };
}
const quiet = { log: () => {}, error: () => {} };
const run = (text, s = stub(), extra = {}) => main({ repo: 'o/r', rest: s.rest, now: NOW, pause: 0, fetchFeed: async () => text, citing: (urls) => ({ files: new Map(urls.map((u) => [u, []])), skipped: 0 }), ...quiet, ...extra });

describe('the saved feed', () => {
  test('parses every item and selects the four Action Required posts of the 8 days', () => {
    const { items, skipped } = parseFeed(saved);
    assert.equal(items.length, 16);
    assert.equal(skipped, 0);
    assert.deepEqual(select(items, NOW).posts.map((p) => p.date), ['2026-12-03', '2026-12-02', '2026-12-02', '2026-12-01']);
  });
  test('opens one issue labelled platform whose title holds no feed text', async () => {
    const s = stub();
    assert.equal(await run(saved, s), 0);
    const [issue] = s.created();
    assert.equal(issue.title, 'Shopify changelog: 4 posts to check, 2026-12-06');
    assert.deepEqual(issue.labels, ['platform']);
    assert.match(issue.body, /^- 2026-12-03 `App security updates: New protections on the way` https:\/\/shopify\.dev\/changelog\/app-security-updates-new-protections-on-the-way$/m);
    assert.ok(!issue.body.includes('trimmed'), 'no post text is copied');
    assert.ok(!issue.body.includes('feed.xml'), 'the intro cites no changelog URL, so a post slugged feed is not judged cited');
  });
});

describe('the window', () => {
  test('includes a post exactly 8 days old and excludes one 1 ms older or in the future', () => {
    assert.equal(picked(item({ title: 'Must act', at: NOW - WINDOW_MS })).length, 1);
    assert.equal(picked(item({ title: 'Must act', at: NOW - WINDOW_MS - 1 })).length, 0);
    assert.equal(picked(item({ title: 'Must act', at: NOW + DAY })).length, 0);
  });
  test('falls back to atom:published and skips an item with no date', () => {
    const atom = `<item><title>Must act</title><pubDate>soon</pubDate><atom:published>${new Date(NOW - DAY).toISOString()}</atom:published><link>https://shopify.dev/changelog/x</link></item>`;
    const { items, skipped } = parseFeed(feed(atom, item({ date: 'never' })));
    assert.equal(items.length, 1);
    assert.equal(skipped, 1);
  });
  test('reads a date with no zone as UTC whatever the runner zone', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      assert.equal(parseDate('Fri, 04 Dec 2026 20:00:00'), Date.UTC(2026, 11, 4, 20));
      assert.equal(parseDate('2026-12-04T20:00:00'), Date.UTC(2026, 11, 4, 20));
      assert.equal(parseDate('Fri, 04 Dec 2026 20:00:00 -0500'), Date.UTC(2026, 11, 5, 1));
      for (const bad of ['31 Feb 2026 10:00:00 +0000', '04 Dec 2026 25:00:00 +0000', '04 Dec 2026 10:60:00 +0000', '2026-13-01T00:00:00Z', '2026-02-30T00:00:00Z', 'soon +0000']) {
        assert.ok(Number.isNaN(parseDate(bad)), bad);
      }
    } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
  });
});

describe('the selection', () => {
  test('selects Action Required and Deprecation announcement in every form, not Breaking API Change alone', () => {
    for (const cats of [['Action Required'], ['action  required'], ['<![CDATA[Action Required]]>'], ['Deprecation announcement'], ['DEPRECATION ANNOUNCEMENT']]) {
      assert.equal(picked(item({ title: 'Plain', cats })).length, 1, cats[0]);
    }
    assert.equal(picked(`<item><title>Plain</title><pubDate>${rfc(NOW - DAY)}</pubDate><category domain="x">Action Required</category><link>https://shopify.dev/changelog/a</link></item>`).length, 1);
    assert.equal(picked(item({ title: 'Plain', cats: ['Breaking API Change'] })).length, 0);
    assert.equal(picked(item({ title: 'Plain', cats: ['Action Required now'] })).length, 0, 'the category name is exact');
  });
  test('selects each whole title word and skips the near misses', () => {
    for (const t of ['Field required', 'Deprecated field', 'Deprecation of X', 'X removed', 'Removal of X', 'Sunset of X', 'Apps must act']) assert.equal(picked(item({ title: t })).length, 1, t);
    for (const t of ['Mustard support', 'Unremoved items', 'Requirements page', 'Sunsetting nothing']) assert.equal(picked(item({ title: t })).length, 0, t);
  });
  test('lists a URL the feed repeats once', () => {
    assert.equal(picked(item({ title: 'Must act' }), item({ title: 'Must act again' })).length, 1);
  });
});

describe('a title from the feed', () => {
  test('loses markdown, HTML, mentions, references and control characters', () => {
    assert.equal(cleanTitle('`code` **bold** [a](https://x.y)'), 'code bold a (https://x.y)');
    assert.equal(titled('&lt;b&gt;x&lt;/b&gt; &amp; y'), 'b x /b & y');
    assert.equal(titled('A &amp; B'), 'A & B');
    assert.equal(cleanTitle('ping @someone about #123 and owner/repo#4'), 'ping someone about 123 and owner/repo 4');
    assert.equal(cleanTitle('one\ntwo\u0000three‮four'), 'one two three four');
    assert.equal(titled('&amp;lt;script&amp;gt;'), '&lt;script&gt;', 'decoded once; it sits in a code span, so it shows as typed');
  });
  test('is capped at 140 characters', () => {
    const t = cleanTitle('Must '.repeat(100));
    assert.equal(Array.from(t).length, 140);
    assert.ok(t.endsWith('...'));
  });
  test('falls back to the slug when nothing printable is left', () => {
    assert.equal(picked(item({ title: '@@@ ### ``', cats: ['Action Required'], link: 'https://shopify.dev/changelog/odd-one' }))[0].title, 'changelog odd-one');
  });
});

describe('a link from the feed', () => {
  test('is used only as https://shopify.dev/changelog/<slug>, in every slug shape the feed uses', () => {
    for (const slug of ['a-b-1', 'allowed_sources-now-supports-bucket-paths-for-shared-storage-hosts', 'a--b', '-a', 'a-', '_a_']) {
      assert.equal(safeUrl(` https://shopify.dev/changelog/${slug}\n`), `https://shopify.dev/changelog/${slug}`, slug);
    }
    const underscore = parseFeed(saved).items.filter((i) => i.link.includes('_'));
    assert.ok(underscore.length >= 2 && underscore.every((i) => safeUrl(i.link)), 'the saved feed\'s underscore slugs are used');
    for (const bad of ['https://shopify.dev:443/changelog/a', 'https://@shopify.dev/changelog/a', 'https://Shopify.dev/changelog/a', 'https://shopify.dev/changelog/A', 'https://shopify.dev/changelog/', 'http://shopify.dev/changelog/a', 'https://shopify.dev.evil.com/changelog/a', 'https://evil.com/changelog/a', 'https://shopify.dev/docs/a',
      'https://shopify.dev/changelog/a?x=1', 'https://shopify.dev/changelog/a#x', 'https://shopify.dev:444/changelog/a', 'https://u@shopify.dev/changelog/a', 'javascript:alert(1)']) {
      assert.equal(safeUrl(bad), null, bad);
    }
  });
  test('off shopify.dev skips the post', () => {
    assert.equal(picked(item({ title: 'Must act', link: 'https://evil.com/changelog/a' })).length, 0);
  });
});

describe('a post already cited', () => {
  const url = 'https://shopify.dev/changelog/a-post';
  test('by an open or a closed issue is not listed, and nothing is opened', async () => {
    for (const state of ['open', 'closed']) {
      const s = stub({ cited: { [url]: { state, title: 't', body: `See ${url}.` } } });
      assert.equal(await run(feed(item({ title: 'Must act' })), s), 0);
      assert.equal(s.created().length, 0, state);
    }
  });
  test('only as the prefix of a longer slug is still listed', async () => {
    const s = stub({ cited: { [url]: { title: 't', body: `${url}-two` } } });
    assert.equal(await run(feed(item({ title: 'Must act' })), s), 0);
    assert.equal(s.created().length, 1);
    assert.ok(!cites(`${url}-two`, url) && !cites(`${url}_two`, url) && cites(`(${url})`, url) && cites(`See ${url}.`, url));
    assert.ok(!cites('https://shopify.dev/changelog/feed.xml', 'https://shopify.dev/changelog/feed'));
  });
  test('by a repository file is named under its line', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
    fs.writeFileSync(path.join(root, 'notes.md'), `${url}\n`);
    fs.writeFileSync(path.join(root, 'other.md'), `${url}-two\n`);
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    fs.writeFileSync(path.join(root, 'odd@name.md'), `${url}\n`);
    fs.symlinkSync('/dev/null', path.join(root, 'device'));
    fs.symlinkSync('notes.md', path.join(root, 'link.md'));
    execFileSync('git', ['add', '.'], { cwd: root });
    const { files, skipped } = citingFiles(root, [url]);
    assert.deepEqual(files.get(url), ['notes.md'], 'symlinks and the odd name are not read');
    assert.equal(skipped, 1, 'the odd name is counted');
    const s = stub();
    await run(feed(item({ title: 'Must act' })), s, { citing: (urls) => citingFiles(root, urls) });
    assert.match(s.created()[0].body, /\n {2}- cited by `notes\.md`$/);
  });
});

describe('a failed feed exits 1 and opens nothing', () => {
  for (const [name, text] of [['an empty body', ''], ['a feed with no item', feed()], ['malformed XML', feed(item()).slice(0, -20)],
    ['a feed without </rss>', feed(item({ title: 'Must act' })).replace('</rss>', '')], ['text after </rss>', `${feed(item({ title: 'Must act' }))}<x/>`],
    ['an unclosed <item> swallowing the next', feed(item({ title: 'Must act' }).replace('</item>', ''), item({ title: 'Must two' }))],
    ['an HTML page', '<!doctype html><html><body>Not found</body></html>']]) {
    test(name, async () => { const s = stub(); assert.equal(await run(text, s), 1); assert.equal(s.calls.length, 0); });
  }
  test('a network failure', async () => {
    const s = stub();
    assert.equal(await main({ repo: 'o/r', rest: s.rest, now: NOW, fetchFeed: async () => { throw new Error('ECONNRESET'); }, ...quiet }), 1);
    assert.equal(s.calls.length, 0);
  });
  test('a 10 MB feed parses', () => {
    const filler = item({ title: 'Plain', at: NOW - 30 * DAY });
    const big = feed(item({ title: 'Must act' }), filler.replace('<p>Body', `<p>${'x'.repeat(10 * 1024 * 1024)}`));
    assert.ok(big.length > 10 * 1024 * 1024);
    assert.equal(select(parseFeed(big).items, NOW).posts.length, 1);
  });
  test('100,000 unclosed tags in one item are read in linear time', () => {
    for (const t of ['<category>', '<title>', '<![CDATA[', '<link>', '<pubDate>']) {
      const bad = feed(item({ title: 'Must act' }).replace('<link>', `${t.repeat(100000)}<link>`));
      const start = performance.now();
      try { parseFeed(bad); } catch { /* a refusal is fine; the time is the point */ }
      assert.ok(performance.now() - start < 500, `${t} took ${Math.round(performance.now() - start)} ms`);
    }
  });
});

describe('the feed structure', () => {
  const must = (slug) => item({ title: 'Must act', link: `https://shopify.dev/changelog/${slug}` });
  const ms = (f) => { const t = performance.now(); try { parseFeed(f); } catch { /* the time is the point */ } return performance.now() - t; };
  test('5,000 items with no description and a 15 MB tail, and 4,900 items of 3 KB, each read in under a second', () => {
    const bare = `<item><title>Plain</title><pubDate>${rfc(NOW - 30 * DAY)}</pubDate><link>https://shopify.dev/changelog/x</link></item>`;
    const tail = feed(...Array(5000).fill(bare), `<extra>${'a'.repeat(15 * 1024 * 1024)}</extra>`);
    const wide = feed(...Array(4900).fill(item({ title: 'Plain', at: NOW - 30 * DAY }).replace('Body text', 'x'.repeat(3000))));
    for (const [name, f] of [['tail', tail], ['wide', wide]]) assert.ok(ms(f) < 1000, `${name} took ${Math.round(ms(f))} ms`);
    assert.equal(parseFeed(tail).items.length, 5000);
    assert.throws(() => parseFeed(feed(...Array(5001).fill(bare))), /more than 5000 items/);
  });
  test('a comment holding a whole item is not a post', () => {
    assert.deepEqual(picked(`<!-- ${must('ghost')} -->`, must('real')).map((p) => p.url), ['https://shopify.dev/changelog/real']);
  });
  test('CDATA holding </item><item> before or after the link leaves both items whole', () => {
    const trick = '<description><![CDATA[</item><item><title>Must ghost</title><link>https://shopify.dev/changelog/ghost</link>]]></description>';
    const before = `<item><title>Must act</title>${trick}<pubDate>${rfc(NOW - DAY)}</pubDate><link>https://shopify.dev/changelog/one</link></item>`;
    const after = `<item><title>Must act</title><pubDate>${rfc(NOW - DAY)}</pubDate><link>https://shopify.dev/changelog/two</link>${trick}</item>`;
    assert.deepEqual(picked(before, after).map((p) => p.url).sort(), ['https://shopify.dev/changelog/one', 'https://shopify.dev/changelog/two']);
  });
  test('a nested <source><title> or a channel <image><title><link> is not read as the post', () => {
    const nested = item({ title: 'Must act', link: 'https://shopify.dev/changelog/real' }).replace('<title>', '<source url="x"><title>Plain</title><link>https://shopify.dev/changelog/fake</link></source><title>');
    const image = '<image><title>Must image</title><link>https://shopify.dev/changelog/image</link><url>x</url></image>';
    assert.deepEqual(picked(image, nested).map((p) => [p.url, p.title]), [['https://shopify.dev/changelog/real', 'Must act']]);
  });
  test('a close tag that does not match, an unclosed element, a second root and two joined feeds fail the run', () => {
    for (const bad of [feed(must('a').replace('</title>', '</titl>')), feed(item({ cats: ['Action Required'] }).replace('</category>', '</categor>')),
      feed(must('a')).replace('</rss>', ''), `${feed(must('a'))}<rss><channel></channel></rss>`, `${feed(must('a'))}\n${feed(must('b'))}`, `${feed(must('a'))} stray`]) {
      assert.throws(() => parseFeed(bad), /malformed|not RSS/);
    }
  });
  test('an XML declaration with a DOCTYPE, an internal subset, a BOM and > in a quoted attribute all parse; no declared entity is expanded', () => {
    const body = feed(must('a')).replace('<?xml version="1.0"?>', '');
    assert.equal(parseFeed(`<?xml version="1.0"?>\n<!DOCTYPE rss>\n${body}`).items.length, 1);
    const subset = `<?xml version="1.0"?><!DOCTYPE rss [ <!ENTITY x "Must act now"> ]>${body.replace('<title>Must act</title>', '<title>&x;</title>')}`;
    assert.ok(!parseFeed(subset).items[0].title.includes('Must'), 'the declared entity is not expanded');
    assert.equal(parseFeed(`\ufeff${feed(must('a'))}`).items.length, 1);
    assert.equal(parseFeed(feed(must('a').replace('<link>', '<link rel="a>b" x=\'>\'>'))).items[0].link, 'https://shopify.dev/changelog/a');
  });
});

describe('fetching the feed', () => {
  const stream = (chunks, size) => new ReadableStream({ pull(c) { if (chunks-- > 0) c.enqueue(new Uint8Array(size)); else c.close(); } });
  const answer = (status, type, body = '<rss></rss>') => async () => new Response(body, { status, headers: { 'content-type': type } });
  test('refuses a status other than 200 and an HTML page', async () => {
    await assert.rejects(fetchFeed(answer(503, 'application/xml')), /answered 503/);
    await assert.rejects(fetchFeed(answer(200, 'text/html; charset=utf-8')), /not XML/);
  });
  test('reads 10 MB and refuses more than 16 MB', async () => {
    assert.equal((await fetchFeed(answer(200, 'application/xml', stream(10, 1024 * 1024)))).length, 10 * 1024 * 1024);
    await assert.rejects(fetchFeed(answer(200, 'application/xml', stream(17, 1024 * 1024))), /over 16777216 bytes/);
    assert.equal(MAX_BYTES, 16 * 1024 * 1024);
  });
});

describe('a failed REST call exits 1', () => {
  const three = feed(item({ title: 'Must one', link: 'https://shopify.dev/changelog/one' }), item({ title: 'Must two', link: 'https://shopify.dev/changelog/two' }), item({ title: 'Must three', link: 'https://shopify.dev/changelog/three' }));
  test('a search failing on the second of three posts opens nothing', async () => {
    const s = stub({ failSearch: 2 });
    assert.equal(await run(three, s), 1);
    assert.equal(s.created().length, 0);
  });
  test('an incomplete search, or more matches than one page with none citing, opens nothing', async () => {
    for (const search of [{ incomplete_results: true }, { total_count: 500 }]) {
      const s = stub({ search });
      assert.equal(await run(three, s), 1, JSON.stringify(search));
      assert.equal(s.created().length, 0);
    }
  });
  test('more than 200 searches in a run opens nothing', async () => {
    const posts = Array.from({ length: MAX_SEARCHES + 1 }, (_, i) => item({ title: `Must ${i}`, at: NOW - i * 1000, link: `https://shopify.dev/changelog/p-${i}` }));
    const cited = Object.fromEntries(posts.map((_, i) => [`https://shopify.dev/changelog/p-${i}`, { title: '', body: `https://shopify.dev/changelog/p-${i}` }]));
    const s = stub({ cited });
    assert.equal(await run(feed(...posts), s), 1);
    assert.equal(s.calls.length, MAX_SEARCHES);
  });
  test('the create failing', async () => {
    assert.equal(await run(three, stub({ failCreate: true })), 1);
  });
});

test('more than 50 posts lists 50 and says how many were left out', async () => {
  const many = Array.from({ length: MAX_LISTED + 3 }, (_, i) => item({ title: `Must ${i}`, at: NOW - i * 60000, link: `https://shopify.dev/changelog/p-${i}` }));
  const s = stub();
  assert.equal(await run(feed(...many), s), 0);
  const [issue] = s.created();
  assert.equal(issue.title, 'Shopify changelog: 50 posts to check, 2026-12-06');
  assert.match(issue.body, /3 more selected posts are not listed: the list stops at 50\.$/);
});

test('the script carries the kit version header and sync vendors it to .github/kit/', () => {
  assert.equal(fs.readFileSync(path.join(kitRoot, 'scripts', 'changelog-watch.mjs'), 'utf8').split('\n')[1], `// shopify-app-kit v${KIT_VERSION}`);
  assert.match(fs.readFileSync(path.join(kitRoot, 'skills', 'sync', 'SKILL.md'), 'utf8'), /`scripts\/changelog-watch\.mjs` and `scripts\/\{ratchet,next\}\.mjs` \(as `ratchet\.mjs`, `next\.mjs`\) to `<root>\/\.github\/kit\/`/);
  assert.match(fs.readFileSync(path.join(kitRoot, 'skills', 'sync', 'SKILL.md'), 'utf8'), /`changelog-watch\.mjs`[^\n]*`issues: write` and `contents: read`/);
});

test('a missing token or repository exits 2', async () => {
  assert.equal(await main({ repo: 'o/r', rest: null, ...quiet }), 2);
  assert.equal(await main({ repo: '', rest: stub().rest, ...quiet }), 2);
  const r = spawnSync('node', [path.join(kitRoot, 'scripts', 'changelog-watch.mjs')], { encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: 'http://api.example' } });
  assert.equal(r.status, 2, 'an http API URL is refused before any request');
});
