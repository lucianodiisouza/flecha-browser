/** Snoozed tabs: when they come back (lib/snooze.ts) and what the Store does with them. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../../shared/store.ts';
import type { BrowserState } from '../../shared/types';
import { fieldMoment, fieldValue, momentLabel, nextWake, snoozeChoices, tomorrowMorning } from '../lib/snooze.ts';

// Local time all along, whatever time zone the tests run in.
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const offered = (now: Date) => Object.fromEntries(snoozeChoices(now).map((c) => [c.label, c.at]));

test('on a weekday: this evening, tomorrow at nine, Saturday, Monday', () => {
  // Wednesday 23 December 2026, 14:30.
  assert.deepEqual(offered(local(2026, 12, 23, 14, 30)), {
    'This Evening': local(2026, 12, 23, 18).getTime(),
    'Tomorrow Morning': local(2026, 12, 24, 9).getTime(),
    'This Weekend': local(2026, 12, 26, 9).getTime(),
    'Next Week': local(2026, 12, 28, 9).getTime(),
  });
});

test('this evening is offered until it begins', () => {
  assert.ok('This Evening' in offered(local(2026, 12, 23, 17, 59)));
  assert.ok(!('This Evening' in offered(local(2026, 12, 23, 18))));
  assert.ok(!('This Evening' in offered(local(2026, 12, 23, 22))));
});

test('after midnight it is still the night before', () => {
  // Thursday, 1 am: tomorrow morning is this one, and the evening has been.
  const late = offered(local(2026, 12, 24, 1));
  assert.equal(late['Tomorrow Morning'], local(2026, 12, 24, 9).getTime());
  assert.ok(!('This Evening' in late));
  // Up early, it is Thursday.
  const early = offered(local(2026, 12, 24, 5));
  assert.equal(early['Tomorrow Morning'], local(2026, 12, 25, 9).getTime());
  assert.equal(early['This Evening'], local(2026, 12, 24, 18).getTime());
  // The night from Friday to Saturday, the weekend is still ahead.
  assert.equal(offered(local(2026, 12, 26, 0, 30))['This Weekend'], local(2026, 12, 26, 9).getTime());
});

test('during the weekend the next one is offered, and next week is the Monday that comes', () => {
  const saturday = offered(local(2026, 12, 26, 10));
  assert.ok(!('This Weekend' in saturday));
  assert.equal(saturday['Next Weekend'], local(2027, 1, 2, 9).getTime());
  assert.equal(saturday['Next Week'], local(2026, 12, 28, 9).getTime());
  const sunday = snoozeChoices(local(2026, 12, 27, 10));
  assert.deepEqual(sunday.map((c) => c.label), ['This Evening', 'Tomorrow Morning', 'Next Week', 'Next Weekend']);
  // On a Monday, next week is a week away.
  assert.equal(offered(local(2026, 12, 28, 10))['Next Week'], local(2027, 1, 4, 9).getTime());
});

test('tomorrow morning is nine o’clock when the clocks change overnight', (t) => {
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Zurich';
  t.after(() => (zone === undefined ? delete process.env.TZ : (process.env.TZ = zone)));
  if (new Date(2026, 6, 1).getTimezoneOffset() !== -120) return t.skip('the time zone can’t be set here');
  const hours = (from: Date) => (tomorrowMorning(from) - from.getTime()) / 3_600_000;
  // The nights of 28 March and 24 October 2026 have an hour less and an hour more.
  assert.equal(hours(local(2026, 3, 27, 21)), 12);
  assert.equal(hours(local(2026, 3, 28, 21)), 11);
  assert.equal(hours(local(2026, 10, 24, 21)), 13);
  assert.equal(new Date(tomorrowMorning(local(2026, 3, 28, 21))).getHours(), 9);
});

test('a date and time field gives and takes local time, and only what is to come', () => {
  const now = local(2026, 12, 23, 14, 30).getTime();
  const at = local(2027, 1, 5, 8, 5).getTime();
  assert.equal(fieldValue(at), '2027-01-05T08:05');
  assert.equal(fieldMoment('2027-01-05T08:05', now), at);
  assert.equal(fieldMoment('2026-12-23T14:30', now), undefined);
  assert.equal(fieldMoment('', now), undefined);
  assert.equal(fieldMoment('2027-01-05', now), undefined);
});

test('a moment is named as shortly as it can be', () => {
  const now = local(2026, 12, 23, 14, 30);
  const label = (d: Date) => momentLabel(d.getTime(), now, 'en-GB');
  assert.equal(label(local(2026, 12, 23, 18)), '18:00');
  assert.match(label(local(2026, 12, 24, 9)), /^Thu 0?9:00$/);
  assert.match(label(local(2026, 12, 29, 9)), /^Tue 0?9:00$/);
  // A week away, "Wed" would be today.
  assert.match(label(local(2026, 12, 30, 9)), /30 Dec.* 0?9:00$/);
  assert.match(label(local(2027, 1, 5, 9)), /2027.* 0?9:00$/);
});

// ---- the Store ----------------------------------------------------------------------------

function fresh(state?: BrowserState) {
  const saved: { state?: BrowserState } = { state };
  const store = new Store({ load: () => saved.state, save: (json) => void (saved.state = JSON.parse(json)) });
  return { store, saved, view: store.attachView(store.createView({ resume: true })) };
}
const HOUR = 3_600_000;

test('a snoozed tab leaves Today without being archived, and the window goes on to the next', () => {
  const { store, view } = fresh();
  const other = store.addTab(view, 'https://a.test/').id;
  const tab = store.addTab(view, 'https://b.test/').id;
  store.updateTab(tab, { title: 'B', customTitle: 'Read me' });
  const at = Date.now() + HOUR;
  store.snoozeTab(view, tab, at);
  const space = store.activeSpaceOf(view);
  assert.deepEqual(space.today, [other]);
  assert.equal(store.state.tabs[tab], undefined);
  assert.equal(store.activeTabOf(view)?.id, other);
  assert.deepEqual(store.state.archive, []);
  assert.equal(nextWake(store.state.snoozed), at);
  const [item] = store.state.snoozed!;
  assert.deepEqual([item.url, item.title, item.customTitle, item.spaceId], ['https://b.test/', 'B', 'Read me', space.id]);
});

test('it comes back at its time, on top of Today and marked, and nothing goes to it', () => {
  const { store, view } = fresh();
  const space = store.activeSpaceOf(view);
  const [stay, late, soon] = ['https://a.test/', 'https://late.test/', 'https://soon.test/'].map((url) => store.addTab(view, url).id);
  const now = Date.now();
  store.snoozeTab(view, late, now + 2 * HOUR);
  store.snoozeTab(view, soon, now + HOUR);
  assert.deepEqual(store.wakeSnoozed(now), []);
  assert.deepEqual(store.wakeSnoozed(now + HOUR).map((t) => t.url), ['https://soon.test/']);
  const back = store.state.tabs[space.today[0]];
  assert.equal(back.url, 'https://soon.test/');
  assert.equal(back.returned, true);
  assert.equal(store.activeTabOf(view)?.id, stay);
  assert.equal(store.state.snoozed!.length, 1);
  // Picking it takes the mark off.
  store.activate(view, back.id);
  assert.equal(back.returned, undefined);
});

test('one back unseen isn’t archived, however long ago', () => {
  const { store, view } = fresh();
  store.addTab(view, 'https://a.test/');
  const tab = store.addTab(view, 'https://b.test/', { activate: false }).id;
  store.snoozeTab(view, tab, 1);
  const [back] = store.wakeSnoozed();
  back.lastActive = 0;
  assert.deepEqual(store.archiveStale(), []);
  store.activate(view, back.id);
  store.addTab(view, 'https://c.test/');
  back.lastActive = 0;
  assert.deepEqual(store.archiveStale(), [back.id]);
});

test('snoozed tabs survive a restart, and those due meanwhile come back', () => {
  const first = fresh();
  first.store.addTab(first.view, 'https://a.test/');
  const tab = first.store.addTab(first.view, 'https://b.test/').id;
  const at = Date.now() + HOUR;
  first.store.snoozeTab(first.view, tab, at);
  first.store.saveNow();
  const { store } = fresh(first.saved.state);
  assert.equal(nextWake(store.state.snoozed), at);
  assert.deepEqual(store.wakeSnoozed(at + 48 * HOUR).map((t) => t.url), ['https://b.test/']);
});

test('without its Space, a tab comes back in the active one', () => {
  const { store, view } = fresh();
  const home = store.activeSpaceOf(view);
  const gone = store.newSpace(view);
  const tab = store.addTab(view, 'https://b.test/').id;
  store.snoozeTab(view, tab, Date.now() + HOUR);
  store.deleteSpace(gone.id);
  const [back] = store.wakeSnoozed(Date.now() + HOUR);
  assert.deepEqual(home.today, [back.id]);
});

test('a pinned tab and a favorite stay, unloaded at home, and their page comes back in Today', () => {
  const { store, view } = fresh();
  const space = store.activeSpaceOf(view);
  const pin = store.createTab('https://pin.test/', 'Pin', { zone: 'pinned', spaceId: space.id })!;
  const favorite = store.createTab('https://fav.test/', 'Favorite', { zone: 'favorites' })!;
  store.updateTab(pin.id, { url: 'https://pin.test/issue/4', title: 'Issue 4', customTitle: 'Tracker' });
  store.activate(view, pin.id);
  store.snoozeTab(view, pin.id, Date.now() + HOUR);
  store.snoozeTab(view, favorite.id, Date.now() + HOUR);
  assert.equal(store.locate(pin.id)?.zone, 'pinned');
  assert.equal(store.state.tabs[pin.id].url, 'https://pin.test/');
  assert.equal(store.activeTabOf(view), undefined);
  assert.deepEqual(store.state.favorites, [favorite.id]);
  store.wakeSnoozed(Date.now() + HOUR);
  const today = space.today.map((id) => store.state.tabs[id]);
  assert.deepEqual(today.map((t) => t.url).sort(), ['https://fav.test/', 'https://pin.test/issue/4']);
  assert.ok(today.every((t) => t.customTitle === undefined && t.homeUrl === undefined));
});

test('a snoozed tab can be opened early, or cancelled into the archive; a blank one can’t be snoozed', () => {
  const { store, view } = fresh();
  const [a, b] = ['https://a.test/', 'https://b.test/'].map((url) => store.addTab(view, url).id);
  store.snoozeTab(view, a, Date.now() + HOUR);
  store.snoozeTab(view, b, Date.now() + HOUR);
  const [first, second] = store.state.snoozed!;
  store.openSnoozed(view, first.id);
  assert.equal(store.activeTabOf(view)?.url, 'https://a.test/');
  assert.equal(store.activeTabOf(view)?.returned, undefined);
  store.cancelSnoozed(second.id);
  assert.deepEqual(store.state.snoozed, []);
  assert.deepEqual(store.state.archive.map((t) => t.url), ['https://b.test/']);
  assert.equal(nextWake(store.state.snoozed), undefined);
  const blank = store.addTab(view, 'about:blank').id;
  assert.equal(store.snoozeTab(view, blank, Date.now() + HOUR), undefined);
});

test('snoozing half of a split ends the split', () => {
  const { store, view } = fresh();
  const [a, b] = ['https://a.test/', 'https://b.test/'].map((url) => store.addTab(view, url).id);
  store.splitWith(view, a);
  store.snoozeTab(view, a, Date.now() + HOUR);
  const space = store.activeSpaceOf(view);
  assert.equal(space.split, undefined);
  assert.equal(store.activeTabOf(view)?.id, b);
});

test('a Today tab keeps its id, for its page to be found again, and goes back to where it was scrolled', () => {
  const { store, view } = fresh();
  const space = store.activeSpaceOf(view);
  const tab = store.addTab(view, 'https://a.test/').id;
  const pin = store.createTab('https://pin.test/', 'Pin', { zone: 'pinned', spaceId: space.id })!;
  assert.equal(store.snoozeTab(view, tab, Date.now() + HOUR)?.id, tab);
  // A pinned tab goes on under its own id, so its page needs another.
  assert.notEqual(store.snoozeTab(view, pin.id, Date.now() + HOUR)?.id, pin.id);
  const scroll = { url: 'https://a.test/', x: 0, y: 900 };
  store.setSnoozedScroll(tab, scroll);
  store.setSnoozedScroll('gone', scroll);
  store.wakeSnoozed(Date.now() + HOUR);
  assert.deepEqual(store.state.tabs[tab].scroll, scroll);
});

test('a state file whose snoozed tabs aren’t a list loads without them', () => {
  const { state } = new Store({ load: () => undefined, save: () => undefined });
  for (const snoozed of [{}, 'x', 3, null]) {
    const bad = () => ({ ...structuredClone(state), snoozed }) as never;
    const loaded = new Store({ load: bad, save: () => undefined });
    assert.equal(loaded.state.snoozed, undefined);
    assert.ok(loaded.replaceState(bad()));
    assert.deepEqual(loaded.wakeSnoozed(), []);
    assert.equal(nextWake(loaded.state.snoozed), undefined);
  }
});
