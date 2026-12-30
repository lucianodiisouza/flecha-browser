/** A note's text: edits made at once, checkboxes, links, and the editor that keeps a note in step. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOTE_LIMIT, Store } from '../../shared/store.ts';
import { NotePad, NoteSync, addPageToNote, continueList, diffHunks, diffText, findLinks, mapCaret, mergeEdit, parseNote, toggleBox, type NoteTransport } from '../lib/notes.ts';

// ---- putting edits together ------------------------------------------------------------------

test('diffText finds the one change between two texts', () => {
  assert.deepEqual(diffText('hello world', 'hello brave world'), { at: 6, removed: 0, insert: 'brave ' });
  assert.deepEqual(diffText('hello world', 'hello'), { at: 5, removed: 6, insert: '' });
  assert.deepEqual(diffText('abc', 'abc'), { at: 3, removed: 0, insert: '' });
  assert.deepEqual(diffText('', 'abc'), { at: 0, removed: 0, insert: 'abc' });
});

test('diffText never cuts an emoji in two', () => {
  // Same first half (\ud83d), different second half.
  assert.deepEqual(diffText('a😀b', 'a😁b'), { at: 1, removed: 2, insert: '😁' });
  assert.deepEqual(diffText('😀', '😀😀'), { at: 2, removed: 0, insert: '😀' });
});

test('edits in different places both stand, whichever came first', () => {
  const base = 'one\ntwo\nthree\n';
  const mine = 'one\ntwo\nthree, and more\n';
  const theirs = 'zero\none\ntwo\nthree\n';
  assert.equal(mergeEdit(base, mine, theirs), 'zero\none\ntwo\nthree, and more\n');
  const mine2 = 'zero\none\ntwo\nthree\n';
  const theirs2 = 'one\ntwo\nthree, and more\n';
  assert.equal(mergeEdit(base, mine2, theirs2), 'zero\none\ntwo\nthree, and more\n');
});

test('two insertions at the same place are both kept', () => {
  assert.equal(mergeEdit('ab', 'aXb', 'aYb'), 'aXYb');
  assert.equal(mergeEdit('ab', 'aYb', 'aXb'), 'aYXb');
});

test('edits to the same words keep the note’s and add what was typed after it; nothing typed is lost', () => {
  const merged = mergeEdit('the cat sat', 'the dog sat', 'the bird sat');
  assert.equal(merged, 'the birddog sat');
  // A deletion over words someone else changed gives way.
  assert.equal(mergeEdit('the cat sat', 'the sat', 'the bird sat'), 'the bird sat');
});

test('diffHunks gives one change for each place that differs', () => {
  assert.deepEqual(diffHunks('same', 'same'), []);
  assert.deepEqual(diffHunks('one two three', 'ONE two THREE'), [
    { at: 0, removed: 3, insert: 'ONE' },
    { at: 8, removed: 5, insert: 'THREE' },
  ]);
  assert.deepEqual(diffHunks('a b c', 'a c'), [{ at: 2, removed: 2, insert: '' }]);
});

test('diffHunks rebuilds the text it was given, whatever the edits', () => {
  const words = ['alpha', 'beta', ' ', '\n', '- [ ] ', 'gamma', '😀', 'é', '.', 'x'];
  let seed = 7;
  const random = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  const text = (len: number) => Array.from({ length: len }, () => words[random(words.length)]).join('');
  for (let i = 0; i < 300; i++) {
    const base = text(random(30));
    const next = random(4) === 0 ? text(random(30)) : base.slice(0, random(base.length + 1)) + text(random(4)) + base.slice(random(base.length + 1));
    let at = 0;
    let rebuilt = '';
    for (const h of diffHunks(base, next)) {
      assert.ok(h.at >= at, 'in order, apart');
      rebuilt += base.slice(at, h.at) + h.insert;
      at = h.at + h.removed;
    }
    assert.equal(rebuilt + base.slice(at), next);
  }
});

test('a rewrite too big to tell apart is one change', () => {
  const base = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n');
  const next = Array.from({ length: 2000 }, (_, i) => `row ${i * 7}`).join('\n');
  assert.equal(diffHunks(base, next).length, 1);
  assert.equal(mergeEdit(base, next, base), next);
});

test('several edits in different places all stand, and the ones to words someone else changed give way one by one', () => {
  const base = 'alpha beta gamma delta epsilon';
  // Mine: the first word, a word in the middle and the end. Theirs: the first word, differently.
  const mine = 'ALPHA beta GAMMA delta epsilon, zeta';
  const theirs = 'first beta gamma delta epsilon';
  const merged = mergeEdit(base, mine, theirs);
  // The first word is theirs, with mine after it; the other two edits of mine are in. Nothing is repeated.
  assert.equal(merged, 'firstALPHA beta GAMMA delta epsilon, zeta');
  assert.equal(merged.split('beta').length, 2);
  assert.equal(merged.split('delta').length, 2);
});

test('edits made far apart are not tied together by the words between them', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `item ${i}`);
  const base = lines.join('\n');
  const mine = lines.map((l, i) => (i === 2 ? 'item two' : i === 17 ? 'item seventeen' : l)).join('\n');
  const theirs = lines.map((l, i) => (i === 2 ? 'item 2!' : i === 10 ? 'item ten' : l)).join('\n');
  const merged = mergeEdit(base, mine, theirs).split('\n');
  assert.equal(merged.length, 20);
  assert.equal(merged[10], 'item ten');
  assert.equal(merged[17], 'item seventeen');
  // "2" became "two" and a "!" came after it: both, side by side.
  assert.equal(merged[2], 'item two!');
  assert.equal(merged.filter((l) => l === 'item 5').length, 1);
});

test('merging keeps every word either side typed, over many random edits', () => {
  let seed = 11;
  const random = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  const base = Array.from({ length: 12 }, (_, i) => `line${i} with some words`).join('\n');
  const edit = (text: string, tag: string) => {
    const lines = text.split('\n');
    for (let n = 1 + random(3); n > 0; n--) lines[random(lines.length)] += ` ${tag}${n}`;
    return lines.join('\n');
  };
  for (let i = 0; i < 200; i++) {
    const mine = edit(base, 'M');
    const theirs = edit(base, 'T');
    const merged = mergeEdit(base, mine, theirs);
    for (const tag of mine.match(/M\d/g) ?? []) assert.ok(merged.includes(tag), `${tag} lost`);
    for (const tag of theirs.match(/T\d/g) ?? []) assert.ok(merged.includes(tag), `${tag} lost`);
    for (let n = 0; n < 12; n++) assert.equal(merged.split(`line${n} with`).length, 2, 'a line was repeated');
  }
});

test('an edit that is already there, or none, changes nothing', () => {
  assert.equal(mergeEdit('a', 'ab', 'ab'), 'ab');
  assert.equal(mergeEdit('a', 'a', 'ab'), 'ab');
  assert.equal(mergeEdit('a', 'ab', 'a'), 'ab');
});

test('a caret stays with the words around it when someone else edits', () => {
  assert.equal(mapCaret('hello world', 'big hello world', 8), 12);
  assert.equal(mapCaret('hello world', 'hello world, again', 8), 8);
  assert.equal(mapCaret('hello world', 'hello', 8), 5);
  // Where the other window typed: the caret stays before it.
  assert.equal(mapCaret('ab', 'aXb', 1), 1);
});

// ---- Add Page to Notes -----------------------------------------------------------------------

const page = { title: 'Example  Domain', url: 'https://example.com/' };

test('a page goes in with its title and address, and a selection quoted', () => {
  assert.equal(addPageToNote('', page, NOTE_LIMIT), 'Example Domain\nhttps://example.com/\n');
  assert.equal(
    addPageToNote('', { ...page, selection: ' first line\n\n second   line ' }, NOTE_LIMIT),
    'Example Domain\nhttps://example.com/\n> first line\n> second line\n',
  );
});

test('it comes after what is there, parted by a blank line, ready to type on', () => {
  assert.equal(addPageToNote('milk', page, NOTE_LIMIT), 'milk\n\nExample Domain\nhttps://example.com/\n');
  assert.equal(addPageToNote('milk\n', page, NOTE_LIMIT), 'milk\n\nExample Domain\nhttps://example.com/\n');
  assert.equal(addPageToNote('milk\n\n', page, NOTE_LIMIT), 'milk\n\nExample Domain\nhttps://example.com/\n');
  assert.equal(addPageToNote('  \n', page, NOTE_LIMIT), 'Example Domain\nhttps://example.com/\n');
});

test('a page without a title is just its address', () => {
  assert.equal(addPageToNote('', { title: 'https://a.test/', url: 'https://a.test/' }, NOTE_LIMIT), 'https://a.test/\n');
  assert.equal(addPageToNote('', { title: '', url: 'https://a.test/' }, NOTE_LIMIT), 'https://a.test/\n');
});

test('a long selection is cut to fit, and a full note takes nothing', () => {
  const selection = 'word '.repeat(2000);
  const cut = addPageToNote('', { ...page, selection }, NOTE_LIMIT)!;
  assert.ok(cut.length < 4200 && cut.includes('…\n'));
  const room = addPageToNote('x'.repeat(NOTE_LIMIT - 80), { ...page, selection }, NOTE_LIMIT)!;
  assert.ok(room.length <= NOTE_LIMIT);
  assert.ok(room.includes('https://example.com/'));
  assert.equal(addPageToNote('x'.repeat(NOTE_LIMIT - 10), page, NOTE_LIMIT), undefined);
});

// ---- checkboxes and links --------------------------------------------------------------------

test('lines that start with - [ ] or - [x] are boxes', () => {
  const text = 'Groceries\n- [ ] milk\n- [x] eggs\n  - [X] indented\n- [] not a box\n-[ ] neither\n- [ ]\n- [ ]no space\nplain';
  const boxes = parseNote(text).map((l) => (l.box ? (l.box.checked ? 'x' : '-') : '.'));
  assert.deepEqual(boxes, ['.', '-', 'x', 'x', '.', '.', '-', '.', '.']);
});

test('a box knows where its mark and its text are', () => {
  const text = 'a\n- [x] eggs\n  - [ ] deep';
  const [, eggs, deep] = parseNote(text);
  assert.equal(text[eggs.box!.mark], 'x');
  assert.equal(text.slice(eggs.box!.body, eggs.end), 'eggs');
  assert.equal(text[deep.box!.mark], ' ');
  assert.equal(text.slice(deep.box!.body, deep.end), 'deep');
  assert.deepEqual(
    parseNote('a\n\nb').map((l) => [l.start, l.end]),
    [[0, 1], [2, 2], [3, 4]],
  );
});

test('ticking flips the one box and nothing else', () => {
  const text = '- [ ] milk\n- [x] eggs\n- [ ] bread';
  const lines = parseNote(text);
  assert.equal(toggleBox(text, lines[0].box!.mark), '- [x] milk\n- [x] eggs\n- [ ] bread');
  assert.equal(toggleBox(text, lines[1].box!.mark), '- [ ] milk\n- [ ] eggs\n- [ ] bread');
  assert.equal(toggleBox(toggleBox(text, lines[2].box!.mark), lines[2].box!.mark), text);
  // The note moved on since the box was drawn: nothing is ticked by mistake.
  assert.equal(toggleBox(text, 4), text);
  assert.equal(toggleBox(text, 999), text);
});

test('web addresses are links, without the punctuation after them', () => {
  const text = 'see https://example.com/a?b=1, or (https://example.com/x_(y)). Also http://a.test!';
  assert.deepEqual(
    findLinks(text).map((l) => l.url),
    ['https://example.com/a?b=1', 'https://example.com/x_(y)', 'http://a.test'],
  );
  const [first] = findLinks(text);
  assert.equal(text.slice(first.start, first.end), first.url);
});

test('only web addresses are links', () => {
  assert.deepEqual(findLinks('javascript:alert(1) file:///etc/passwd mailto:a@b.c https:// ftp://x.test'), []);
  assert.deepEqual(findLinks('HTTPS://EXAMPLE.COM/Path').map((l) => l.url), ['HTTPS://EXAMPLE.COM/Path']);
});

test('Return continues a checklist, and ends it on an empty item', () => {
  const text = '- [ ] milk';
  assert.deepEqual(continueList(text, text.length), { from: 10, to: 10, insert: '\n- [ ] ' });
  assert.deepEqual(continueList('  - [x] done', 12), { from: 12, to: 12, insert: '\n  - [ ] ' });
  // In the middle of an item, the rest goes to the next one.
  assert.deepEqual(continueList('- [ ] milk', 7), { from: 7, to: 7, insert: '\n- [ ] ' });
  // Nothing in the item: Return takes the box away.
  assert.deepEqual(continueList('- [ ] a\n- [ ] ', 14), { from: 8, to: 14, insert: '' });
  // Not a box, or the caret is in the box itself.
  assert.equal(continueList('plain text', 5), undefined);
  assert.equal(continueList('- [ ] milk', 3), undefined);
});

// ---- the editor and the stored note ----------------------------------------------------------

test('an edit is sent against what the editor last had, and the answer becomes that', () => {
  const sync = new NoteSync('s', 'milk');
  assert.equal(sync.take(), undefined);
  sync.edit('milk, eggs');
  assert.deepEqual(sync.take(), { base: 'milk', text: 'milk, eggs' });
  // One at a time.
  sync.edit('milk, eggs, bread');
  assert.equal(sync.take(), undefined);
  assert.equal(sync.ack('milk, eggs'), false);
  assert.equal(sync.value, 'milk, eggs, bread');
  assert.deepEqual(sync.take(), { base: 'milk, eggs', text: 'milk, eggs, bread' });
});

test('what another window wrote comes in without overwriting what is being typed', () => {
  const sync = new NoteSync('s', 'one\ntwo');
  sync.edit('one\ntwo, typing');
  assert.equal(sync.remote('zero\none\ntwo'), true);
  assert.equal(sync.value, 'zero\none\ntwo, typing');
  assert.equal(sync.remote('zero\none\ntwo'), false);
});

test('an edit on its way is kept when someone else’s lands first', () => {
  const sync = new NoteSync('s', 'ab');
  sync.edit('aXb');
  const sent = sync.take()!;
  assert.equal(sent.text, 'aXb');
  // The other window's edit was stored before ours.
  sync.remote('aYb');
  assert.equal(sync.value, 'aXYb');
  // The background merged ours into theirs the same way and says so.
  assert.equal(sync.ack(mergeEdit(sent.base, sent.text, 'aYb')), false);
  assert.equal(sync.value, 'aXYb');
  assert.equal(sync.dirty, false);
});

test('a failed send is sent again', () => {
  const sync = new NoteSync('s', 'a');
  sync.edit('ab');
  assert.ok(sync.take());
  sync.fail();
  assert.deepEqual(sync.take(), { base: 'a', text: 'ab' });
});

/** A manual clock and a background to talk to, as the page sees them. */
function lab() {
  const store = new Store({ load: () => undefined, save: () => undefined });
  const view = store.attachView(store.createView({ resume: true }));
  const one = store.activeSpaceOf(view);
  const two = store.newSpace();
  const sent: Array<{ spaceId: string; base: string; text: string }> = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const transport: NoteTransport = {
    get: async (id) => store.noteOf(id),
    edit: async (spaceId, base, text) => {
      sent.push({ spaceId, base, text });
      return store.setNote(spaceId, mergeEdit(base, text, store.noteOf(spaceId)));
    },
  };
  const changed: string[] = [];
  const pad = new NotePad(transport, {
    changed: (id) => changed.push(id),
    schedule: (fn) => {
      const id = nextTimer++;
      timers.set(id, fn);
      return () => void timers.delete(id);
    },
  });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await wait(0);
  };
  const fire = async () => {
    for (const [id, fn] of [...timers]) (timers.delete(id), fn());
    await settle();
  };
  return { store, one, two, sent, pad, timers, changed, fire, settle };
}

