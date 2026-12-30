/** Reader Mode's extraction and its whitelist. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractArticle, sanitize, textOf, widestSource, type ArticleNode, type PageNode } from '../lib/article.ts';
import { readerOptions } from '../lib/readerOptions.ts';

type Child = PageNode | string;
const el = (tag: string, attrs: Record<string, string>, ...children: Child[]): PageNode => ({ tag, attrs, children });
const hide = (node: PageNode): PageNode => ({ ...node, hidden: true });
const url = 'https://news.example/2026/story';
const info = { url, title: 'A story worth reading | Example News' };

const SENTENCE = 'The council met on Tuesday, talked for an hour, and agreed that the bridge should open in spring. ';
const p = (text = SENTENCE.repeat(2)) => el('p', {}, text);
const prose = (n = 4) => Array.from({ length: n }, (_, i) => p(`Paragraph ${i}. ${SENTENCE.repeat(2)}`));
const menu = () => el('nav', {}, el('ul', {}, ...['Home', 'World', 'Sport'].map((t) => el('li', {}, el('a', { href: `/${t}` }, t)))));

const read = (...body: Child[]) => extractArticle(el('body', {}, ...body), info);
const content = (...body: Child[]) => ({ tag: '', attrs: {}, children: read(...body)?.content ?? [] });
const all = (node: { children: Array<ArticleNode | string> }): ArticleNode[] => node.children.flatMap((c) => (typeof c === 'string' ? [] : [c, ...all(c)]));
const clean = (node: Child) => sanitize(node, url);

test('finds the article among menus, asides, share bars and comments', () => {
  const article = read(
    menu(),
    el('header', { class: 'site' }, 'Example News, since 1890, every morning at your door'),
    el(
      'main',
      {},
      el(
        'article',
        {},
        el('h1', {}, 'The bridge opens'),
        el('div', { class: 'share-buttons' }, el('a', { href: '#' }, 'Share on everything there is')),
        ...prose(),
        el('aside', {}, p('An aside about something else entirely, long enough to count.')),
        el('p', { class: 'newsletter' }, 'Get the newsletter, every day, in your inbox, for free, forever.'),
      ),
      el('section', { id: 'comments' }, p('First! I never liked that bridge, and neither did my neighbour.')),
    ),
    el('footer', {}, p('All rights reserved, by everyone, everywhere, until the end of time.')),
  );
  assert.equal(article?.title, 'The bridge opens');
  assert.equal(article?.site, 'news.example');
  const text = textOf({ children: article!.content });
  assert.match(text, /Paragraph 0/);
  assert.match(text, /Paragraph 3/);
  assert.doesNotMatch(text, /Home|Share on|aside|newsletter|First!|rights|The bridge opens/);
});

test('finds it without any semantic element, by the density of its paragraphs', () => {
  const article = read(
    el('div', { class: 'top' }, ...['One', 'Two', 'Three'].map((t) => el('a', { href: `/${t}` }, `${t} is a link to somewhere else`))),
    el('div', { class: 'page' }, el('div', { class: 'left' }, 'Weather'), el('div', { class: 'text' }, ...prose())),
  );
  // No h1: the page's title, without the site.
  assert.equal(article?.title, 'A story worth reading');
  const text = textOf({ children: article!.content });
  assert.match(text, /Paragraph 3/);
  assert.doesNotMatch(text, /Weather|somewhere else/);
});

test('an article that others follow is the one shown', () => {
  const article = (n: number) => el('article', {}, el('h1', {}, `Story ${n}`), ...prose());
  assert.equal(read(el('div', {}, article(1)), el('div', {}, article(2)))?.title, 'Story 1');
});

test('a class name alone doesn’t drop the block that holds the article', () => {
  assert.match(textOf(content(el('div', { class: 'layout has-sidebar sidebar' }, ...prose()))), /Paragraph 3/);
});

test('hidden parts are left out', () => {
  const text = textOf(content(el('article', {}, ...prose(), hide(p('Subscribers only: this is not on screen, so it is not read.')))));
  assert.doesNotMatch(text, /Subscribers/);
});

test('a page of teasers, an app and an empty page have no article', () => {
  const teaser = (n: number) => el('article', {}, el('a', { href: `/${n}` }, el('h2', {}, `Story ${n}`), p()));
  assert.equal(read(...Array.from({ length: 12 }, (_, i) => teaser(i))), undefined);
  assert.equal(read(el('div', {}, el('button', {}, 'New'), el('div', {}, 'Inbox (3)'), p('Nothing is selected in this list yet.'))), undefined);
  assert.equal(read(), undefined);
});

test('a home page of headlines isn’t an article, however many there are', () => {
  const headline = (n: number) => el('li', {}, el('h3', {}, `Headline ${n}: the council agrees that the bridge should open in the spring after all`), el('a', { href: `/${n}` }));
  assert.equal(read(el('main', {}, el('ul', {}, ...Array.from({ length: 30 }, (_, i) => headline(i))), p())), undefined);
});

test('without an h1, the heading the page’s title repeats is the title', () => {
  const page = el('body', {}, el('div', {}, el('h2', {}, '2.6. Joins Between Tables ', el('a', { href: '#JOINS' }, '#')), ...prose()));
  const article = extractArticle(page, { url, title: 'Manual: Documentation: 19: 2.6. Joins Between Tables' });
  assert.equal(article?.title, '2.6. Joins Between Tables');
  assert.doesNotMatch(textOf({ children: article!.content }), /Joins/);
});

test('topics and share links trailing after the text are left out, a last short line isn’t', () => {
  const topics = [el('p', {}, 'Explore more on'), el('ul', {}, el('li', {}, el('a', { href: '/a' }, 'Geology'))), el('p', {}, 'Share'), el('p', {}, el('a', { href: '/r' }, 'Reuse this content'))];
  const text = textOf(content(el('article', {}, ...prose(), el('p', {}, 'And that was that.'), ...topics)));
  assert.match(text, /And that was that\.$/);
});

test('no script, handler or style survives', () => {
  const out = content(
    el(
      'article',
      {},
      ...prose(),
      el('script', {}, 'steal()'),
      el('style', {}, 'p { display: none }'),
      el('iframe', { src: 'https://ads.example' }),
      el('p', { onclick: 'steal()', style: 'color: red', class: 'x' }, `Clicking this does nothing. ${SENTENCE}`),
      el('img', { src: '/a.jpg', onerror: 'steal()', srcset: 'javascript:steal()' }),
      el('custom-element', { onload: 'steal()' }, p(`Inside a custom element. ${SENTENCE}`)),
    ),
  );
  assert.doesNotMatch(JSON.stringify(out), /steal|display|red|iframe|custom-element|ads\.example/);
  assert.match(textOf(out), /Inside a custom element/);
  const allowed = new Set(['id', 'lang', 'dir', 'href', 'src', 'alt', 'width', 'height', 'colspan', 'rowspan', 'start', 'title']);
  for (const node of all(out)) for (const name of Object.keys(node.attrs)) assert.ok(allowed.has(name), name);
});

test('links keep only addresses that open a page or write to someone', () => {
  const link = (href: string) => clean(el('a', { href }, 'here'))[0];
  assert.deepEqual(link('/next'), { tag: 'a', attrs: { href: 'https://news.example/next' }, children: ['here'] });
  assert.equal((link('mailto:me@example.com') as ArticleNode).attrs.href, 'mailto:me@example.com');
  // What's left of the others is their text.
  for (const href of ['javascript:steal()', ' JavaScript:steal()', 'java\nscript:steal()', 'data:text/html,<script>', 'vbscript:x', 'file:///etc/passwd', 'http://[bad']) {
    assert.equal(link(href), 'here', href);
  }
});

test('pictures: the real one behind a lazy loader, and no scripts or trackers', () => {
  const src = (attrs: Record<string, string>) => (clean(el('img', attrs))[0] as ArticleNode | undefined)?.attrs.src;
  assert.equal(src({ src: 'a.jpg' }), 'https://news.example/2026/a.jpg');
  assert.equal(src({ src: 'data:image/gif;base64,R0', 'data-src': '/real.jpg' }), 'https://news.example/real.jpg');
  assert.equal(src({ srcset: '/s.jpg 400w, /l.jpg 1200w' }), 'https://news.example/l.jpg');
  assert.equal(src({ src: '/img/grey-placeholder.png' }), undefined);
  assert.equal(src({ src: 'javascript:steal()' }), undefined);
  assert.equal(src({ src: 'data:text/html,<script>steal()</script>' }), undefined);
  assert.equal(src({ src: '/pixel.gif', width: '1', height: '1' }), undefined);
  assert.equal(widestSource('/a,b.jpg 1x, /c.jpg 2x'), '/c.jpg');
});

test('code keeps its lines, tables their spans, lists their order', () => {
  const pre = clean(el('pre', {}, el('code', {}, el('span', { class: 'k' }, 'let'), ' a = 1;', el('br', {}), '  b();\n')));
  assert.deepEqual(pre, [{ tag: 'pre', attrs: {}, children: ['let a = 1;\n  b();'] }]);
  const lines = clean(el('pre', {}, el('div', {}, 'one'), el('div', {}, 'two')));
  assert.equal(textOf(lines[0] as ArticleNode), 'one\ntwo');
  const [table] = clean(el('table', { onclick: 'x' }, el('tr', {}, el('td', { colspan: '2', rowspan: 'x', style: 'y' }, 'cell'))));
  assert.deepEqual(table, { tag: 'table', attrs: {}, children: [{ tag: 'tr', attrs: {}, children: [{ tag: 'td', attrs: { colspan: '2' }, children: ['cell'] }] }] });
  assert.deepEqual(clean(el('ol', { start: '3' }, el('li', {}, 'c'))), [{ tag: 'ol', attrs: { start: '3' }, children: [{ tag: 'li', attrs: {}, children: ['c'] }] }]);
});

test('loose text between blocks becomes paragraphs', () => {
  const out = clean(el('div', {}, 'Before ', el('b', {}, 'bold'), el('div', {}, 'Inside'), 'After'));
  assert.deepEqual(out.map((n) => (n as ArticleNode).tag), ['p', 'p', 'p']);
  assert.deepEqual(out.map((n) => textOf(n)), ['Before bold', 'Inside', 'After']);
});

test('saved reader options fall back to the usual ones', () => {
  const usual = { size: 19, width: 'medium', font: 'serif', theme: 'auto' };
  assert.deepEqual(readerOptions(undefined), usual);
  assert.deepEqual(readerOptions({ size: 9000, width: 'x', font: 1, theme: null }), usual);
  assert.deepEqual(readerOptions({ size: 24, width: 'wide', font: 'sans', theme: 'sepia' }), { size: 24, width: 'wide', font: 'sans', theme: 'sepia' });
});
