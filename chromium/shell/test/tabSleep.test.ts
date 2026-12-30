/** Which tabs may be put to sleep (lib/tabSleep.ts). Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../../shared/store.ts';
import { SLEEP_AFTER_HOURS, pageAwake, siteOf, tabAwake, type PageUse, type SleepRules, type TabUse } from '../lib/tabSleep.ts';

const HOUR = 3_600_000;
const now = 1_800_000_000_000;
const rules: SleepRules = { now, after: 3, neverSites: ['figma.com'] };
const idle: TabUse = { url: 'https://news.test.example/', shown: false, audible: false, held: false, isolated: false, kept: false, local: false, lastUsed: now - 4 * HOUR };
const quiet: PageUse = { playing: false, pictureInPicture: false, unsent: false, capturing: false, asksToLeave: false, notifies: false };
const tab = (use: Partial<TabUse>, with_: Partial<SleepRules> = {}) => tabAwake({ ...idle, ...use }, { ...rules, ...with_ });
const page = (use: Partial<PageUse>, asked = false) => pageAwake({ ...quiet, ...use }, { asked });

test('a tab nobody has looked at for the time set may sleep', () => {
  assert.equal(tab({}), undefined);
  assert.equal(tab({ lastUsed: now - 3 * HOUR }), undefined);
  assert.equal(tab({ lastUsed: now - 3 * HOUR + 1 }), 'recent');
  assert.equal(tab({}, { after: 12 }), 'recent');
  assert.equal(tab({ lastUsed: 0 }, { after: 0 }), 'off');
  assert.equal(page({}), undefined);
  // Off until you choose a time.
  assert.equal(SLEEP_AFTER_HOURS, 0);
  assert.equal(tab({ lastUsed: 0 }, { after: SLEEP_AFTER_HOURS }), 'off');
});

test('one on screen, making sound, held by DevTools or an agent, or in a Space with its own cookies never does, even when asked', () => {
  for (const asked of [false, true]) {
    assert.equal(tab({ shown: true }, { asked }), 'shown');
    assert.equal(tab({ audible: true }, { asked }), 'playing');
    assert.equal(tab({ held: true }, { asked }), 'held');
    // It could wake with another Space's logins.
    assert.equal(tab({ isolated: true }, { asked }), 'isolated');
  }
});

test('local dev servers and the sites you named stay awake, unless you put the tab to sleep yourself', () => {
  assert.equal(tab({ local: true }), 'local');
  assert.equal(tab({ local: true }, { asked: true }), undefined);
  assert.equal(tab({ url: 'https://www.figma.com/file/1' }), 'site');
  assert.equal(tab({ url: 'https://www.figma.com/file/1' }, { asked: true }), undefined);
  // Its own host only: a subdomain is another site.
  assert.equal(tab({ url: 'https://help.figma.com/' }), undefined);
});

test('only websites sleep', () => {
  for (const url of ['about:blank', 'chrome://settings/', 'chrome-extension://abc/boosts.html', 'file:///tmp/a.html', 'nonsense']) {
    assert.equal(tab({ url }), 'page');
    assert.equal(tab({ url }, { asked: true }), 'page');
  }
});

test('a page that plays, floats, captures or holds text you typed stays awake, even when asked', () => {
  for (const asked of [false, true]) {
    assert.equal(page({ playing: true }, asked), 'playing');
    assert.equal(page({ pictureInPicture: true }, asked), 'playing');
    assert.equal(page({ unsent: true }, asked), 'unsent');
    assert.equal(page({ capturing: true }, asked), 'capturing');
    // It didn't answer: it may hold anything.
    assert.equal(pageAwake(undefined, { asked }), 'page');
  }
});

test('a page whose notifications would stop with it sleeps only when asked', () => {
  assert.equal(page({ notifies: true }), 'notifies');
  assert.equal(page({ notifies: true }, true), undefined);
});

test('a tab not to be discarded, and a page that asks before it is left, sleep only when asked', () => {
  assert.equal(tab({ kept: true }), 'kept');
  assert.equal(tab({ kept: true }, { asked: true }), undefined);
  assert.equal(page({ asksToLeave: true }), 'asksToLeave');
  assert.equal(page({ asksToLeave: true }, true), undefined);
});

test('a site is its host, without www', () => {
  assert.equal(siteOf('https://www.example.com/a?b'), 'example.com');
  assert.equal(siteOf('http://docs.example.com:8080/'), 'docs.example.com');
  assert.equal(siteOf('chrome://newtab/'), undefined);
  assert.equal(siteOf(''), undefined);
});

test('the Store keeps the time and the sites, each once', () => {
  const store = new Store({ load: () => undefined, save: () => undefined });
  store.setSleep({ neverSites: ['b.test', 'a.test', 'b.test'] });
  store.setSleep({ afterHours: 0 });
  assert.deepEqual(store.state.neverSleepSites, ['a.test', 'b.test']);
  assert.equal(store.state.sleepAfterHours, 0);
});
