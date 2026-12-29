/**
 * When a cookie banner may be answered: once, not in a loop. A site that forgets the refusal
 * (it needs a cookie to remember it, or reloads itself after each answer) would otherwise be
 * answered for ever. Kept per tab, for as long as the session lasts.
 */

/** The same site asking again this soon, on a new page, didn't remember the answer. */
const AGAIN_MS = 10_000;
/** How often a tab answers one site, and one page (its frames included), at most. */
const MOST_PER_SITE = 5;
const MOST_PER_PAGE = 3;
/** The choices a banner opens in a frame of their own come this soon after its click. */
const PANEL_MS = 30_000;

interface Answered {
  host: string;
  /** The page, by Chromium's id for its top document. */
  page?: string;
  at: number;
  onPage: number;
  onSite: number;
  /** The site asked again and was left alone, since it forgets the refusal. */
  forgets?: boolean;
}

export class CookieAnswers {
  private readonly tabs = new Map<number, Answered>();

  /** What entries() gave, for a background that slept in between. */
  restore(entries: Array<[number, Answered]>) {
    for (const [tabId, answered] of entries) if (!this.tabs.has(tabId)) this.tabs.set(tabId, answered);
  }

  entries(): Array<[number, Answered]> {
    return [...this.tabs];
  }

  /** Whether the tab's page may answer a banner now; saying yes counts as the answer. */
  mayAnswer(tabId: number, host: string, page: string | undefined, now: number): boolean {
    const last = this.tabs.get(tabId);
    const samePage = !!last && last.page === page;
    const sameSite = last?.host === host;
    if (samePage && last.onPage >= MOST_PER_PAGE) return false;
    if (sameSite && !samePage && (now - last.at < AGAIN_MS || last.onSite >= MOST_PER_SITE)) {
      last.forgets = true;
      return false;
    }
    this.tabs.set(tabId, { host, page, at: now, onPage: samePage ? last.onPage + 1 : 1, onSite: sameSite ? last.onSite + (samePage ? 0 : 1) : 1 });
    return true;
  }

  /** Whether choices in a frame of their own are the second step of a banner just answered, rather than opened by you. */
  mayAnswerPanel(tabId: number, page: string | undefined, now: number): boolean {
    const last = this.tabs.get(tabId);
    return !!last && last.page === page && now - last.at < PANEL_MS;
  }

  /** The site a tab's banners were left alone on, because it forgets the refusal. */
  leftAloneOn(tabId: number): string | undefined {
    const last = this.tabs.get(tabId);
    return last?.forgets ? last.host : undefined;
  }

  forget(tabId: number) {
    this.tabs.delete(tabId);
  }
}
