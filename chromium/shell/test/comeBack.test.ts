/** A closed tab whose page was let stay ("Leave site?"). Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../../shared/store.ts';

function today(...titles: string[]) {
  const store = new Store({ load: () => undefined, save: () => undefined });
  const [space] = store.state.spaces;
  for (const id of [...space.today]) store.closeTab(id);
  store.state.archive = [];
  const ids = titles.map((title) => store.createTab(`https://${title}.example/`, title, { zone: 'today', spaceId: space.id })!.id);
  // As they were made: a new one goes on top.
  const names = () => space.today.map((id) => store.state.tabs[id].title);
  return { store, space, ids, names, archived: () => store.state.archive.map((a) => a.title) };
}

test('it is where it was, and not in the archive', () => {
  const { store, ids, names, archived } = today('a', 'b', 'c');
  const before = names();
  store.closeTab(ids[1]);
  assert.deepEqual(archived(), ['b']);
  assert.equal(store.comeBack(ids[1]), true);
  assert.deepEqual(names(), before);
  assert.deepEqual(archived(), []);
});

test('after Clear, the one that stays is alone', () => {
  const { store, ids, names, archived } = today('a', 'b', 'c');
  store.clearToday(store.attachView(store.createView({ resume: true })));
  assert.deepEqual(names(), []);
  assert.equal(store.comeBack(ids[2]), true);
  assert.deepEqual(names(), ['c']);
  assert.deepEqual(archived().sort(), ['a', 'b']);
});

test('so does one that went by itself after a day', () => {
  const { store, ids, names } = today('a', 'b');
  store.state.tabs[ids[0]].lastActive = Date.now() - 24 * 3_600_000;
  store.state.spaces[0].activeTabId = ids[1];
  if (store.archiveStale().includes(ids[0])) {
    assert.equal(store.comeBack(ids[0]), true);
    assert.equal(names().length, 2);
  } else assert.fail('it wasn’t archived');
});

test('one that is still there stays as it is, and one nobody knows isn’t made up', () => {
  const { store, ids, names } = today('a');
  assert.equal(store.comeBack(ids[0]), true);
  assert.deepEqual(names(), ['a']);
  assert.equal(store.comeBack('nobody'), false);
});
