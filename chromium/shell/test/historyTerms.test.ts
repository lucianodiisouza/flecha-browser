/** Finding a page of the history from a description: the words asked of a model, and the titles they fit. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findByTerms, readTerms, sameWord, termMessages } from '../lib/historyTerms.ts';

const entry = (title: string, url: string, lastVisit = 0) => ({ title, url, lastVisit });
const HISTORY = [
  entry('Hameçonnage — Wikipédia', 'https://fr.wikipedia.org/wiki/Hame%C3%A7onnage'),
  entry('Mot de passe — Wikipédia', 'https://fr.wikipedia.org/wiki/Mot_de_passe'),
  entry('Mortgage - Wikipedia', 'https://en.wikipedia.org/wiki/Mortgage'),
  entry('Federal Home Loan Banks - Wikipedia', 'https://en.wikipedia.org/wiki/Federal_Home_Loan_Banks'),
  entry('Git - Rebasing', 'https://git-scm.com/book/en/v2/Git-Branching-Rebasing'),
  entry('Four-day workweek - Wikipedia', 'https://en.wikipedia.org/wiki/Four-day_workweek'),
  entry('Shopping list', 'https://notes.example/a/%E0%A4%A'),
];
const titles = (terms: string[], history = HISTORY) => findByTerms(terms, history).map((e) => e.title.split(/ [-—] Wiki/)[0]);

test('the model gets the description and the languages, and nothing else', () => {
  const [system, user] = termMessages(`  ${'a page about bees '.repeat(40)}`, ['French', 'English']);
  assert.match(system.content, /in French and in English/);
  assert.equal(user.content.length, 300);
  assert.ok(user.content.startsWith('a page about bees'));
});

test('terms are read from JSON, also with text around it or cut short', () => {
  assert.deepEqual(readTerms('{"terms": ["phishing", " hameçonnage ", "phishing", ""]}'), ['phishing', 'hameçonnage']);
  assert.deepEqual(readTerms('Here you are:\n```json\n{"terms": ["kimchi"]}\n```'), ['kimchi']);
  assert.deepEqual(readTerms('{"terms": ["kimchi", "chou fermenté", "Korean fo'), ['kimchi', 'chou fermenté']);
  assert.deepEqual(readTerms('- kimchi\n- chou fermenté\n'), ['kimchi', 'chou fermenté']);
  assert.deepEqual(readTerms('{"terms": [1, null]}'), []);
  assert.deepEqual(readTerms('I can’t help with that.'), []);
});

test('a word is found in its other forms, not in words that only start the same', () => {
  for (const [a, b] of [['abeille', 'abeilles'], ['rebase', 'rebasing'], ['beekeeping', 'beekeeper'], ['portugal', 'portugais']]) assert.ok(sameWord(a, b), `${a} ${b}`);
  for (const [a, b] of [['internet', 'interest'], ['port', 'portugal'], ['cat', 'cats'], ['contrat', 'controle']]) assert.ok(!sameWord(a, b), `${a} ${b}`);
});

test('titles with a whole term show, whatever the accents, in either language', () => {
  assert.deepEqual(titles(['phishing', 'HAMECONNAGE', 'mail frauduleux']), ['Hameçonnage']);
  assert.deepEqual(titles(['semaine de quatre jours', 'four-day week', 'workweek']), ['Four-day workweek']);
  assert.deepEqual(titles(['git rebase', 'squash commits']), ['Git - Rebasing']);
});

test('one word of a term is not enough, and nothing shows when nothing fits', () => {
  assert.deepEqual(titles(['mot croisé', 'home cooking']), []);
  assert.deepEqual(titles([]), []);
  assert.deepEqual(titles(['the', 'de la']), []);
  assert.deepEqual(titles(['mortgage'], []), []);
});

test('a title that is all about it comes before one that mentions it, then the last seen', () => {
  const history = [
    entry('How a mortgage works, and ten other questions people ask', 'https://a.example/1', 9),
    entry('Mortgage', 'https://b.example/', 1),
    entry('Mortgage', 'https://c.example/', 5),
    ...HISTORY.slice(0, 2),
  ];
  assert.deepEqual(findByTerms(['mortgage'], history).map((e) => e.url), ['https://c.example/', 'https://b.example/', 'https://a.example/1']);
});

test('the name of a site says little: a rare word comes before it', () => {
  assert.equal(titles(['Wikipedia', 'mortgage'])[0], 'Mortgage');
});

test('a history of one page still answers', () => {
  assert.deepEqual(titles(['mortgage'], [HISTORY[2]]), ['Mortgage']);
});

test('one page under two addresses shows once', () => {
  assert.equal(findByTerms(['mortgage'], [...HISTORY, entry('Mortgage - Wikipedia', 'https://en.wikipedia.org/wiki/Mortgage?utm_source=x')]).length, 1);
});
