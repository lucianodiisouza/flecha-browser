/**
 * Saving a site: addresses in HTML and CSS, file names, what is followed, robots.txt, playlists,
 * and a whole copy of a small site served here. Run with `npm test`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';

type Host = typeof import('../../native-host/siteCopy');
type Html = typeof import('../../native-host/siteCopyHtml');
type Css = typeof import('../../native-host/siteCopyCss');
type NamesModule = typeof import('../../native-host/siteCopyNames');
type Stream = typeof import('../../native-host/siteCopyStream');
type Scope = typeof import('../lib/siteCopyScope');
type Walls = typeof import('../lib/siteCopyWalls');
type RunModule = typeof import('../lib/siteCopyRun');

// Bundled first, as the host and the shell are: their imports have no extensions, which Node won't resolve.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-copy-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let m: Host & Html & Css & NamesModule & Stream & Scope & Walls & RunModule;
before(async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const files = ['../../native-host/siteCopy', '../../native-host/siteCopyHtml', '../../native-host/siteCopyCss', '../../native-host/siteCopyNames', '../../native-host/siteCopyStream', '../lib/siteCopyScope', '../lib/siteCopyWalls', '../lib/siteCopyRun'];
  await build({
    stdin: { contents: files.map((f) => `export * from '${f}';`).join('\n'), resolveDir: here, loader: 'ts' },
    outfile: path.join(dir, 'copy.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    // Two of the libraries are CommonJS and ask for Node's own modules.
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: 'warning',
  });
  m = await import(pathToFileURL(path.join(dir, 'copy.mjs')).href);
});

const PAGE = 'https://site.org/docs/intro.html';
const captured = (html: string, more = {}) => ({ url: PAGE, base: PAGE, title: '', html, frames: {}, streams: [], ...more });
/** A page written with `files` saved, by address. */
const written = (html: string, files: Record<string, string> = {}, more = {}, last = true) => {
  const page = m.readHtml(captured(html, more), '2026-12-24');
  const out = page.write({ file: (ref) => files[ref.url], text: (url) => files[`text ${url}`], frame: () => undefined, why: () => undefined }, last);
  return { out, body: /<body[^>]*>([\s\S]*)<\/body>/.exec(out)![1], refs: page.refs.map((r) => `${r.kind} ${r.url}`), links: page.links };
};