test('typing is sent after a pause, to the Space it was typed in', async () => {
  const { store, one, sent, pad, fire } = lab();
  assert.ok(await pad.show(one.id));
  pad.type('milk');
  assert.equal(sent.length, 0);
  pad.type('milk, eggs');
  await fire();
  assert.deepEqual(sent, [{ spaceId: one.id, base: '', text: 'milk, eggs' }]);
  assert.equal(store.noteOf(one.id), 'milk, eggs');
});

test('switching Space while typing sends the text to the Space it was typed in, not the new one', async () => {
  const { store, one, two, sent, pad, fire, timers } = lab();
  await pad.show(one.id);
  pad.type('draft for the first Space');
  // The Space changes before the pause is over.
  const loading = pad.show(two.id);
  assert.equal(pad.current, undefined);
  await loading;
  assert.equal(pad.current!.spaceId, two.id);
  assert.equal(pad.current!.value, '');
  pad.type('second');
  await fire();
  assert.equal(timers.size, 0);
  assert.equal(store.noteOf(one.id), 'draft for the first Space');
  assert.equal(store.noteOf(two.id), 'second');
  assert.deepEqual(
    sent.map((s) => [s.spaceId, s.text]),
    [
      [one.id, 'draft for the first Space'],
      [two.id, 'second'],
    ],
  );
});

