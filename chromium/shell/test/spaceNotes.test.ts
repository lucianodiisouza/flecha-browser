/** A Space's note in the Store: kept, limited, saved, exported and deleted with its Space. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOTE_LIMIT, Store, clampNote, hasNote } from '../../shared/store.ts';
import type { BrowserState } from '../../shared/types';

function setup(saved?: BrowserState) {
  let json: string | undefined = saved && JSON.stringify(saved);
  const store = new Store({ load: () => (json ? (JSON.parse(json) as BrowserState) : undefined), save: (j) => (json = j) });
  const view = store.attachView(store.createView({ resume: true }));
  const home = store.activeSpaceOf(view);
  const work = store.newSpace();
  let changes = 0;
  store.onChange(() => changes++);
  return { store, view, home, work, saved: () => json, changes: () => changes };
}

test('a note is kept per Space', () => {
  const { store, home, work } = setup();
  assert.equal(store.noteOf(home.id), '');
  assert.equal(store.setNote(home.id, 'buy milk'), 'buy milk');
  assert.equal(store.noteOf(home.id), 'buy milk');
  assert.equal(store.noteOf(work.id), '');
  assert.equal('note' in work, false);
});

test('text is kept as typed, spaces and blank lines too; an empty note is no note', () => {
  const { store, home } = setup();
  store.setNote(home.id, '  first\n\n  - [ ] second  \n');
  assert.equal(store.noteOf(home.id), '  first\n\n  - [ ] second  \n');
  store.setNote(home.id, '');
  assert.equal('note' in home, false);
  assert.equal(hasNote('\n  \n'), false);
  assert.equal(hasNote(' a '), true);
});

test('a Space that isn’t there takes no note', () => {
  const { store } = setup();
  assert.equal(store.setNote('nope', 'lost'), undefined);
  assert.equal(store.noteOf('nope'), '');
});

test('the length is limited, never in the middle of an emoji, and line breaks are plain', () => {
  const { store, home } = setup();
  const long = 'a'.repeat(NOTE_LIMIT - 1) + '😀' + 'tail';
  const kept = store.setNote(home.id, long)!;
  assert.equal(kept.length, NOTE_LIMIT - 1);
  assert.equal(clampNote('x'.repeat(NOTE_LIMIT + 5)).length, NOTE_LIMIT);
  assert.equal(clampNote('one\r\ntwo\rthree'), 'one\ntwo\nthree');
  assert.equal(clampNote(42), '');
  assert.equal(clampNote(undefined), '');
});

test('the sidebar is told when a note appears or goes, not while it is typed', () => {
  const { store, home, changes } = setup();
  const before = changes();
  store.setNote(home.id, 'a');
  assert.equal(changes(), before + 1);
  store.setNote(home.id, 'ab');
  store.setNote(home.id, 'abc');
  assert.equal(changes(), before + 1);
  store.setNote(home.id, '');
  assert.equal(changes(), before + 2);
  // Nothing new, nothing said.
  store.setNote(home.id, '');
  assert.equal(changes(), before + 2);
});

test('it is saved with the state, and comes back', () => {
  const { store, home, saved } = setup();
  store.setNote(home.id, 'remember\n- [x] done');
  store.saveNow();
  const again = new Store({ load: () => JSON.parse(saved()!) as BrowserState, save: () => undefined });
  assert.equal(again.noteOf(home.id), 'remember\n- [x] done');
});

test('typing a note schedules a save', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, home, saved } = setup();
  store.setNote(home.id, 'first');
  t.mock.timers.tick(600);
  assert.match(saved()!, /"note": "first"/);
  store.setNote(home.id, 'first, and more');
  t.mock.timers.tick(600);
  assert.match(saved()!, /"note": "first, and more"/);
});

test('it goes with its Space when it is deleted, and the other notes stay', () => {
  const { store, home, work } = setup();
  store.setNote(home.id, 'home note');
  store.setNote(work.id, 'work note');
  store.deleteSpace(work.id);
  assert.equal(store.noteOf(work.id), '');
  assert.equal(store.noteOf(home.id), 'home note');
  assert.ok(!JSON.stringify(store.state).includes('work note'));
  // An edit still on its way finds no Space.
  assert.equal(store.setNote(work.id, 'late'), undefined);
});

test('it is part of what is exported, and an import brings it back', () => {
  const { store, home, work } = setup();
  store.setNote(work.id, 'for the trip');
  // What exportSpaces writes is the state as JSON.
  const file = JSON.stringify(store.state);
  const other = setup();
  assert.ok(other.store.replaceState(JSON.parse(file) as BrowserState));
  assert.equal(other.store.noteOf(work.id), 'for the trip');
  assert.equal(other.store.noteOf(home.id), '');
});

test('a file with odd notes is cleaned: only text, within the limit', () => {
  const { store, home, work } = setup();
  const file = JSON.parse(JSON.stringify(store.state)) as BrowserState;
  file.spaces[0].note = { not: 'text' } as unknown as string;
  file.spaces[1].note = 'y'.repeat(NOTE_LIMIT + 10);
  assert.ok(store.replaceState(file));
  assert.equal('note' in store.state.spaces[0], false);
  assert.equal(store.state.spaces[1].note?.length, NOTE_LIMIT);
  assert.equal(store.noteOf(home.id), '');
  assert.equal(store.noteOf(work.id).length, NOTE_LIMIT);
});

test('a saved state without notes loads as before', () => {
  const first = setup();
  const state = JSON.parse(JSON.stringify(first.store.state)) as BrowserState;
  const { store, home } = setup(state);
  assert.equal(store.noteOf(home.id), '');
});