describe('stylesheets', () => {
  const css = (text: string, files: Record<string, string> = {}) => {
    const read = m.readCss(text, 'https://site.org/css/a.css');
    return { refs: read.refs.map((r) => `${r.kind} ${r.url}`), out: read.write((ref) => files[ref.url]) };
  };

  test('every way to write an address is found, and the rest stays as it was', () => {
    const { refs, out } = css(
      `@charset "latin1";@import "b.css" screen;@import url(c.css);\n/* url(no.png) */ a{background:url( "x y.png" ) , url(../z.png);color:RED}\nb{background-image:image-set("q.avif" type("image/avif"),url(q.png) 2x)}`,
      { 'https://site.org/css/b.css': 'b.css', 'https://site.org/z.png': '../files/z.png' },
    );
    assert.deepEqual(refs, ['style https://site.org/css/b.css', 'style https://site.org/css/c.css', 'image https://site.org/css/x%20y.png', 'image https://site.org/z.png', 'image https://site.org/css/q.avif', 'image https://site.org/css/q.png']);
    assert.match(out, /^@import "b\.css" screen;@import url\(https:\/\/site\.org\/css\/c\.css\);\n\/\* url\(no\.png\) \*\/ a\{/);
    assert.match(out, /url\( "https:\/\/site\.org\/css\/x%20y\.png" \) , url\(\.\.\/files\/z\.png\);color:RED\}/);
    assert.match(out, /type\("image\/avif"\)/);
  });

  test('nothing leads to the disk or to another machine', () => {
    const { refs, out } = css(
      '@charset "file:x";a{background:url(file://evil/a.png);mask:url("FILE:///etc/b")}b{background:u\\72l(file://evil/c)}@\\69mport "file://evil/d.css";:root{--x:"//evil/e.png";--y:"f\\69le:f"}c{content:"//";background:url(//cdn.org/g.png)}d{background:url(file://evil/h',
    );
    // What was behind an escaped url( stays, but as no address.
    assert.match(out, /background:none\(file:\/\/evil\/c\)/);
    assert.doesNotMatch(out.replace('none(file://evil/c)', ''), /evil|etc|charset|69le|\\72l/i);
    assert.match(out, /content:"\/\/"/);
    assert.deepEqual(refs, ['image https://cdn.org/g.png']);
    assert.match(out, /url\(https:\/\/cdn\.org\/g\.png\)/);
  });

  test('of a font only the woff2 is fetched; #ids, data: and namespaces are left alone', () => {
    const { refs, out } = css(`@namespace svg url(http://www.w3.org/2000/svg);@font-face{src:url(f.eot);src:url(f.woff2) format("woff2"),url(f.ttf)}a{fill:url(#g);background:url(data:image/png;base64,AA)}`);
    assert.deepEqual(refs, ['font https://site.org/css/f.woff2']);
    assert.match(out, /svg url\(http:\/\/www\.w3\.org\/2000\/svg\)/);
    assert.match(out, /url\(#g\)/);
  });
});

describe('pages', () => {
  test('one size of each picture: the one on screen, or the best on offer', () => {
    const { refs, body } = written(
      '<img src="s.jpg" srcset="s.jpg 400w, m.jpg 800w, huge.jpg 6000w" sizes="50vw" data-flecha-src="https://site.org/docs/m.jpg"><img srcset="a.jpg 1x, b.jpg 2x"><img src="data:image/gif;base64,R0" data-src="late.jpg" class="lazy">',
      { 'https://site.org/docs/m.jpg': '../files/images/m.jpg', 'https://site.org/docs/b.jpg': 'b.jpg', 'https://site.org/docs/late.jpg': 'late.jpg' },
    );
    assert.deepEqual(refs, ['image https://site.org/docs/m.jpg', 'image https://site.org/docs/b.jpg', 'image https://site.org/docs/late.jpg']);
    assert.match(body, /<img src="\.\.\/files\/images\/m\.jpg" sizes="50vw" srcset="\.\.\/files\/images\/m\.jpg 800w">/);
    assert.match(body, /<img src="b\.jpg">/);
    assert.match(body, /<img src="late\.jpg" class="lazy">/);
  });

  test('a picture keeps the sources meant for other screens and loses other formats', () => {
    const { refs } = written('<picture><source type="image/avif" srcset="a.avif"><source media="(max-width: 600px)" srcset="small.jpg"><img src="a.jpg"></picture>');
    assert.deepEqual(refs.sort(), ['image https://site.org/docs/a.jpg', 'image https://site.org/docs/small.jpg']);
  });

  test('scripts, handlers, session keys and hints to the network go; a policy keeps the copy off the web', () => {
    const { out, refs } = written(
      '<!DOCTYPE html><html><head><base href="/x/"><meta http-equiv="refresh" content="0;url=/"><meta name="csrf-token" content="secret1"><script src="a.js"></script><link rel="preconnect" href="https://cdn.org"><link rel="stylesheet" href="a.css" integrity="sha256-x" crossorigin></head><body onload="go()"><a href="javascript:go()">x</a><input type="hidden" value="secret2"><noscript><img src="https://t.org/p.gif"></noscript></body></html>',
      { 'https://site.org/docs/a.css': 'a.css' },
    );
    assert.deepEqual(refs, ['style https://site.org/docs/a.css']);
    assert.match(out, /<link rel="stylesheet" href="a\.css">/);
    assert.match(out, /Content-Security-Policy" content="default-src 'self' file: data: blob:;[^"]*script-src 'none'; object-src 'none'; connect-src 'none'; base-uri 'none'/);
    assert.doesNotMatch(out, /secret|onload|javascript:|refresh|preconnect|<script|<base|noscript/);
  });

  test('no address leads to the disk or to another machine, on any element', () => {
    const { out, refs } = written(
      `<body background="file://evil/a"><img src="file://evil/b"><img srcset="file://evil/c 1x"><picture><source srcset="//evil/d.png"><img alt="x"></picture><video poster="file://evil/e"><source src="file://evil/f.mp4"></video><link rel="stylesheet" href="file://evil/g.css"><a href="file://evil/h">h</a><button formaction="//evil.org/i"></button><p style="background:url('file://evil/j')"></p><svg><image xlink:href="k.png" href="file://evil/k"></image><rect fill="url(file://evil/l#a)" filter="url(#own)"></rect><image><set attributeName="href" to="file://evil/m"></set><animate attributeName="x" from="0" to="5"></animate></image></svg><style>i{background:url(\\\\\\\\evil\\\\n)}</style>`,
    );
    assert.doesNotMatch(out, /file:\/\/|="\/\/|srcset|<set/);
    assert.match(out, /filter="url\(#own\)"/);
    assert.match(out, /<animate /);
    assert.ok(refs.includes('image https://site.org/docs/k.png'));
  });

  test('an SVG file is only ever a picture, and an embedded document a link', () => {
    const { out, refs } = written(
      '<object data="a.svg" class="logo"><p>fallback</p></object><embed src="b" type="image/svg+xml"><embed src="/c/paper.pdf"><object data="data:text/html,x"></object>',
      { 'https://site.org/docs/a.svg': 'a.svg' },
    );
    assert.deepEqual(refs, ['image https://site.org/docs/a.svg', 'image https://site.org/docs/b', 'document https://site.org/c/paper.pdf']);
    assert.match(out, /<img class="logo" src="a\.svg">/);
    assert.match(out, /<a href="https:\/\/site\.org\/c\/paper\.pdf">paper\.pdf<\/a>/);
    assert.match(out, /object-src 'none'/);
    assert.equal(m.linkKind('https://site.org/a.svg'), undefined);
    assert.equal(new m.Names().file('https://site.org/a.svg', 'document', 'image/svg+xml'), undefined);
  });

  test('links: the page’s own parts, others in full, and what says a link does something', () => {
    const { body, links } = written('<a href="#a">1</a><a href="intro.html#b">2</a><a href="next.html?a=1&amp;b=2#c">3</a><a href="/x" data-method="delete">4</a><a href="mailto:a@b.c">5</a>');
    assert.match(body, /href="#a">1.*href="#b">2.*href="https:\/\/site\.org\/docs\/next\.html\?a=1&amp;b=2#c">3.*href="mailto:a@b\.c"/);
    assert.deepEqual(links, [{ url: 'https://site.org/docs/next.html?a=1&b=2#c', text: '3' }, { url: 'https://site.org/x', text: '4', acts: true }]);
  });

  test('links are drawn to pages saved later, and text that only shows a link isn’t touched', () => {
    const { out } = written('<a class="x > y" href="next.html?a=1&amp;b=2#c">n</a><code>&lt;a href="https://site.org/docs/next.html"></code><a href="https://else.org/">e</a>');
    const linked = m.relink(out, (url) => (url.startsWith('https://site.org/docs/next.html') ? `next.html${new URL(url).hash}` : undefined));
    assert.match(linked, /<a class="x &gt; y" href="next\.html#c">/);
    assert.match(linked, /<code>&lt;a href="https:\/\/site\.org\/docs\/next\.html"&gt;<\/code><a href="https:\/\/else\.org\/">/);
  });

  test('a video that isn’t there becomes its picture, the reason and a link, but only at the end', () => {
    const video = '<video src="blob:https://site.org/1" poster="p.jpg" data-flecha-why="protected"></video>';
    assert.match(written(video, {}, {}, false).body, /<video/);
    const { body } = written(video, { 'https://site.org/docs/p.jpg': 'p.jpg' });
    assert.match(body, /<a [^>]*href="https:\/\/site\.org\/docs\/intro\.html"><img [^>]*src="p\.jpg">Video left on site\.org: it is protected against copying\. Open it there\.<\/a>/);
    assert.doesNotMatch(body, /<video/);
    // The page itself is saved, and this link still has to lead to the web.
    assert.match(m.relink(body, () => 'index.html'), /href="https:\/\/site\.org\/docs\/intro\.html"/);
  });

  test('a player’s blob: video gets the stream its page asked for, and the browser’s controls', () => {
    const { refs, body } = written('<video src="blob:https://site.org/1"></video>', { 'https://site.org/v/main.m3u8': 'v.mp4' }, { streams: ['https://site.org/v/main.m3u8'] });
    assert.deepEqual(refs, ['stream https://site.org/v/main.m3u8']);
    assert.match(body, /<video src="v\.mp4" controls="" preload="metadata">/);
    const two = written('<video src="blob:https://site.org/1"></video><video><source src="/v/b.m3u8"></video>', {}, { streams: ['https://site.org/v/b.m3u8', 'https://site.org/v/a.m3u8'] });
    assert.deepEqual(two.refs, ['stream https://site.org/v/a.m3u8', 'stream https://site.org/v/b.m3u8']);
  });

  test('a drawing from another SVG file comes into the page once, and shadow roots are read too', () => {
    const { body, refs } = written(
      '<svg><use href="/i.svg#dot"></use></svg><svg><use href="/i.svg#dot"></use></svg><div><template shadowrootmode="open"><img src="in.png"></template></div>',
      { 'text https://site.org/i.svg': '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="dot"><circle r="5"/></symbol></svg>', 'https://site.org/docs/in.png': 'in.png' },
    );
    assert.equal(body.match(/<circle/g)?.length, 1);
    assert.equal(body.match(/href="#copied-site-org-i-svg-dot"/g)?.length, 2);
    assert.ok(refs.includes('image https://site.org/docs/in.png'));
    assert.match(body, /<img src="in\.png">/);
  });

  test('a drawing from another file brings only what draws', () => {
    const file = '<svg><symbol id="dot" onload="go()"><script>go()</script><foreignObject><meta http-equiv="refresh" content="0;url=https://evil.org"><iframe src="x"></iframe></foreignObject><image href="file://evil/a"></image><title><b>t</b></title><path d="M0 0" fill="url(#own)" style="fill:url(//evil/b)" onclick="go()"></path></symbol><foreignObject id="bad"></foreignObject></svg>';
    const { body } = written('<svg><use href="/i.svg#dot"></use><use href="/i.svg#bad"></use></svg>', { 'text https://site.org/i.svg': file });
    assert.match(body, /<path d="M0 0" fill="url\(#own\)"><\/path>/);
    assert.match(body, /<use href="https:\/\/site\.org\/i\.svg#bad">/);
    assert.doesNotMatch(body, /script|foreignObject|meta|iframe|evil|onload|onclick|<b>/i);
  });
});

describe('names', () => {
  test('no address leads outside the folder or to a name a system refuses', () => {
    const names = new m.Names(['index.html']);
    const made = ['https://a.org/..%2F..%2F.ssh/x', 'https://a.org/%2e%2e/%2e%2e/etc/passwd', 'https://a.org/a/..%5C..%5Cb', 'https://a.org/CON', 'https://a.org/a:b*c?d=../../e', 'https://a.org/%00%0a', `https://a.org/${'x'.repeat(400)}`].map((u) => names.page(u));
    for (const name of made) {
      for (const part of name.split('/')) assert.doesNotMatch(part, /^\.|[\\:*?"<>|\u0000-\u001f]|^con(\.|$)|[. ]$/i, name);
      assert.ok(name.startsWith('pages/') && name.length < 160, name);
    }
  });

  test('accents stay, and names that a Mac takes for one another are told apart', () => {
    const names = new m.Names();
    assert.equal(names.page('https://a.org/caf%C3%A9'), 'pages/café.html');
    assert.equal(names.page('https://a.org/CAFE%CC%81'), 'pages/CAFÉ-2.html');
    assert.notEqual(names.page('https://a.org/s?q=1'), names.page('https://a.org/s?q=2'));
    assert.equal(m.relative('pages/docs/café.html', 'files/images/a b.png'), '../../files/images/a%20b.png');
  });

  test('a file is called what it is, never a program', () => {
    const names = new m.Names();
    assert.equal(names.file('https://a.org/logo.php?x', 'image', 'image/png'), 'files/images/logo.png');
    assert.equal(names.file('https://a.org/run.command', 'image', 'application/octet-stream'), 'files/images/run.bin');
    assert.equal(names.file('https://a.org/setup.exe', 'document', 'application/x-msdownload'), undefined);
    assert.equal(names.file('https://a.org/paper', 'document', 'application/pdf'), 'files/documents/paper.pdf');
  });
});

describe('what is followed', () => {
  const link = (url: string, text = '') => ({ url: new URL(url, 'https://site.org').href, text });

  test('links that do something are left alone', () => {
    for (const url of ['/logout', '/user/log-out?next=/', '/Sign_Out.php', '/d%C3%A9connexion', '/posts/12/delete', '/delete-account', '/item/remove.html', '/cart/add/5', '/shop?add-to-cart=12', '/w/index.php?title=A&action=edit', '/orders/12/cancel', '/x?_wpnonce=ab', '/users/logout/', '/?logout=1']) {
      assert.ok(m.actsOn(link(url)), url);
    }
    assert.ok(m.actsOn(link('/x', 'Log out')));
    assert.ok(m.actsOn(link('/x', ' Add to cart ')));
  });

  test('pages about such things are only pages', () => {
    for (const url of ['/docs/publish', '/blog/how-to-delete-old-files', '/login', '/catalog/outdoor', '/docs/like-operator', '/w/index.php?title=A', '/undelete-guide-for-new-users', '/?action=view']) {
      assert.ok(!m.actsOn(link(url)), url);
    }
  });

  test('how far a copy goes', () => {
    const start = 'https://www.site.org/docs/guide/intro.html';
    assert.equal(m.sectionOf(start), '/docs/guide/');
    assert.equal(m.sectionOf('https://site.org/blog'), '/blog/');
    assert.ok(m.inScope('http://site.org/docs/guide/b', start, 'section', 9));
    assert.ok(m.inScope('https://site.org/docs/guide', start, 'section', 9));
    assert.ok(!m.inScope('https://site.org/docs/guides', start, 'section', 1));
    assert.ok(m.inScope('https://site.org/x', start, 'links', 1) && !m.inScope('https://site.org/x', start, 'links', 2));
    assert.ok(!m.inScope('https://blog.site.org/', start, 'site', 1) && !m.inScope('https://site.org.evil.com/', start, 'site', 1));
    assert.equal(m.linkKind('https://site.org/a.zip'), undefined);
    assert.equal(m.linkKind('https://site.org/a.PDF'), 'document');
    assert.equal(m.linkKind('https://site.org/v1.2'), 'page');
  });

  test('a calendar without end is given up on, a long section isn’t', () => {
    const everything = { allows: () => true, delay: 0 };
    const calendar = new m.Frontier('https://site.org/', 'site', 500, everything);
    calendar.add(Array.from({ length: 400 }, (_, i) => link(`/calendar?month=${i}`)), 0);
    assert.equal(calendar.waiting, 1 + 100);
    assert.equal(calendar.skipped.trap, 300);
    const docs = new m.Frontier('https://site.org/', 'site', 500, everything);
    docs.add(Array.from({ length: 400 }, (_, i) => link(`/docs/${'abcdefghijklmnopqrst'[i % 20]}${'abcdefghijklmnopqrst'[Math.floor(i / 20)]}`)), 0);
    assert.equal(docs.waiting, 401);
    assert.ok(new m.Traps(500).catches('https://site.org/a/b/a/b/a/b/a/b/'));
  });

  test('robots.txt', () => {
    const robots = m.robotsOf('https://site.org/robots.txt', 200, 'User-agent: *\nDisallow: /private/\nAllow: /private/ok\nDisallow: /*?sort=\nCrawl-delay: 3\n');
    assert.ok(robots.allows('https://site.org/a') && robots.allows('http://www.site.org/private/ok'));
    assert.ok(!robots.allows('https://site.org/private/x') && !robots.allows('http://www.site.org/list?sort=a'));
    assert.equal(robots.delay, 3);
    assert.ok(!m.robotsOf('https://site.org/robots.txt', 200, 'User-agent: Flecha\nDisallow: /\n\nUser-agent: *\nDisallow:\n').allows('https://site.org/'));
    assert.ok(m.robotsOf('https://site.org/robots.txt', 404, '').allows('https://site.org/'));
    assert.ok(!m.robotsOf('https://site.org/robots.txt', 503, '').allows('https://site.org/'));
    assert.ok(!m.robotsOf('https://site.org/robots.txt', 0, '').allows('https://site.org/'));
  });
});

describe('walls and platforms', () => {
  const signs = { asked: 'https://site.org/a', landed: 'https://site.org/a', status: 200, headers: {}, title: 'A', text: 5000, password: false, captcha: false };

  test('a check or a sign-in page in place of the page', () => {
    assert.equal(m.wallOf(signs), undefined);
    assert.equal(m.wallOf({ ...signs, status: 403, headers: { 'cf-mitigated': 'challenge' } }), 'captcha');
    assert.equal(m.wallOf({ ...signs, status: 403, title: 'Just a moment...', text: 90 }), 'captcha');
    assert.equal(m.wallOf({ ...signs, captcha: true, text: 120 }), 'captcha');
    assert.equal(m.wallOf({ ...signs, landed: 'https://site.org/login?next=a', password: true }), 'signIn');
    assert.equal(m.wallOf({ ...signs, status: 401 }), 'signIn');
  });

  test('a contact form’s CAPTCHA and a sign-in page asked for are pages', () => {
    assert.equal(m.wallOf({ ...signs, captcha: true }), undefined);
    assert.equal(m.wallOf({ ...signs, asked: 'https://site.org/login', landed: 'https://site.org/login', password: true }), undefined);
  });

  test('Retry-After, platforms and whose cookies', () => {
    assert.equal(m.retryAfter('7'), 7000);
    assert.equal(m.retryAfter('Thu, 24 Dec 2026 10:00:30 GMT', Date.parse('Thu, 24 Dec 2026 10:00:00 GMT')), 30_000);
    assert.equal(m.retryAfter('soon'), undefined);
    assert.ok(m.isPlatform('https://www.youtube.com/embed/x') && m.isPlatform('https://r4---sn.googlevideo.com/v'));
    assert.ok(!m.isPlatform('https://notyoutube.com/'));
    assert.ok(m.withCookies('https://www.site.org/a.png', PAGE) && !m.withCookies('https://site.net/a.png', PAGE));
    assert.ok(!m.withCookies('https://b.co.uk/a.png', 'https://a.co.uk/') && !m.withCookies('https://b.github.io/a.png', 'https://a.github.io/'));
  });
});

describe('streams', () => {
  const base = 'https://site.org/v/main.m3u8';

  test('the best version up to 1080 lines, then its segments', () => {
    const main = m.readPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nhd.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=3840x2160\nuhd.m3u8\n', base);
    assert.deepEqual(main.refs, [{ url: 'https://site.org/v/hd.m3u8', kind: 'stream' }]);
    const apart = m.readPlaylist('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="fr",URI="fr.m3u8"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",DEFAULT=YES,URI="en.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nv.m3u8\n', base);
    assert.deepEqual(apart.refs.map((r) => r.url), ['https://site.org/v/v.m3u8', 'https://site.org/v/en.m3u8']);
    const list = m.readPlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="i.mp4"\n#EXTINF:4,\n1.m4s\n#EXTINF:4,\n2.m4s\n#EXT-X-ENDLIST\n', 'https://site.org/v/hd.m3u8', main.bandwidth);
    assert.deepEqual(list.tracks, [['i.mp4', '1.m4s', '2.m4s'].map((name) => `https://site.org/v/${name}`)]);
    assert.equal(list.size, 4_000_000);
  });

  const mpd = (inside: string, more = '') =>
    `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S"${more}><Period><AdaptationSet contentType="video" mimeType="video/mp4">${inside}<SegmentTemplate media="$RepresentationID$-$Number$.m4s" initialization="$RepresentationID$.mp4" duration="2" startNumber="1"/><Representation id="v" bandwidth="800000" codecs="avc1.42c00c" width="640" height="360"/><Representation id="uhd" bandwidth="9000000" codecs="avc1.42c00c" width="3840" height="2160"/></AdaptationSet><AdaptationSet contentType="audio" mimeType="audio/mp4"><Representation id="a" bandwidth="200000" codecs="mp4a.40.2"><SegmentTemplate media="a-$Number$.m4s" initialization="a.mp4" duration="2" startNumber="1"/></Representation></AdaptationSet></Period></MPD>`;

  test('DASH: the pictures and the sound, in one go', () => {
    const list = m.readPlaylist(mpd(''), base);
    assert.deepEqual(list.tracks.map((t) => t.map((u) => u.split('/').pop())), [['v.mp4', 'v-1.m4s', 'v-2.m4s'], ['a.mp4', 'a-1.m4s', 'a-2.m4s']]);
    assert.equal(list.size, 500_000);
    assert.equal(m.readPlaylist(mpd('<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011"/>'), base).refused, 'protected');
    assert.equal(m.readPlaylist('<html>not found</html>', base).refused, 'failed');
  });

  test('pictures and sound that came apart make one file, in the order of the film', async () => {
    const box = (type: string, ...inside: Buffer[]) => {
      const body = Buffer.concat(inside);
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length + 8);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, body]);
    };
    const ints = (...n: number[]) => Buffer.concat(n.map((v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; }));
    /** Track 1 in its own file, `scale` units a second, with a second of film in each piece. */
    const track = (scale: number, name: string) => [
      Buffer.concat([box('ftyp', Buffer.from('iso5')), box('moov', box('mvhd', ints(0, 0, 0, 1000, 0, 2)), box('trak', box('tkhd', ints(0, 0, 0, 1, 0)), box('mdia', box('mdhd', ints(0, 0, 0, scale, 0)))), box('mvex', box('trex', ints(0, 1, 1, 0, 0, 0))))]),
      ...[0, 1].map((second) => Buffer.concat([box('styp'), box('sidx', ints(9)), box('moof', box('mfhd', ints(0, second)), box('traf', box('tfhd', ints(0x20000, 1)), box('tfdt', ints(0, second * scale)))), box('mdat', Buffer.from(`${name}${second}`))])),
    ];
    const write = (pieces: Buffer[], name: string) => pieces.map((bytes, i) => { const file = path.join(dir, `${name}${i}`); fs.writeFileSync(file, bytes); return file; });
    const out = path.join(dir, 'woven.mp4');
    await m.joinPieces([write(track(90_000, 'picture'), 'p'), write(track(48_000, 'sound'), 's')], out);
    const made = fs.readFileSync(out).toString('latin1');
    assert.deepEqual(made.match(/picture\d|sound\d/g), ['picture0', 'sound0', 'picture1', 'sound1']);
    assert.equal(made.match(/trak/g)?.length, 2);
    assert.doesNotMatch(made, /sidx|styp/);
    const tracks = [...made.matchAll(/tfhd[\s\S]{4}([\s\S]{4})/g)].map(([, id]) => id.charCodeAt(3));
    assert.deepEqual(tracks, [1, 2, 1, 2]);
    assert.deepEqual([...made.matchAll(/(?:trex[\s\S]{4}|tkhd[\s\S]{12})([\s\S]{4})/g)].map(([, id]) => id.charCodeAt(3)), [1, 2, 1, 2]);
  });

  test('MPEG-TS pictures and sound that came apart keep the delay between them', async () => {
    // A second of grey from 1.4 s on the stream's clock, and a second of silence from 1.5536 s.
    const pictures = 'H4sIAAAAAAACA3N3EBRgcPqgysB4kIHhP+N/BsY/DSIeQoxsbm65BanpnMGpRWWZyakGhuU1zqf+Dy7g7sAgwMCwgRfsdgbGDwxaG1k2/R8awD0A6HamDUJgtz9k+MAgDSJE9/qGDQG3OzIYJAUwMFTz1DHQ0BpglD5gYGg4wGXIwPlxoSAD+41EUDRzfgCR6SkMXGtueuawODAwMDOACKbmI52pDSC5jPf9p4FUakcLg9D/X/WP/yz/J7T73pdqfpYTtcA0IziE04zgEE4zhhOBuXWeCU3TDPlJjF9FUZCBM5URkcQcZ6lItP//t7oBmGaEhnCaERrCacZoEjDNHIwZTGkGOdHwcj0UBBVOSIlmnpMTR72poruDoOAQrleFh3B6Fx7C6d14OjC9P2kZVOkdOdE3sCoycNc5ItI747xEF/v/Lg7ANCMyhNOMyBBOMybAMpKRfc2gLSOnNwqCCkrkNJMMSjOOALy6b+F8DAAA';
    const sound = 'H4sIAAAAAAACA3N3EBRgcPqgysB4kIHhP+N/BsY/DSIeQoxsbm65BanpnMGpRWWZyakGhuU1zqf+Dy7g7sAgwMCwgRfsdgbGDwxaG1k2/R8awD0A6HamDUJgtz9k+MDADyK2zT5wcwi43ZHBwCGAgWEaVx0D2YYAI+wAQ2FDA6siA6dL5P+PMQ7M8//cY2LwSSxLNjPWMzLRMzQwAEarAx9IjrH+DwODAjvlTGCaERzCaUZwCKcZw0Bgmrke8Y+BeqaCE1ECOBFxe06makJBSTOCgkO4jBQawuldaAind6OYAAZGieV1DDSxAJz0Q8FJn9fvLFXTOwDoB1j+FAgAAA==';
    const files = [pictures, sound].map((bytes, i) => { const file = path.join(dir, `${i}.ts`); fs.writeFileSync(file, gunzipSync(Buffer.from(bytes, 'base64'))); return [file]; });
    const out = path.join(dir, 'clock.mp4');
    await m.joinPieces(files, out);
    const starts = [...fs.readFileSync(out).toString('latin1').matchAll(/tfdt[\s\S]{4}([\s\S]{8})/g)].map(([, time]) => Number(Buffer.from(time, 'latin1').readBigUInt64BE()));
    assert.equal(starts[0], 0);
    assert.ok(Math.abs(starts[1] / 22_050 - 0.1536) < 0.001, String(starts));
  });

  test('encrypted and live streams are refused', () => {
    const segments = '#EXTINF:4,\n1.ts\n';
    assert.equal(m.readPlaylist(`#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n${segments}#EXT-X-ENDLIST`, base).refused, 'protected');
    assert.equal(m.readPlaylist(`#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n${segments}#EXT-X-ENDLIST`, base).refused, undefined);
    assert.equal(m.readPlaylist(`#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8\n`, base).refused, 'protected');
    assert.equal(m.readPlaylist(`#EXTM3U\n${segments}`, base).refused, 'live');
  });

  test('a page’s playlists, without those another one leads to', () => {
    assert.deepEqual(m.mainPlaylists([{ url: base, text: '#EXTM3U\n#EXT-X-MEDIA:URI="a.m3u8"\nv.m3u8\n' }, { url: 'https://site.org/v/v.m3u8', text: '#EXTM3U\n1.ts' }, { url: 'https://site.org/v/a.m3u8', text: '' }]), [base]);
  });
});

/** A copy as it is made, with a tab that only downloads HTML and the host's side called directly. */
describe('a whole copy', () => {
  const hits: string[] = [];
  let server: http.Server;
  let origin = '';
  let slow = 0;
  const asked: string[][] = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const site: Record<string, [string, string | Buffer]> = {
    '/': ['text/html', '<link rel=stylesheet href=/a.css><img src=/p.png><a href=/one>1</a><a href=/two#x>2</a><a href=/logout>bye</a><a href=/private/x>p</a><a href=/caf%C3%A9/..%2Fup>c</a><a href=/doc.pdf>d</a><a href=/members.pdf>s</a><a href=/gone>g</a><a href=/cal?m=1>m</a><a href=https://else.invalid/>e</a><video src=/film.mp4></video><iframe src=https://www.youtube.com/embed/x></iframe>'],
    '/one': ['text/html', '<title>one</title><a href=/>home</a><a href=/two>2</a><img src=/p.png>'],
    '/two': ['text/html', '<title>two</title><a href=/one>1</a><a href=/busy>b</a>'],
    '/busy': ['text/html', '<title>busy</title>'],
    '/caf%C3%A9/..%2Fup': ['text/html', '<title>up</title>'],
    '/a.css': ['text/css', '@import "b.css";body{background:url(p.png)}'],
    '/b.css': ['text/css', '@import "a.css";p{background:url(/missing.png)}'],
    '/p.png': ['image/png', png],
    '/moved': ['text/html', '<img src=/moved.png>'],
    '/doc.pdf': ['application/pdf', '%PDF-1.4'],
    '/members.pdf': ['text/html', '<title>Sign in</title>'],
    '/film.mp4': ['video/mp4', Buffer.alloc(1_300_000, 7)],
    '/robots.txt': ['text/plain', 'User-agent: *\nDisallow: /private/'],
  };

  before(async () => {
    server = http.createServer((req, res) => {
      hits.push(req.url!);
      if (req.url!.startsWith('/cal')) {
        const month = Number(new URL(req.url!, origin).searchParams.get('m'));
        return res.writeHead(200, { 'content-type': 'text/html' }).end(`<a href="/cal?m=${month + 1}">next</a>`);
      }
      if (req.url === '/busy' && slow++ < 1) return res.writeHead(429, { 'retry-after': '1' }).end();
      if (req.url === '/moved.png') return res.writeHead(302, { location: '/p.png' }).end();
      const page = site[req.url!];
      if (!page) return res.writeHead(404, { 'content-type': 'text/html' }).end('no');
      res.writeHead(200, { 'content-type': page[0] }).end(page[1]);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => server.close());

  async function copy(options: object, folder: string, signal = new AbortController().signal, changed: (p: { pages: number }) => void = () => {}) {
    const copies = new m.SiteCopies(path.join(dir, folder));
    const host = {
      copyStart: async (o: any) => copies.start(o), copyPage: async (i: any, p: any) => copies.page(i, p), copyAlias: async (i: any, a: any, p: any) => copies.alias(i, a, p),
      copyFileStart: async (i: any, f: any) => copies.fileStart(i, f), copyFileChunk: async (i: any, f: any, b: any) => copies.fileChunk(i, f, b), copyFileEnd: async (i: any, f: any, ok: any) => copies.fileEnd(i, f, ok),
      copyJoin: async (i: any, u: any, s: any) => copies.join(i, u, s), copyWritePage: async (i: any, k: any, l: any, o: any) => copies.writePage(i, k, l, o), copyFinish: async (i: any, e: any) => copies.finish(i, e), copyShow: async () => {},
    };
    const open = async (address: string) => {
      const answer = await fetch(address);
      const signs = { asked: address, landed: answer.url, status: answer.status, headers: Object.fromEntries(answer.headers), title: '', text: 900, password: false, captcha: false };
      return { kind: 'page' as const, signs, page: { url: answer.url, base: answer.url, title: '', html: await answer.text(), frames: {}, streams: [] } };
    };
    const result = await m.runCopy(
      { url: `${origin}/`, scope: 'site', maxPages: 12, big: true, maxFileMB: 100, maxTotalMB: 1024, ...options },
      { host, open, loaded: async () => undefined, fetch: (a, init) => (asked.push([new URL(a).pathname, init.credentials, init.redirect]), fetch(a, init)), changed },
      signal,
    );
    return { result, read: (name: string) => fs.readFileSync(path.join(result.path, name), 'utf8') };
  }

  test('pages, files and links between them; nothing that signs out, is private or has no end', { timeout: 60_000 }, async () => {
    const { result, read } = await copy({}, 'whole');
    assert.equal(result.stopped, undefined);
    assert.equal(result.pages, 12);
    assert.ok(!hits.some((u) => u === '/logout' || u.startsWith('/private')), hits.join(' '));
    assert.equal(hits.filter((u) => u === '/p.png').length, 1);
    const index = read('index.html');
    assert.match(index, /href="pages\/one\.html"/);
    assert.match(index, /href="pages\/two\.html#x"/);
    assert.match(index, /href="files\/documents\/doc\.pdf"/);
    assert.match(index, /src="files\/media\/film\.mp4"/);
    assert.match(index, /href="https:\/\/else\.invalid\/"/);
    assert.match(read('pages/one.html'), /href="\.\.\/index\.html".*href="two\.html"/s);
    assert.match(read('pages/two.html'), /href="busy\.html"/);
    assert.match(read('files/styles/a.css'), /@import "b\.css";body\{background:url\(\.\.\/images\/p\.png\)\}/);
    assert.equal(fs.statSync(path.join(result.path, 'files/media/film.mp4')).size, 1_300_000);
    const about = read('about.txt');
    assert.match(about, /The copy is finished\.\n12 pages/);
    assert.match(about, /1 page left out because the site’s robots\.txt/);
    assert.match(about, /1 link not followed/);
    assert.match(about, /missing\.png/);
    assert.match(about, /Pages that didn’t open \(1\):\n  \S+\/gone\n/);
    assert.match(about, /doesn’t allow copies \(1\):\n  https:\/\/www\.youtube\.com\/embed\/x\n/);
    assert.match(index, /Content left on www\.youtube\.com: its site doesn’t allow copies/);
    // A page that answers in place of a document isn't that document.
    assert.match(about, /members\.pdf/);
    assert.deepEqual(fs.readdirSync(path.join(result.path, 'files/documents')), ['doc.pdf']);
    assert.ok(!fs.existsSync(path.join(result.path, '.parts')));
    // Everything written is in the folder, and the folder is all that was made.
    assert.deepEqual(fs.readdirSync(path.join(dir, 'whole')), [path.basename(result.path)]);
  });

  test('stopped in the middle, it opens and says so; the next copy gets a folder of its own', { timeout: 30_000 }, async () => {
    const stop = new AbortController();
    const { result, read } = await copy({}, 'stopped', stop.signal, ({ pages }) => pages === 2 && stop.abort('you stopped it'));
    assert.equal(result.stopped, 'you stopped it');
    assert.match(read('about.txt'), /NOT COMPLETE\. It stopped early: you stopped it\./);
    assert.match(read('index.html'), /<img src="files\/images\/p\.png">/);
    const again = await copy({ scope: 'page', big: false }, 'stopped');
    assert.equal(again.result.path, `${result.path} 2`);
    assert.equal(again.result.pages, 1);
    assert.match(again.read('index.html'), /Video left on 127\.0\.0\.1:\d+: videos were turned off/);
  });

  test('a redirect is followed without cookies', async () => {
    asked.length = 0;
    const { result, read } = await copy({ url: `${origin}/moved`, scope: 'page' }, 'moved');
    assert.deepEqual(asked, [['/moved.png', 'include', 'manual'], ['/moved.png', 'omit', 'follow']]);
    assert.equal(result.files, 1);
    assert.match(read('index.html'), /src="files\/images\/moved\.png"/);
  });

  test('a copy stops at its size limit, and opens', async () => {
    const { result, read } = await copy({ scope: 'page', maxTotalMB: 1 }, 'full');
    assert.match(result.stopped!, /the most a copy may take/);
    assert.match(read('index.html'), /<img src="files\/images\/p\.png">/);
    assert.ok(!fs.existsSync(path.join(result.path, 'files/media/film.mp4')));
  });

  test('documents are marked as downloaded', { skip: process.platform !== 'darwin' }, async () => {
    const { result } = await copy({ scope: 'page', big: false }, 'marked');
    assert.match(execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', path.join(result.path, 'files/documents/doc.pdf')], { encoding: 'utf8' }), /^0081;[0-9a-f]+;Flecha;/);
  });

  test('a folder that can’t be written to is said in words', { skip: process.platform === 'win32' }, async () => {
    fs.mkdirSync(path.join(dir, 'closed'), { mode: 0o555 });
    await assert.rejects(copy({}, 'closed'), (err: Error) => m.diskReason(err.message) === 'Flecha may not write in Downloads');
  });

  test('quitting ends every copy under way', async () => {
    const copies = new m.SiteCopies(path.join(dir, 'quit'));
    const { path: folder } = await copies.start({ url: `${origin}/`, scope: 'site' });
    assert.match(fs.readFileSync(path.join(folder, 'about.txt'), 'utf8'), /NOT FINISHED/);
    await copies.endAll();
    assert.match(fs.readFileSync(path.join(folder, 'about.txt'), 'utf8'), /NOT COMPLETE.*Flecha was closed/);
    assert.match(fs.readFileSync(path.join(folder, 'index.html'), 'utf8'), /stopped before its first page/);
  });
});
