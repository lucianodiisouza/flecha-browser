/** Favorites per Space (Settings › Tabs): each Space's own row, and the way in and out of it. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store, favoritesOf } from '../../shared/store.ts';

function setup() {
  const store = new Store({ load: () => undefined, save: () => undefined });
  const view = store.attachView(store.createView({ resume: true }));
  const home = store.activeSpaceOf(view);
  const mail = store.addTab(view, 'https://mail.test/');
  const docs = store.addTab(view, 'https://docs.test/');
  store.toggleFavorite(view, mail.id);
  store.toggleFavorite(view, docs.id);
  const work = store.newSpace();
  const favs = (space = store.activeSpaceOf(view)) => favoritesOf(store.state, space);
  const urls = (space = store.activeSpaceOf(view)) => favs(space).map((id) => store.state.tabs[id].homeUrl);
  return { store, view, home, work, mail, docs, favs, urls };
}

test('off by default: every Space shows the same favorites', () => {
  const { store, home, work, favs, mail, docs } = setup();
  assert.deepEqual(favs(home), [mail.id, docs.id]);
  assert.deepEqual(favs(work), [mail.id, docs.id]);
  assert.equal(store.locate(mail.id)?.space, undefined);
});

test('turning it on copies the favorites into every Space; the active one keeps the tabs themselves', () => {
  const { store, home, work, favs, urls, mail, docs } = setup();
  assert.deepEqual(store.setFavoritesPerSpace(true), []);
  assert.deepEqual(favs(home), [mail.id, docs.id]);
  assert.deepEqual(urls(work), ['https://mail.test/', 'https://docs.test/']);
  assert.ok(favs(work).every((id) => ![mail.id, docs.id].includes(id)));
  assert.deepEqual(store.state.favorites, []);
  assert.equal(store.locate(favs(work)[0])?.space, work);
  assert.equal(store.locate(mail.id)?.space, home);
});

test('a Space showing a shared favorite goes on showing its own copy', () => {
  const { store, view, home, work, favs, mail } = setup();
  store.switchSpace(view, work.id);
  store.activate(view, mail.id);
  store.switchSpace(view, home.id);
  store.setFavoritesPerSpace(true);
  assert.equal(work.activeTabId, favs(work)[0]);
  assert.equal(view.activeTabs[work.id], favs(work)[0]);
  assert.notEqual(work.activeTabId, mail.id);
});

test('with it on, favorites added in one Space stay in it', () => {
  const { store, view, home, work, urls } = setup();
  store.setFavoritesPerSpace(true);
  store.switchSpace(view, work.id);
  const jira = store.addTab(view, 'https://jira.test/');
  store.toggleFavorite(view, jira.id);
  assert.deepEqual(urls(work), ['https://mail.test/', 'https://docs.test/', 'https://jira.test/']);
  assert.deepEqual(urls(home), ['https://mail.test/', 'https://docs.test/']);
  // Picking it from elsewhere (the command bar) goes to its Space.
  store.switchSpace(view, home.id);
  store.activate(view, jira.id);
  assert.equal(store.activeSpaceOf(view), work);
});

test('removing a favorite in one Space leaves the others alone', () => {
  const { store, view, home, work, urls, mail } = setup();
  store.setFavoritesPerSpace(true);
  store.toggleFavorite(view, mail.id);
  assert.deepEqual(urls(home), ['https://docs.test/']);
  assert.deepEqual(urls(work), ['https://mail.test/', 'https://docs.test/']);
});

test('a Space’s own favorite moves to another Space as a favorite', () => {
  const { store, home, work, favs, mail } = setup();
  store.setFavoritesPerSpace(true);
  store.moveToSpace(mail.id, work.id);
  assert.ok(!favs(home).includes(mail.id));
  assert.equal(favs(work).at(-1), mail.id);
  assert.equal(store.locate(mail.id)?.zone, 'favorites');
});

test('its favorites are among the tabs of a Space that is deleted or changes partition', () => {
  const { store, work, favs } = setup();
  store.setFavoritesPerSpace(true);
  const ids = [...favs(work)];
  assert.deepEqual(store.setIsolated(work.id, false), ids);
  assert.deepEqual(store.deleteSpace(work.id), ids);
  assert.ok(ids.every((id) => !store.state.tabs[id]));
});

test('Settings places a favorite in the Space it names', () => {
  const { store, work, urls } = setup();
  store.setFavoritesPerSpace(true);
  store.createTab('https://figma.test/', 'Figma', { zone: 'favorites', spaceId: work.id });
  assert.equal(urls(work).at(-1), 'https://figma.test/');
  assert.equal(store.createTab('https://x.test/', 'X', { zone: 'favorites', spaceId: 'nowhere' }), undefined);
});

test('turning it off brings them back into one row, the active Space’s first, one per address', () => {
  const { store, view, home, work, mail, docs } = setup();
  store.setFavoritesPerSpace(true);
  store.switchSpace(view, work.id);
  const jira = store.addTab(view, 'https://jira.test/');
  store.toggleFavorite(view, jira.id);
  const workCopies = favoritesOf(store.state, work).filter((id) => id !== jira.id);
  store.switchSpace(view, home.id);
  const removed = store.setFavoritesPerSpace(false);
  assert.deepEqual(store.state.favorites, [mail.id, docs.id, jira.id]);
  assert.deepEqual(removed.sort(), workCopies.sort());
  assert.ok(removed.every((id) => !store.state.tabs[id]));
  assert.equal(work.favorites, undefined);
  assert.equal(store.state.favoritesPerSpace, undefined);
});

test('Arc’s favorites go to each imported Space when each has its own', () => {
  const { store } = setup();
  store.setFavoritesPerSpace(true);
  const before = store.state.spaces.length;
  store.importArc({
    spaces: [
      { name: 'A', pinned: [], today: [] },
      { name: 'B', pinned: [], today: [] },
    ],
    favorites: [{ url: 'https://arc.test/', title: 'Arc' }],
  });
  const imported = store.state.spaces.slice(before);
  assert.equal(imported.length, 2);
  for (const space of imported) assert.deepEqual(favoritesOf(store.state, space).map((id) => store.state.tabs[id].url), ['https://arc.test/']);
  assert.deepEqual(store.state.favorites, []);
});

test('turning it off archives the copies it removes, and a window showing one shows the favorite kept', () => {
  const { store, view, home, work, favs, mail } = setup();
  store.setFavoritesPerSpace(true);
  const copy = favs(work)[0];
  store.switchSpace(view, work.id);
  store.activate(view, copy);
  store.switchSpace(view, home.id);
  const archived = store.state.archive.length;
  assert.ok(store.setFavoritesPerSpace(false).includes(copy));
  assert.equal(store.state.archive.length, archived + 2);
  // Back in that Space, the window shows the favorite that stayed.
  assert.equal(view.activeTabs[work.id], mail.id);
  assert.equal(work.activeTabId, mail.id);
});

test('with two windows, turning it on keeps the tabs in the Space of the window in front', () => {
  const { store, view, home, work, favs, mail } = setup();
  const second = store.attachView(store.createView({ from: view }));
  store.switchSpace(second, work.id);
  store.focusView(second);
  store.setFavoritesPerSpace(true);
  assert.equal(favs(work)[0], mail.id);
  assert.ok(!favoritesOf(store.state, home).includes(mail.id));
});
