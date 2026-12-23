/** Tidy Tabs: what is kept of a model's answer, and moving the tabs and back. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../../shared/store.ts';
import { batches, joinGroups, readGroups, realGroups, tabsRead, tidyMessages, type TidyTab } from '../lib/tidyTabs.ts';

const tabs: TidyTab[] = ['Tarte aux pommes', 'Fondue', 'TGV Lyria', 'Hôtels à Paris', 'Météo'].map((title, i) => ({ id: `t${i + 1}`, title, host: `site${i + 1}.ch` }));
/** An answer as the model writes it: [tab, folder] for each entry. */
const answer = (...entries: Array<[unknown, unknown]>) => JSON.stringify({ tabs: entries.map(([tab, folder]) => ({ tab, about: 'x', folder })) });

test('a good answer becomes folders, in the order they first came', () => {
  assert.deepEqual(readGroups(answer([1, 'Recettes'], [2, 'Recettes'], [3, 'Voyage'], [4, 'Voyage'], [5, '']), tabs), [
    { name: 'Recettes', tabs: ['t1', 't2'] },
    { name: 'Voyage', tabs: ['t3', 't4'] },
  ]);
});

test('numbers that are no tab’s are dropped', () => {
  const got = readGroups(answer([0, 'A'], [-1, 'A'], [6, 'A'], [1.5, 'A'], ['2', 'A'], [null, 'A'], [1e9, 'A'], [1, 'A'], [3, 'A']), tabs);
  assert.deepEqual(got, [{ name: 'A', tabs: ['t1', 't3'] }]);
});

test('a tab named twice stays in the first folder it was given', () => {
  assert.deepEqual(readGroups(answer([1, 'A'], [1, 'B'], [2, 'A'], [2, 'A'], [3, ''], [3, 'B']), tabs), [{ name: 'A', tabs: ['t1', 't2'] }]);
});

test('tabs it forgot, or gave no usable folder, are in none', () => {
  assert.deepEqual(readGroups(answer([1, ' '], [2, '-'], [3, null], [4, 7]), tabs), []);
  assert.deepEqual(readGroups('{"tabs":[]}', tabs), []);
});

test('what isn’t an answer is told apart from an answer without folders', () => {
  for (const bad of ['', 'Voici les groupes :', '{"tabs":[{"tab":1,"fol', 'null', '[]', '3', '{}', '{"tabs":{"1":"A"}}']) assert.equal(readGroups(bad, tabs), undefined, bad);
  assert.deepEqual(readGroups('{"tabs":[null,3,"x",[],{},{"tab":1}]}', tabs), []);
});

test('names are one short line, and the same but for case and accents is the same folder', () => {
  const [group, ...others] = readGroups(answer([1, ' Météo\n\u0007 et  ski '], [2, 'meteo et SKI']), tabs)!;
  assert.deepEqual(group, { name: 'Météo et ski', tabs: ['t1', 't2'] });
  assert.equal(others.length, 0);
  assert.equal(readGroups(answer([1, 'long '.repeat(50)]), tabs)![0].name.length <= 40, true);
});

test('a folder takes two tabs, counted once every part is in', () => {
  const [first, second] = [readGroups(answer([1, 'Voyage'], [2, 'Cuisine']), tabs)!, [{ name: 'voyage', tabs: ['u1'] }]];
  assert.deepEqual(realGroups(joinGroups([...first, ...second])), [{ name: 'Voyage', tabs: ['t1', 'u1'] }]);
});

test('many tabs are asked about in even parts, none lost', () => {
  const many = Array.from({ length: 61 }, (_, i) => i);
  const parts = batches(many, 30);
  assert.deepEqual(parts.map((p) => p.length), [21, 21, 19]);
  assert.deepEqual(parts.flat(), many);
  assert.deepEqual(batches(many.slice(0, 5), 30), [[0, 1, 2, 3, 4]]);
});

test('the model is told numbers, titles and sites, one tab per line', () => {
  const [, user] = tidyMessages([{ id: 'secret-id', title: 'Un\ntitre  long', host: 'a.ch' }, { id: 'x', title: 'Fichier', host: '' }], 'French', ['Voyage']);
  assert.match(user.content, /^1\. Un titre long \(a\.ch\)\n2\. Fichier\n\n/);
  assert.match(user.content, /in French/);
  assert.match(user.content, /into these folders: Voyage\./);
  assert.doesNotMatch(user.content, /secret-id/);
  assert.equal(tabsRead('{"tabs":[{"tab":1,"about":"x","folder":""},{"tab" : 2,'), 2);
});

