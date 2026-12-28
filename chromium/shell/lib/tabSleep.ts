/**
 * Putting idle tabs to sleep: Chromium discards the page, which frees its memory, and loads it
 * again when the tab is picked, where it was scrolled and with its Back history. What the page
 * kept in memory is lost, so a tab in use for anything stays awake. Chromium doesn't check any
 * of this for an extension that discards a tab.
 */

/** Hours without being looked at before a tab sleeps, unless Settings say otherwise. 0, never: a page can hold work nobody can see from outside, so sleep is a choice. */
export const SLEEP_AFTER_HOURS = 0;

/** What the shell knows of an open tab by itself. */
export interface TabUse {
  url: string;
  /** On screen in a window, or half of a split, on screen or not. */
  shown: boolean;
  /** Playing sound, muted or not. */
  audible: boolean;
  /** DevTools, a coding agent or another of Flecha's features is attached to it. */
  held: boolean;
  /** In a Space with cookies of its own: Chromium may wake it with the profile's. */
  isolated: boolean;
  /** Chromium or an extension was told never to discard it. */
  kept: boolean;
  /** A page you're developing, on a local address. */
  local: boolean;
  /** When it was last on screen, making sound or used by a coding agent. */
  lastUsed: number;
}

/** What only its page tells. */
export interface PageUse {
  /** A video or sound is playing, even a silent one. */
  playing: boolean;
  pictureInPicture: boolean;
  /** Text you typed is still in a field, or you changed something on the page. */
  unsent: boolean;
  /** It has the camera, the microphone or the screen, or is in a call, right now. */
  capturing: boolean;
  /** It asks before it is left (beforeunload), or may: it can't be told. */
  asksToLeave: boolean;
  /** It may send you notifications, and sends them itself: they would stop with it. */
  notifies: boolean;
}

export interface SleepRules {
  now: number;
  /** Hours; 0: never. */
  after: number;
  /** Sites that never sleep (siteOf). */
  neverSites: string[];
  /** You asked for this tab: only what would be lost or cut off counts. */
  asked?: boolean;
}

export type AwakeReason = 'shown' | 'playing' | 'held' | 'unsent' | 'local' | 'site' | 'recent' | 'off' | 'page' | 'capturing' | 'isolated' | 'kept' | 'asksToLeave' | 'notifies';

/** A site as "Never Put This Site to Sleep" keeps it; undefined for what isn't a website. */
export function siteOf(url: string): string | undefined {
  try {
    const { protocol, hostname } = new URL(url);
    return /^https?:$/.test(protocol) ? hostname.replace(/^www\./, '') : undefined;
  } catch {
    return undefined;
  }
}

/** Why a tab stays awake, from what the shell knows; undefined: its page is left to ask. */
export function tabAwake(tab: TabUse, rules: SleepRules): AwakeReason | undefined {
  if (tab.shown) return 'shown';
  if (tab.audible) return 'playing';
  if (tab.held) return 'held';
  if (tab.isolated) return 'isolated';
  // The browser's own pages take little memory, and can't be asked what they hold.
  const site = siteOf(tab.url);
  if (!site) return 'page';
  if (rules.asked) return undefined;
  if (!rules.after) return 'off';
  if (rules.now - tab.lastUsed < rules.after * 3_600_000) return 'recent';
  if (tab.kept) return 'kept';
  if (tab.local) return 'local';
  if (rules.neverSites.includes(site)) return 'site';
  return undefined;
}

/** Why it stays awake, from its page; one that doesn't answer does. */
export function pageAwake(page: PageUse | undefined, rules: Pick<SleepRules, 'asked'>): AwakeReason | undefined {
  if (!page) return 'page';
  if (page.playing || page.pictureInPicture) return 'playing';
  if (page.unsent) return 'unsent';
  if (page.capturing) return 'capturing';
  if (rules.asked) return undefined;
  if (page.asksToLeave) return 'asksToLeave';
  if (page.notifies) return 'notifies';
  return undefined;
}