test('switching back and forth quickly keeps each text in its own Space', async () => {
  const { store, one, two, pad, fire } = lab();
  await pad.show(one.id);
  pad.type('A1');
  void pad.show(two.id);
  await pad.show(two.id);
  pad.type('B1');
  void pad.show(one.id);
  await pad.show(one.id);
  assert.equal(pad.current!.value, 'A1');
  pad.type('A1 A2');
  await pad.show(two.id);
  pad.type('B1 B2');
  await pad.flush(one.id);
  await fire();
  assert.equal(store.noteOf(one.id), 'A1 A2');
  assert.equal(store.noteOf(two.id), 'B1 B2');
});

test('typing in the middle of a send isn’t lost or sent twice', async () => {
  const { store, one, sent, pad, fire } = lab();
  await pad.show(one.id);
  pad.type('a');
  const flushing = pad.flush(one.id);
  pad.type('ab');
  await flushing;
  await fire();
  assert.equal(store.noteOf(one.id), 'ab');
  assert.deepEqual(
    sent.map((s) => [s.base, s.text]),
    [
      ['', 'a'],
      ['a', 'ab'],
    ],
  );
});

test('a Space deleted while its text is on its way takes no note and nothing loops', async () => {
  const { store, one, two, sent, pad } = lab();
  await pad.show(two.id);
  pad.type('gone');
  store.deleteSpace(two.id);
  await pad.flush(two.id);
  assert.equal(sent.length, 1);
  assert.equal(store.noteOf(two.id), '');
  await pad.flush(two.id);
  assert.equal(sent.length, 1);
  assert.ok(await pad.show(one.id));
});