function setup(n = 6) {
  const store = new Store({ load: () => undefined, save: () => undefined });
  const view = store.attachView(store.createView({ resume: true }));
  const space = store.activeSpaceOf(view);
  const ids = Array.from({ length: n }, (_, i) => store.createTab(`https://${i}.test/`, `Tab ${i}`, { zone: 'today', spaceId: space.id })!.id);
  const folders = () => space.pinned.flatMap((node) => (node.kind === 'folder' ? [{ name: node.name, tabs: node.children.map((c) => (c.kind === 'tab' ? c.tabId : c.id)) }] : []));
  return { store, view, space, ids, folders };
}

test('applying makes pinned folders, and undoing puts everything back', () => {
  const { store, view, space, ids, folders } = setup();
  store.activate(view, ids[2]);
  store.setPinnedCollapsed(space.id, true);
  const before = structuredClone(store.state);
  const undo = store.tidyToday(space.id, [{ name: 'A', tabs: [ids[4], ids[0]] }, { name: ' ', tabs: [ids[2], ids[3]] }])!;
  assert.deepEqual(folders(), [{ name: 'A', tabs: [ids[0], ids[4]] }, { name: 'New Folder', tabs: [ids[2], ids[3]] }]);
  assert.deepEqual(space.today, [ids[1], ids[5]]);
  assert.equal(store.state.tabs[ids[0]].homeUrl, 'https://0.test/');
  assert.equal(space.pinnedCollapsed, undefined);
  // The page on screen stays there.
  assert.equal(store.activeTabOf(view)?.id, ids[2]);
  assert.equal(store.canUntidy(undo), true);
  assert.equal(store.untidyToday(undo), true);
  assert.deepEqual(store.state, before);
  assert.equal(store.canUntidy(undo), false);
  assert.equal(store.untidyToday(undo), false);
});

test('applying passes over tabs that left Today, and a folder left with one', () => {
  const { store, space, ids, folders } = setup();
  store.closeTab(ids[0]);
  assert.equal(store.tidyToday(space.id, [{ name: 'A', tabs: [ids[0], ids[1]] }]), undefined);
  assert.equal(store.tidyToday('gone', [{ name: 'A', tabs: [ids[1], ids[2]] }]), undefined);
  store.tidyToday(space.id, [{ name: 'A', tabs: [ids[1], ids[2], 'nobody'] }, { name: 'B', tabs: [ids[2], ids[3], ids[4]] }]);
  assert.deepEqual(folders(), [{ name: 'A', tabs: [ids[1], ids[2]] }, { name: 'B', tabs: [ids[3], ids[4]] }]);
});

test('there is nothing to undo once the tabs have left the folders', () => {
  const { store, view, space, ids, folders } = setup();
  const undo = store.tidyToday(space.id, [{ name: 'A', tabs: [ids[0], ids[1]] }])!;
  store.moveTab(view, ids[0], { zone: 'today' });
  assert.equal(store.canUntidy(undo), true);
  store.removeTabs([ids[1]]);
  const pinned = store.createTab('https://pinned.test/', 'Pinned', { zone: 'pinned', spaceId: space.id, folderId: undo.folders[0] })!.id;
  assert.equal(store.canUntidy(undo), false);
  const now = structuredClone(store.state);
  assert.equal(store.untidyToday(undo), false);
  assert.deepEqual(store.state, now);
  assert.deepEqual(folders(), [{ name: 'A', tabs: [pinned] }]);
  assert.equal(store.canUntidy({ ...undo, spaceId: 'gone' }), false);
});

test('undoing leaves alone what you did since', () => {
  const { store, view, space, ids, folders } = setup();
  const undo = store.tidyToday(space.id, [{ name: 'A', tabs: [ids[0], ids[1], ids[3]] }, { name: 'B', tabs: [ids[4], ids[5]] }])!;
  const fresh = store.addTab(view, 'https://new.test/').id;
  const pinned = store.createTab('https://pinned.test/', 'Pinned', { zone: 'pinned', spaceId: space.id, folderId: undo.folders[0] })!.id;
  store.moveTab(view, ids[3], { zone: 'pinned' });
  store.removeTabs([ids[4]]);
  assert.equal(store.untidyToday(undo), true);
  assert.deepEqual(space.today, [fresh, ids[0], ids[1], ids[2], ids[5]]);
  assert.deepEqual(folders(), [{ name: 'A', tabs: [pinned] }]);
  assert.equal(store.locate(ids[3])?.zone, 'pinned');
});
