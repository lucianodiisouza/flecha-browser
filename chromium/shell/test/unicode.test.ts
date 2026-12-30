// Run: node --experimental-transform-types --test chromium/shell/test/unicode.test.ts
import assert from 'node:assert/strict';
import { domainToASCII } from 'node:url';
import { test } from 'node:test';
import { IDN_DOMAINS } from '../../shared/idnDomains.ts';
import { cut, endsInIdnDomain, finder, firstGrapheme, fold, initial, lastGrapheme, plainHost, readableHost, readableUrl } from '../../shared/unicode.ts';
import { Store, linkRuleSpace, normalizeMatch } from '../../shared/store.ts';
import { parseHostPatterns, showsErrorBadge } from '../lib/consoleBadge.ts';
import { webAddress } from '../lib/url.ts';

const EMOJIS = ['🏠', '❤️', '🇨🇭', '👍🏽', '👩‍💻', '👨‍👩‍👧', '🏳️‍🌈', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '1️⃣'];

test('an emoji is one character, whatever it is made of', () => {
  for (const emoji of EMOJIS) {
    assert.equal(firstGrapheme(` ${emoji}🎨`), emoji);
    assert.equal(lastGrapheme(`🎨${emoji} `), emoji);
    assert.equal(initial(`${emoji} Films`), emoji);
  }
  assert.equal(firstGrapheme('  '), undefined);
  assert.equal(lastGrapheme(undefined), undefined);
});

test('names are cut between characters', () => {
  assert.equal(cut('Films', 40), 'Films');
  assert.equal(cut('abcdef', 3), 'abc');
  for (const emoji of EMOJIS) {
    const cutShort = cut('a'.repeat(39) + emoji, 40);
    assert.equal(cutShort, emoji.length === 1 ? `${'a'.repeat(39)}${emoji}` : 'a'.repeat(39), emoji);
    assert.ok(cutShort.isWellFormed());
  }
  assert.equal(cut('e\u0301e\u0301', 3), 'e\u0301');
});

test('a Space keeps its whole emoji and a well-formed name', () => {
  const store = new Store({ load: () => undefined, save: () => {} } as never);
  const id = store.state.spaces[0].id;
  for (const emoji of EMOJIS) {
    store.updateSpace(id, { emoji, name: 'a'.repeat(39) + emoji });
    assert.equal(store.state.spaces[0].emoji, emoji);
    assert.ok(store.state.spaces[0].name.isWellFormed());
  }
  store.updateSpace(id, { emoji: '' });
  assert.equal(store.state.spaces[0].emoji, undefined);
});

test('the letter of a name, in its own alphabet', () => {
  assert.equal(initial('école'), 'É');
  assert.equal(initial('中文.com', { letters: true }), '中');
  assert.equal(initial('--пример.рф', { letters: true }), 'П');
  assert.equal(initial('ßtraße'), 'ß');
  assert.equal(initial(''), '•');
  assert.equal(initial('…', { letters: true }), '•');
});

test('a search minds neither accents, capitals nor the way letters are stored', () => {
  const found = (query: string, ...texts: string[]) => finder(query)(...texts);
  assert.ok(found('economie', 'Économie de la Suisse'));
  assert.ok(found('ÉCO', 'economie'));
  assert.ok(found('cafe\u0301', 'Café'));
  assert.ok(found('oeuvre', 'Œuvres complètes'));
  assert.ok(found('strasse', 'Straße'));
  assert.ok(found('lodz', 'Łódź'));
  assert.ok(found('istanbul', 'İstanbul'));
  assert.ok(found('ABC', 'ＡＢＣ'));
  assert.ok(found('москва', 'МОСКВА'));
  assert.ok(found('ラーメン', 'ラーメン屋'));
  assert.ok(found('', 'anything') && found('  ', 'anything'));
  assert.ok(!found('tokyo', '東京'));
  assert.ok(!found('´', 'cafe'));
  assert.equal(fold('Plain ASCII^'), 'plain ascii^');
  // An address matches as it reads and as it is.
  assert.ok(found('économie', 'https://fr.wikipedia.org/wiki/%C3%89conomie'));
  assert.ok(found('пример', 'https://xn--e1afmkfd.xn--p1ai/'));
  assert.ok(found('xn--mnchen', 'https://xn--mnchen-3ya.de/'));
});

test('hosts show in the letters they were registered in', () => {
  for (const host of [
    'пример.рф', 'россия.рф', 'сасао.рф', 'президент.рф', 'παράδειγμα.ελ', '例え.jp', '東京タワー.jp', 'スーパー.みんな',
    '中国政府.政务.cn', '삼성.한국', 'مثال.السعودية', 'דוגמה.קום', 'उदाहरण.भारत', 'ตัวอย่าง.ไทย', 'jr東日本.jp', 'www.пример.example.com',
  ]) {
    const encoded = domainToASCII(host);
    assert.ok(encoded.includes('xn--'), host);
    assert.equal(readableHost(encoded), host);
    assert.equal(readableHost(`${encoded}:8080`), `${host}:8080`);
  }
  for (const host of ['github.com', 'localhost:3000', '[::1]:80', '']) assert.equal(readableHost(host), host);
});

