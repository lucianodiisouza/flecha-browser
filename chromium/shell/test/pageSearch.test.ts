/** Finding seen pages by meaning: what may be kept, how much, and which pages show. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { floorFor, idOf, keptTitle, mayKeep, pack, pageKey, pageText, pickEmbedder, rank, tooMany, unread, type KeptPage } from '../lib/pageSearch.ts';

const page = (n: number, extra: Partial<KeptPage> = {}): KeptPage => ({ space: '', url: `https://site${n}.example/`, title: `Page ${n}`, extract: '', at: n, ...extra });

test('ordinary pages may be kept', () => {
  for (const url of ['https://www.rts.ch/info/article-123.html', 'https://en.wikipedia.org/wiki/Mortgage', 'https://github.com/x/y/issues?q=bug', 'http://blog.example.fr/recettes', 'https://css-tricks.com/grid', 'https://www.capitaux.example/', 'https://www.governo.example/gov.br', 'https://international.example/'])
    assert.ok(mayKeep(url), url);
});

test('banks, mail, health, sign-in and payment pages may not', () => {
  for (const url of [
    'https://www.ubs.com/ch/fr', 'https://ebanking.bcge.ch/x', 'https://www.labanquepostale.fr/', 'https://www.paypal.com/home',
    'https://mail.google.com/mail/u/0/', 'https://outlook.live.com/mail/0/', 'https://web.whatsapp.com/', 'https://www.icloud.com/mail/',
    'https://www.doctolib.fr/medecin/geneve', 'https://www.nhs.uk/conditions/', 'https://www.ameli.fr/assure', 'https://www.healthline.com/x',
    'https://accounts.google.com/', 'https://shop.example/checkout/step-2', 'https://shop.example/fr/mon-compte', 'https://site.example/login.php',
    'https://www.itau.com.br/', 'https://internet.itaucard.com.br/x', 'https://banco.bradesco/html', 'https://www.santander.com.br/', 'https://app.nubank.com.br/', 'https://internetbanking.caixa.gov.br/',
    'https://www.gov.br/pt-br', 'https://meu.inss.gov.br/', 'https://www.unimed.coop.br/', 'https://www.amil.com.br/', 'https://www.sulamerica.com.br/',
    'https://www.wellsfargo.com/', 'https://myaccounts.capitalone.com/x', 'https://digital.fidelity.com/x', 'https://client.schwab.com/', 'https://online.citi.com/', 'https://www.irs.gov/', 'https://www.aetna.com/', 'https://member.uhc.com/',
  ])
    assert.ok(!mayKeep(url), url);
});

test('nor the local network, other schemes, passwords in the address and lists of results', () => {
  for (const url of ['http://localhost:3000/', 'http://192.168.1.1/', 'http://[::1]/', 'http://nas.local/', 'chrome://history/', 'file:///x.html', 'https://me:secret@site.example/', 'https://www.google.com/search?q=mortgage', 'https://duckduckgo.com/?q=mortgage', 'not an address'])
    assert.ok(!mayKeep(url), url);
});

test('nor onion sites, however the address ends', () => {
  for (const url of ['http://abcdef.onion/', 'https://www.abcdef.onion/x', 'http://abcdef.onion./', 'http://ABCDEF.ONION:8080/', 'http://nas.local./']) assert.ok(!mayKeep(url), url);
});

test('a page can’t fill the store with its title or its address', () => {
  assert.equal(keptTitle(' A\n title '), 'A title');
  assert.equal(keptTitle('x'.repeat(1e6)).length, 300);
  assert.ok(!mayKeep(`https://site.example/?x=${'y'.repeat(2000)}`));
});

test('a place in a page is the same page, a # route is not', () => {
  assert.equal(pageKey('https://a.example/x?y=1#part'), 'https://a.example/x?y=1');
  assert.equal(pageKey('https://a.example/#/one'), 'https://a.example/#/one');
  assert.equal(pageKey('https://a.example/#!/one'), 'https://a.example/#!/one');
});

test('two Spaces can have the same page, each its own', () => {
  const mine = page(1, { space: 'work' });
  assert.notEqual(idOf(page(1)), idOf(mine));
  assert.equal(idOf(mine), idOf({ space: 'work', url: mine.url }));
});

test('the oldest pages leave first', () => {
  const pages = [page(3), page(1), page(4), page(2)];
  assert.deepEqual(tooMany(pages, 4), []);
  assert.deepEqual(tooMany(pages, 2).map((p) => p.at), [1, 2]);
});

test('a model that works across languages comes first, and models that write are no use', () => {
  const [nomic, gemma, llama] = ['nomic-embed-text:latest', 'embeddinggemma:300m-qat-q8_0', 'llama3.1:8b'].map((name) => ({ name, size: 1 }));
  assert.equal(pickEmbedder([llama]), undefined);
  assert.equal(pickEmbedder([llama, nomic])?.name, nomic.name);
  assert.equal(pickEmbedder([nomic, llama, gemma])?.name, gemma.name);
  // Another model with a name that starts the same, which Flecha hasn't tried.
  assert.equal(pickEmbedder([{ name: 'nomic-embed-text-v2-moe:latest', size: 1 }]), undefined);
  assert.equal(pageText(pickEmbedder([nomic])!, page(1, { extract: 'Hello' })), 'search_document: Page 1\nsite1.example\nHello');
});

test('pages another model read are read again, the last seen first', () => {
  const vector = new Int8Array(2);
  const pages = [page(1), page(2, { vector, model: 'a' }), page(3, { vector, model: 'b' })];
  assert.deepEqual(unread(pages, 'b').map((p) => p.at), [2, 1]);
});

/** A page whose vector is at `angle` from the question [1, 0]. */
const at = (n: number, angle: number) => page(n, { vector: pack([Math.cos(angle), Math.sin(angle)]) });
const crowd = Array.from({ length: 40 }, (_, i) => at(i + 10, 1.2 + (i % 5) * 0.02));

