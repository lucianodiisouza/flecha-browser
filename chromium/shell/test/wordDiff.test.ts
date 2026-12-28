/** Comparing two versions of a text, and putting one back into an editor's own text nodes. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editsFor, type Line } from '../lib/richText.ts';
import { compareWords, isRewrite, isSlight, joinNeighbours, mergeWords } from '../lib/wordDiff.ts';

const changed = (before: string, after: string) => joinNeighbours(compareWords(before, after)).filter((c) => !c.same).map((c) => [c.before, c.after]);

test('only the changed words are marked, and both versions can be rebuilt', () => {
  const [before, after] = ["Les photo que tu a envoyer\nson super, l'ecole aussi 👩‍👧", "Les photos que tu as envoyées\nsont super, l'école aussi 👩‍👧"];
  for (const changes of [compareWords(before, after), joinNeighbours(compareWords(before, after))]) {
    assert.equal(changes.map((c) => c.before).join(''), before);
    assert.equal(changes.map((c) => c.after).join(''), after);
  }
  assert.deepEqual(changed(before, after), [['photo', 'photos'], ['a envoyer', 'as envoyées'], ['son', 'sont'], ['ecole', 'école']]);
  // Each word beside its own correction, also when a line break takes the place of a space.
  assert.deepEqual(compareWords('tu a envoyer son', 'tu as envoyées\nsont').filter((c) => !c.same).map((c) => [c.before, c.after]), [['a', 'as'], ['envoyer son', 'envoyées\nsont']]);
  assert.deepEqual(changed('a b', 'a b'), []);
  assert.deepEqual(changed('', 'a'), [['', 'a']]);
});

test('other spaces and apostrophes aren’t changes, and the author’s are kept', () => {
  assert.deepEqual(changed('l’été : 12\u00a0CHF', "l'été : 12 CHF"), []);
  assert.equal(mergeWords(compareWords('l’ete : 12\u00a0CHF', "l'été : 12 CHF")), 'l’été : 12\u00a0CHF');
  assert.deepEqual(changed('a\nb', 'a b'), [['\n', ' ']]);
});

test('a correction is told from a rewrite', () => {
  assert.ok(isSlight({ before: 'sa', after: 'ça', same: false }));
  assert.ok(isSlight({ before: '', after: 'ne ', same: false }));
  assert.ok(!isSlight({ before: 'demandé', after: 'sollicité', same: false }));
  assert.ok(!isRewrite(compareWords("Je vous confirme que les documents que vous m'avez demander on été envoyé hier.", "Je vous confirme que les documents que vous m'avez demandés ont été envoyés hier.")));
  assert.ok(isRewrite(compareWords("Je vous écrit au sujet de l'offre d'hier.", 'Je me permets de vous contacter concernant votre proposition du jour précédent.')));
});

test('a long text is compared quickly', () => {
  const text = 'Un mot puis un autre, et encore. '.repeat(180);
  const start = Date.now();
  assert.equal(changed(text, text.replaceAll('autre', 'autres')).length, 180);
  assert.ok(Date.now() - start < 3000);
});

/** Text nodes stand in as objects with their text. */
type Node = { data: string };
const line = (...nodes: Node[]): Line<Node> => ({ text: nodes.map((n) => n.data).join(''), letters: nodes.flatMap((node) => [...node.data].map((_, offset) => ({ node, offset }))) });
const emptyLine = (node: Node): Line<Node> => ({ text: '', letters: [], empty: { node, offset: 0 } });
/** Makes the edits in the nodes, and gives the line breaks taken out. */
const apply = (lines: Line<Node>[], after: string) => {
  const joined: number[] = [];
  const edits = editsFor(lines, compareWords(lines.map((l) => l.text).join('\n'), after));
  for (const edit of edits ?? []) {
    if ('join' in edit) joined.push(edit.line);
    else edit.node.data = edit.node.data.slice(0, edit.offset) + edit.insert + edit.node.data.slice(edit.offset + edit.remove);
  }
  return edits && joined;
};

test('changed words go into the run of text they were in, so bold stays bold', () => {
  const [plain, bold, end, second] = [{ data: 'Les ' }, { data: 'nouvelle offre' }, { data: ' son la' }, { data: 'a demain' }];
  assert.deepEqual(apply([line(plain, bold, end), line(second)], 'Les nouvelles offres sont là !\nÀ demain'), []);
  assert.deepEqual([plain, bold, end, second].map((n) => n.data), ['Les ', 'nouvelles offres', ' sont là !', 'À demain']);
});

test('a change across two runs goes in the first', () => {
  const [a, b] = [{ data: 'bon' }, { data: 'jours Léa' }];
  assert.deepEqual(apply([line(a, b)], 'Salut Léa'), []);
  assert.equal(a.data + b.data, 'Salut Léa');
});

test('lines that come or go leave the others alone', () => {
  const three = () => [{ data: 'un' }, { data: 'deux' }, { data: 'trois' }];
  const after = (nodes: Node[], text: string) => [apply(nodes.map((n) => line(n)), text), nodes.map((n) => n.data)];
  assert.deepEqual(after(three(), 'un\ntrois'), [[1], ['un', '', 'trois']]);
  assert.deepEqual(after(three(), 'un\ndeux'), [[1], ['un', 'deux', '']]);
  assert.deepEqual(after(three(), 'un deux\ntrois'), [[0], ['un ', 'deux', 'trois']]);
  assert.deepEqual(after(three(), 'un\ndeux\nencore\ntrois'), [[], ['un', 'deux', 'encore\ntrois']]);
  const hollow = { data: '' };
  assert.deepEqual(apply([line({ data: 'un' }), emptyLine(hollow)], 'un\ndeux'), []);
  assert.equal(hollow.data, 'deux');
  // An empty line with no place to write in.
  assert.equal(apply([line({ data: 'un' }), { text: '', letters: [] }], 'un\ndeux'), undefined);
});

test('versions too long to compare are one change, and quickly', () => {
  const [before, after] = ['a '.repeat(3000), '. '.repeat(6000)];
  assert.deepEqual(compareWords(before, after), [{ before, after, same: false }]);
  assert.equal(compareWords(before, before)[0].same, true);
});