test('a host that could pass for another stays encoded', () => {
  for (const host of [
    'аpple.com', // Cyrillic а, then Latin letters
    'аррӏе.com', // Cyrillic from end to end
    'сасао.com', 'раураӏ.com',
    'аррӏе.みんな', 'сасао.中国', 'сасао.ελ', 'οοο.рф', // a domain in other letters explains nothing
    'googlé.com', 'pаypal.com', 'páypal.com', 'mícrosoft-login.com', 'www.fácebook.com',
    'chasẹ.com', 'bankofamerịca.com', 'microsoftonlịne.com', 'paypálsecure.com',
    'münchen.de', 'việtnam.vn', 'www.bücher.example.com', 'пример.vermögensberater', // Latin with an accent, whoever it belongs to
    'gοοgle.com', // Greek omicrons
    'ıcloud.com', 'faĸtly.com',
    'exampleー.com', 'ノgithub.com', // look like "-" and "/"
    'ᏢᎪᎽ.com', // Cherokee
    'a\u0338b.com',
    'примерexample.com',
  ]) {
    const encoded = domainToASCII(host);
    assert.ok(encoded.includes('xn--'), host);
    assert.equal(readableHost(encoded), encoded, host);
  }
  // Not an encoding of anything.
  for (const host of ['xn--.com', 'xn--a.com', 'xn--99999999.com', 'xn--*.com']) assert.equal(readableHost(host), host);
});

test('every domain in the list reads back', () => {
  assert.equal(IDN_DOMAINS.size, 151);
  for (const domain of IDN_DOMAINS) {
    assert.ok(domainToASCII(domain).startsWith('xn--'), domain);
    assert.ok(endsInIdnDomain(`nic.${domain}`), domain);
    assert.equal(webAddress(domainToASCII(`nic.${domain}`)), `https://${domainToASCII(`nic.${domain}`)}`);
  }
});

test('addresses read in letters and still open the same page', () => {
  const cases: Record<string, string> = {
    'https://fr.wikipedia.org/wiki/%C3%89conomie?q=%C3%A9t%C3%A9#Gen%C3%A8ve': 'https://fr.wikipedia.org/wiki/Économie?q=été#Genève',
    'https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC': 'https://ja.wikipedia.org/wiki/東京',
    'https://xn--mnchen-3ya.de/caf%c3%a9': 'https://xn--mnchen-3ya.de/café',
    'https://xn--e1afmkfd.xn--p1ai/caf%c3%a9': 'https://пример.рф/café',
    'https://a.com/%F0%9F%8E%AC': 'https://a.com/🎬',
    'file:///Users/me/%C3%89cole/a%20b.html': 'file:///Users/me/École/a%20b.html',
  };
  for (const [url, read] of Object.entries(cases)) {
    assert.equal(readableUrl(url), read);
    assert.equal(new URL(read).href.toLowerCase(), new URL(url).href.toLowerCase());
  }
});

test('what could mislead or break an address stays encoded', () => {
  for (const url of [
    'https://a.com/a%2Fb%3Fc%23d%25e%20f', // delimiters
    'https://a.com/%E2%80%AEgpj.exe', // right-to-left override
    'https://a.com/%E2%80%8B%C2%A0%E3%80%80', // characters nobody sees
    'https://a.com/%E2%81%84evil%EF%BC%8F', // look like a slash
    'https://a.com/%F0%9F%94%92', // the padlock
    'https://a.com/caf%E9', // Latin-1
    'https://a.com/%25C3%25A9',
    'https://xn--mgbh0fb.xn--mgberp4a5d4ar/%D8%B9', // the path would run into the host
    'data:text/html,%C3%A9', 'chrome-extension://abc/%C3%A9', 'about:blank', 'not a url %C3%A9',
  ]) {
    const read = readableUrl(url);
    if (url.includes('xn--')) assert.ok(read.endsWith('/%D8%B9'), read);
    else assert.equal(read, url);
  }
  assert.equal(readableUrl('https://a.com/%C3%A9%E2%80%AE%C3%A9'), 'https://a.com/é%E2%80%AEé');
});

test('names in any alphabet typed in the address bar open', () => {
  const opens = ['пример.рф', 'ПРИМЕР.РФ', 'пример.рф/путь?a=1#b', 'пример.рф:8080', 'xn--e1afmkfd.xn--p1ai', '例え。コム', '百度。com', '中国政府.政务', 'مثال.السعودية', 'münchen.de', '例え.jp'];
  for (const typed of opens) assert.equal(webAddress(typed), `https://${typed}`);
  const searches = ['元気。はい', '元気。ok', 'c’est.ça', 'Où est.il', 'привет.мир', 'пример.рф погода', 'рф', '.рф', 'user@пример.рф', '東京', '🎬', 'a/b.рф'];
  for (const typed of searches) assert.equal(webAddress(typed), undefined, typed);
});

test('Air Traffic Control rules match however the address is written', () => {
  const space = (match: string, url: string) => linkRuleSpace([{ id: 'r', match: normalizeMatch(match), spaceId: 'S' }], url);
  assert.equal(space('München.de', 'https://www.münchen.de/x'), 'S');
  assert.equal(space('xn--mnchen-3ya.de', 'https://münchen.de/'), 'S');
  assert.equal(space('fr.wikipedia.org/wiki/Économie', 'https://fr.wikipedia.org/wiki/%C3%89conomie'), 'S');
  assert.equal(space('fr.wikipedia.org/wiki/%C3%89conomie', 'https://fr.wikipedia.org/wiki/Économie/a'), 'S');
  assert.equal(space('munchen.de', 'https://münchen.de/'), undefined);
  assert.equal(space('github.com/flecha', 'https://GitHub.com/Flecha/x'), 'S');
});

test('hidden hosts may have accents', () => {
  assert.deepEqual(parseHostPatterns('http://Café.local:80/x, *.naïf.test'), ['café.local', '*.naïf.test']);
  const hidden = parseHostPatterns('café.local *.naïf.test');
  assert.equal(showsErrorBadge('http://café.local/', hidden), false);
  assert.equal(showsErrorBadge('http://a.naïf.test/', hidden), false);
  assert.equal(showsErrorBadge('http://cafe.local/', hidden), true);
  assert.equal(plainHost('Café.local'), 'xn--caf-dma.local');
});