test('what another window wrote shows up, and the editor’s own news is ignored', async () => {
  const { one, pad, changed } = lab();
  await pad.show(one.id);
  pad.type('mine');
  pad.receive(one.id, 'theirs', 'someone-else');
  assert.deepEqual(changed, [one.id]);
  assert.equal(pad.current!.value, 'minetheirs');
  pad.receive(one.id, 'ignored', pad.id);
  assert.equal(pad.current!.value, 'minetheirs');
});

test('a note the background can’t give isn’t shown as empty and typed over', async () => {
  const pad = new NotePad({ get: () => Promise.reject(new Error('gone')), edit: async () => undefined }, { changed: () => undefined });
  assert.equal(await pad.show('s'), false);
  assert.equal(pad.current, undefined);
  pad.type('lost?');
  assert.equal(pad.current, undefined);
});

// Two windows on the same Space, one typing in the first line and one in the last, saving and
// hearing of each other in any order: when it all settles they and the store agree, and everything
// typed is in the note exactly once. (Two windows changing the very same words at once keep both
// versions, see mergeEdit.)
test('two windows typing at once end up with the same note and lose nothing', async () => {
  for (let seed = 1; seed <= 60; seed++) {
    let random = seed;
    const next = (n: number) => ((random = (random * 1664525 + 1013904223) % 4294967296), Math.floor((random / 4294967296) * n));
    const store = new Store({ load: () => undefined, save: () => undefined });
    const view = store.attachView(store.createView({ resume: true }));
    const space = store.activeSpaceOf(view);
    store.setNote(space.id, 'first\n\nlast');

    // The background handles requests in the order they arrive; each page is told things in order.
    const requests: Array<() => void> = [];
    const inbox = new Map<number, Array<() => void>>();
    const timers = new Map<number, Array<() => void>>();
    const pads: NotePad[] = [];
    const typed: string[] = [];
    const makePad = (index: number) => {
      inbox.set(index, []);
      timers.set(index, []);
      const pad = new NotePad(
        {
          get: async (id) => store.noteOf(id),
          edit: (id, base, text, from) =>
            new Promise((resolve) => {
              requests.push(() => {
                const note = store.setNote(id, mergeEdit(base, text, store.noteOf(id)));
                for (const [i, queue] of inbox) queue.push(() => pads[i].receive(id, note!, from));
                inbox.get(index)!.push(() => resolve(note));
              });
            }),
        },
        {
          changed: () => undefined,
          schedule: (fn) => {
            timers.get(index)!.push(fn);
            return () => void 0;
          },
        },
      );
      pads.push(pad);
    };
    makePad(0);
    makePad(1);
    await Promise.all(pads.map((p) => p.show(space.id)));

    for (let step = 0; step < 150; step++) {
      const i = next(2);
      const pad = pads[i];
      const action = next(4);
      if (action === 0) {
        const value = pad.current!.value;
        // Window 0 types in the first line, window 1 in the last; between the words already there.
        const zone = i === 0 ? [0, value.indexOf('\n\n')] : [value.lastIndexOf('\n\n') + 2, value.length];
        const stops = [zone[0], ...[...value.slice(zone[0], zone[1])].flatMap((c, k) => (c === '>' ? [zone[0] + k + 1] : []))];
        const at = stops[next(stops.length)];
        const token = `<${i}.${step}>`;
        typed.push(token);
        pad.type(value.slice(0, at) + token + value.slice(at));
      } else if (action === 1) timers.get(i)!.shift()?.();
      else if (action === 2) requests.shift()?.();
      else inbox.get(i)!.shift()?.();
      await new Promise((r) => setImmediate(r));
    }
    // Let everything finish.
    for (let round = 0; round < 50; round++) {
      for (const list of timers.values()) while (list.length) list.shift()!();
      for (const pad of pads) pad.flushAll();
      await new Promise((r) => setImmediate(r));
      // One message at a time, as the browser hands them over: what a reply sets going runs before the next arrives.
      while (requests.length) requests.shift()!();
      for (const queue of inbox.values()) {
        while (queue.length) {
          queue.shift()!();
          await new Promise((r) => setImmediate(r));
        }
      }
    }
    const note = store.noteOf(space.id);
    assert.equal(pads[0].current!.value, note, `seed ${seed}: window 0`);
    assert.equal(pads[1].current!.value, note, `seed ${seed}: window 1`);
    for (const token of typed) assert.equal(note.split(token).length - 1, 1, `seed ${seed}: ${token}`);
    assert.ok(note.startsWith('first') || note.includes('first'), 'the words that were there stay');
    assert.equal(note.split('first').length - 1, 1);
    assert.equal(note.split('last').length - 1, 1);
  }
});