test('pages that stand out show, best first and few', () => {
  assert.deepEqual(rank([1, 0], [...crowd, at(1, 0.2), at(2, 0.1)]).map((p) => p.at), [2, 1]);
  assert.equal(rank([1, 0], [...crowd, ...crowd, at(1, 0), at(2, 0.1), at(3, 0.2), at(4, 0.3)]).length, 3);
});

test('nothing shows when nothing stands out', () => {
  assert.deepEqual(rank([1, 0], crowd), []);
  assert.deepEqual(rank([1, 0], []), []);
  assert.deepEqual(rank([1, 0], [at(1, 0)]), []);
  // Pages read by a model with vectors of another length don't count.
  assert.deepEqual(rank([1, 0, 0], [...crowd, at(1, 0)]), []);
});

test('the bar rises with the pages, up to a point', () => {
  const floors = [5, 10, 60, 250, 5000].map(floorFor);
  assert.deepEqual([...floors].sort((a, b) => a - b), floors);
  assert.equal(floors.at(-1), 4);
  // Never out of reach: the most one page can stand out from n is √(n-1).
  for (const n of [5, 6, 10, 20]) assert.ok(floorFor(n) < Math.sqrt(n - 1), String(n));
});

test('an index of a few pages still answers, one of fewer does not', () => {
  assert.deepEqual(rank([1, 0], [at(1, 0.1), at(2, 1.2), at(3, 1.3), at(4, 1.25)]), []);
  assert.deepEqual(rank([1, 0], [at(1, 0.1), at(2, 1.2), at(3, 1.3), at(4, 1.25), at(5, 1.2)]).map((p) => p.at), [1]);
});

test('one page under two addresses shows once', () => {
  const twin = { ...at(1, 0.1), url: 'https://site1.example/?utm_source=x' };
  assert.equal(rank([1, 0], [...crowd, at(1, 0.1), twin]).length, 1);
});
