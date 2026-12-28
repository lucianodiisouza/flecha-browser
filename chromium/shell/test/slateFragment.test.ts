/** Changing words in Slate's own tree of a text. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editsFor } from '../lib/richText.ts';
import { editFragment, type SlateNode } from '../lib/slateFragment.ts';
import { compareWords } from '../lib/wordDiff.ts';

const p = (...children: object[]) => ({ type: 'p', children });
const t = (text: string, marks = {}) => ({ text, ...marks });
const bold = { bold: true };
const edited = (tree: object[], before: string, after: string) => editFragment(structuredClone(tree) as SlateNode[], before, compareWords(before, after), editsFor);

const two = [p(t('Les photo que '), t('tu a envoyer', bold), t(' son super.')), p(t('Tu vien ?'))];
const text = 'Les photo que tu a envoyer son super.\nTu vien ?';

test('corrected words keep their marks', () => {
  assert.deepEqual(edited(two, text, 'Les photos que tu as envoyées sont super.\nTu viens ?'), [p(t('Les photos que '), t('tu as envoyées', bold), t(' sont super.')), p(t('Tu viens ?'))]);
});

test('lines come and go around the ones that stay', () => {
  assert.deepEqual(edited(two, text, 'Les photo que tu a envoyer son super. Tu vien ?'), [p(t('Les photo que '), t('tu a envoyer', bold), t(' son super. '), t('Tu vien ?'))]);
  assert.deepEqual(edited(two, text, 'Les photo que tu a envoyer\nson super.\nTu vien ?'), [p(t('Les photo que '), t('tu a envoyer', bold), t('')), p(t('son super.')), p(t('Tu vien ?'))]);
  assert.deepEqual(edited(two, text, `${text}\nMerci\nLéa`), [...two.slice(0, 1), p(t('Tu vien ?')), p(t('Merci')), p(t('Léa'))]);
  assert.deepEqual(edited(two, text, 'Tu vien ?'), [p(t('Tu vien ?'))]);
});

test('an empty line that goes leaves the next one its kind, and an emptied list goes with its items', () => {
  const heading = { type: 'h', id: 7, children: [t('Titre')] };
  assert.deepEqual(edited([p(t('Un')), p(t('')), heading], 'Un\n\nTitre', 'Un\nTitre'), [p(t('Un')), heading]);
  const list = { type: 'ul', children: [{ type: 'li', children: [t('deux')] }] };
  assert.deepEqual(edited([p(t('Un')), list, heading], 'Un\ndeux\nTitre', 'Un\nTitre'), [p(t('Un')), heading]);
  // Two paragraphs made of one don't share its id.
  assert.deepEqual(edited([heading], 'Titre', 'Titre\nsuite'), [heading, { type: 'h', children: [t('suite')] }]);
});

test('soft line breaks, links, and a tree that isn’t the text that was read', () => {
  assert.deepEqual(edited([p(t('un\ndeux'))], 'un\ndeux', 'un deux'), [p(t('un deux'))]);
  const link = p(t('voir '), { type: 'a', url: 'x', children: [t('le site web')] }, t(''));
  assert.deepEqual(edited([link], 'voir le site web', 'Voir le site internet'), [p(t('Voir '), { type: 'a', url: 'x', children: [t('le site internet')] }, t(''))]);
  assert.equal(edited([link], 'voir le site web', 'voir le site\nweb'), undefined);
  assert.equal(edited(two, 'autre chose', 'autre'), undefined);
});
