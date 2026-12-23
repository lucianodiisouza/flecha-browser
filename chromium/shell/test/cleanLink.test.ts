/** Links without their trackers. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanLink, linkToCopy } from '../lib/cleanLink.ts';

const same = (link: string) => assert.equal(cleanLink(link), link, link);
const clean = (link: string, expected: string) => {
  assert.equal(cleanLink(link), expected, link);
  // Cleaning twice changes nothing more.
  assert.equal(cleanLink(expected), expected, `again: ${expected}`);
};

test('utm_ parameters go, the others keep their bytes and order', () => {
  clean('https://example.com/a?b=1&utm_source=x&c=%20d+e&utm_medium=y&utm_campaign=z', 'https://example.com/a?b=1&c=%20d+e');
  clean('https://example.com/?z=%e2%9c%93&utm_term=t&a=b&c', 'https://example.com/?z=%e2%9c%93&a=b&c');
});

test('the click ids and mailing trackers go', () => {
  const names = [
    'fbclid', 'gclid', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'ttclid', 'twclid', 'yclid', 'igsh', 'igshid',
    'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'mkt_tok', 'srsltid', 'mibextid',
  ];
  for (const name of names) {
    clean(`https://example.com/page?id=7&${name}=abc123`, 'https://example.com/page?id=7');
    clean(`https://example.com/page?${name}=abc123&id=7`, 'https://example.com/page?id=7');
  }
});

test('with nothing left, the question mark goes too', () => {
  clean('https://example.com/page?utm_source=x&fbclid=y', 'https://example.com/page');
  clean('https://example.com/page?fbclid=y&', 'https://example.com/page');
  clean('https://example.com/?gclid', 'https://example.com/');
  clean('https://example.com/?fbclid=', 'https://example.com/');
});

test('the fragment stays as it is', () => {
  clean('https://example.com/p?utm_source=x#section', 'https://example.com/p#section');
  clean('https://example.com/p?a=1&fbclid=x#/route?utm_source=keep', 'https://example.com/p?a=1#/route?utm_source=keep');
  clean('https://example.com/p#frag?utm_source=x', 'https://example.com/p#frag?utm_source=x');
});

test('names are matched in any case and when percent-encoded', () => {
  clean('https://example.com/?UTM_Source=x&a=1&FBCLID=y', 'https://example.com/?a=1');
  clean('https://example.com/?utm%5Fsource=x&a=1', 'https://example.com/?a=1');
});

test('every copy of a parameter goes', () => {
  clean('https://example.com/?utm_source=a&x=1&utm_source=b', 'https://example.com/?x=1');
});

test('the host may carry a port and credentials', () => {
  clean('https://user:pw@example.com:8443/a?utm_source=x&b=1', 'https://user:pw@example.com:8443/a?b=1');
  clean('http://localhost:3000/?fbclid=x', 'http://localhost:3000/');
});

test('nothing to remove: the link comes back identical', () => {
  for (const link of [
    'https://example.com',
    'https://example.com/',
    'https://example.com/?',
    'https://example.com?x',
    'https://example.com/?a=1&&b=2',
    'https://example.com/?a=1&b=2&',
    'https://example.com/a%20b/c?q=a%20b&r=%E2%9C%93&s=%e2%9c%93#top',
    'https://example.com/?q=100%&bad=%ZZ',
    'https://example.com/?a=1;utm_source=x',
    'https://example.com/?a[]=1&a[]=2&b=a+b',
    'HTTPS://EXAMPLE.COM/Path?Q=Value',
    'https://example.com/#/app?utm_source=x',
    'https://example.com/watch?t=42&s=1&si=abc&pp=x&ref=1&qid=2',
  ]) same(link);
});

test('parameters that only look like trackers stay', () => {
  same('https://example.com/?utm=1&utmsource=2&gclidx=3&myfbclid=4&_gclid=5&xutm_source=6');
  // A tracker's name inside a value is not a parameter.
  same('https://example.com/?next=https%3A%2F%2Fother.example%2F%3Futm_source%3Da%26fbclid%3Db');
  same('https://example.com/?q=utm_source&r=fbclid');
  same('https://example.com/?redirect=/a?utm_source');
});

test('only http and https links are touched', () => {
  for (const link of [
    '',
    'example.com/?utm_source=x',
    'mailto:me@example.com?utm_source=x',
    'chrome://settings/?utm_source=x',
    'chrome-extension://abcdef/page.html?fbclid=x',
    'file:///tmp/a.html?utm_source=x',
    'about:blank',
    'data:text/html,<p>?utm_source=x</p>',
    'javascript:void(0)?utm_source=x',
    'ftp://example.com/?utm_source=x',
    ' https://example.com/?utm_source=x',
  ]) same(link);
  clean('HTTPS://example.com/?utm_source=x&a=1', 'HTTPS://example.com/?a=1');
});

test('a signed link is left alone', () => {
  same('https://bucket.s3.amazonaws.com/f.png?X-Amz-Signature=abc&utm_source=x');
  same('https://cdn.example.com/f.png?utm_source=x&sig=abc&exp=1');
  same('https://cdn.example.com/f.png?utm_source=x&Signature=abc');
});

test('YouTube: the share id goes, the time stays', () => {
  clean('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42&si=AbCdEf', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42');
  clean('https://youtu.be/dQw4w9WgXcQ?si=AbCdEf&t=42s', 'https://youtu.be/dQw4w9WgXcQ?t=42s');
  clean('https://youtu.be/dQw4w9WgXcQ?si=AbCdEf', 'https://youtu.be/dQw4w9WgXcQ');
  clean('https://m.youtube.com/watch?v=a&pp=ygUHbmV2ZXI%3D&list=PL1&index=2', 'https://m.youtube.com/watch?v=a&list=PL1&index=2');
  clean('https://music.youtube.com/watch?v=a&si=x&utm_source=y', 'https://music.youtube.com/watch?v=a');
  same('https://www.youtube.com/watch?v=a&t=1h2m3s');
  same('https://www.youtube.com/watch?v=a&list=PL1&index=2&start_radio=1');
  // Nothing of YouTube's applies elsewhere.
  same('https://example.com/watch?v=a&si=x&pp=y');
  same('https://notyoutube.com/watch?v=a&si=x');
});

test('Spotify: the share id goes', () => {
  clean('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=0123456789abcdef', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC');
  clean('https://open.spotify.com/album/1?si=x&utm_source=copy-link&context=spotify%3Aplaylist%3A2', 'https://open.spotify.com/album/1?context=spotify%3Aplaylist%3A2');
  // As the address of a tab opened from a shared link.
  clean('https://open.spotify.com/intl-fr/track/4cOdK2wGLETKBW3PvgPWqT?si=2f1e3d4c5b6a7988&nd=1&dlsi=93caeb15c7ee4faa', 'https://open.spotify.com/intl-fr/track/4cOdK2wGLETKBW3PvgPWqT');
  same('https://example.com/?nd=1&dlsi=93caeb15c7ee4faa');
  same('https://example.com/track/1?si=x');
});

test('X: s and t go, on x.com and twitter.com only', () => {
  clean('https://x.com/user/status/123?s=20&t=Abc_def-123', 'https://x.com/user/status/123');
  clean('https://twitter.com/user/status/123?s=46&t=Abc&lang=fr', 'https://twitter.com/user/status/123?lang=fr');
  clean('https://mobile.twitter.com/user?s=21&ref_src=twsrc%5Etfw', 'https://mobile.twitter.com/user');
  same('https://x.com/search?q=cats&src=typed_query&f=live');
  // A site's own search or time stays.
  same('https://blog.example.com/?s=hello&t=5');
  same('https://notx.com/?s=hello');
  same('https://x.com.example.org/?s=hello');
});

test('Amazon: the ref path part and the tracking parameters go', () => {
  clean(
    'https://www.amazon.com/dp/B08N5WRWNW/ref=sr_1_1?crid=1A2B&keywords=echo+dot&qid=1700000000&sprefix=echo%2Caps%2C200&sr=1-1&pd_rd_i=B08N5WRWNW&psc=1',
    'https://www.amazon.com/dp/B08N5WRWNW?keywords=echo+dot&psc=1',
  );
  // Taken from a real search result, as the tab's address was after the page had loaded (it opens the same product).
  clean(
    'https://www.amazon.com/Anker-Charging-MacBook-Galaxy-Charger/dp/B088NRLMPV/ref=sr_1_1?dib=eyJ2IjoiMSJ9.NRfx&dib_tag=se&keywords=usb%2Bc%2Bcable&qid=1798065604&sr=8-1&th=1',
    'https://www.amazon.com/Anker-Charging-MacBook-Galaxy-Charger/dp/B088NRLMPV?keywords=usb%2Bc%2Bcable&th=1',
  );
  clean('https://www.amazon.co.uk/Some-Title/dp/B000000000/ref=pd_rhf_dp_s_pd_crcd_d_sccl_1_1/258-1?pd_rd_w=a&pf_rd_p=b&pf_rd_r=c&pd_rd_r=d&pd_rd_wg=e&th=1', 'https://www.amazon.co.uk/Some-Title/dp/B000000000/258-1?th=1');
  clean('https://www.amazon.de/gp/product/B000/ref=ppx_yo_dt_b_asin_title_o00_s00?ie=UTF8&psc=1', 'https://www.amazon.de/gp/product/B000?ie=UTF8&psc=1');
  clean('https://www.amazon.com.au/dp/B000?ref_=nav_x&pf_rd_t=101&pf_rd_i=1&pf_rd_m=2&pf_rd_s=3', 'https://www.amazon.com.au/dp/B000');
  clean('https://www.amazon.co.jp/dp/B000/ref=cm_sw_r_cp_ud_dp_X?_encoding=UTF8', 'https://www.amazon.co.jp/dp/B000?_encoding=UTF8');
  clean('https://www.amazon.fr/s?k=livre&ref=nb_sb_noss&crid=X', 'https://www.amazon.fr/s?k=livre');
  // The variant, the seller and the affiliate tag are what the page is about.
  same('https://www.amazon.com/dp/B000?th=1&psc=1&smid=A1&tag=someone-20');
  // Only Amazon's own hosts.
  same('https://notamazon.com/dp/x/ref=y?qid=1&pd_rd_i=2');
  same('https://amazon.com.example.org/dp/x/ref=y?qid=1');
  same('https://www.amazon.example/dp/x/ref=y');
  same('https://example.com/ref=abc?ref=1&qid=2');
});

test('the general and the site rules work together', () => {
  clean('https://www.youtube.com/watch?v=a&utm_source=x&si=y&fbclid=z&t=9', 'https://www.youtube.com/watch?v=a&t=9');
});

test('linkToCopy follows the setting, on when unset', () => {
  const link = 'https://example.com/?a=1&utm_source=x';
  assert.equal(linkToCopy(link, undefined), 'https://example.com/?a=1');
  assert.equal(linkToCopy(link, true), 'https://example.com/?a=1');
  assert.equal(linkToCopy(link, false), link);
});
