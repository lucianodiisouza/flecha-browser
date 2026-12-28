/**
 * The coding agents' research tools, web_search and read_pages: many pages in one call, in tabs
 * that never come on screen and close once read. The rules are in lib/agentResearch.ts. What is
 * opened goes through the browser as any tab does, with its connection, cookies and ad blocker.
 */
import { fail, text } from '../shared/agentResult';
import type { AgentResult } from '../shared/agentTools';
import type { AgentStep, SearchEngineId } from '../shared/types';
import { READ_PAGE, READ_RESULTS, SITE_PAUSE, WHY, inTurn, searchAnswer, searchRequest, searchResults, siteOf, verdict, webPages, within, type AgentSearch, type PageRead, type SearchResult } from './lib/agentResearch';
import { searchEngine } from './lib/url';

/** What a tool that takes many steps gets of its session. */
export interface AgentRun {
  /** The session was blocked meanwhile: nothing more is to be opened. */
  stopped(): boolean;
  /** A tab it opens for a while: in the session's folder from the start, not among yours. */
  opens(tabId: string, url: string): void;
  /** Writes a step of its own down. */
  note(step: Omit<AgentStep, 'at'>, opened?: boolean): void;
}

export interface ResearchContext {
  engine(): SearchEngineId | undefined;
  service(): AgentSearch | undefined;
  /** Opens a tab in the background; undefined when it has none after all. */
  open(url: string, run: AgentRun): Promise<{ tabId: string; chromeId: number } | undefined>;
  /** Closes a tab without a trace in the archive, unless the person has taken it up meanwhile. */
  close(tabId: string): void;
  evaluate(chromeId: number, expression: string): Promise<unknown>;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** All the text one call answers with: more would fill an agent's memory rather than help it. */
const MAX_ANSWER = 200_000;

export function researchTools(ctx: ResearchContext) {
  /**
   * The page in a tab, once it has something to say: many draw themselves after they load, and
   * many more go on loading ads long after their text is there.
   */
  async function read(chromeId: number, until: number): Promise<PageRead> {
    let last: PageRead | undefined;
    for (;;) {
      // It fails while the tab goes from one page to the next.
      const page = (await within(ctx.evaluate(chromeId, READ_PAGE), until).catch(() => undefined)) as PageRead | undefined;
      const over = Date.now() >= until;
      if (page && page.ready !== 'loading' && page.url !== 'about:blank') {
        if (page.status >= 400 || page.check) return page;
        if (page.text.length > 200 && (page.ready === 'complete' || page.text.length === last?.text.length)) return page;
      }
      // One that hangs now may have said something before.
      const said = page ?? last;
      if (over && said) return said;
      if (over) throw new Error('it took too long to load');
      last = said;
      await pause(300);
    }
  }

  /** Opens a tab before `until`; one that only comes later is closed again. */
  const open = (url: string, until: number, run: AgentRun) => within(ctx.open(url, run), until, (tab) => tab && ctx.close(tab.tabId));

  async function readPages({ urls, maxChars = 6000, timeoutMs = 90_000 }: { urls: string[]; maxChars?: number; timeoutMs?: number }, run: AgentRun): Promise<AgentResult> {
    const pages = webPages(urls);
    if (!pages.length) return fail('None of these is a web address');
    const deadline = Date.now() + timeoutMs;
    const each = Math.min(maxChars, Math.floor(MAX_ANSWER / pages.length));
    const found = new Map<string, PageRead>();
    const missed = new Map<string, string>(urls.filter((url) => !pages.some((page) => page === url || siteOf(page) === siteOf(url))).map((url) => [String(url), 'not a web address']));
    /** Sites to leave alone from here on, and why. */
    const closed = new Map<string, string>();

    await inTurn(
      pages,
      async (url) => {
        const no = closed.get(siteOf(url));
        if (no) return void missed.set(url, no);
        const tab = await open(url, deadline, run).catch(() => undefined);
        if (!tab) return void missed.set(url, 'it couldn’t be opened');
        let keep = false;
        try {
          const page = await read(tab.chromeId, Math.min(Date.now() + 12_000, deadline));
          const is = verdict(page);
          run.note({ tool: 'read_page', tabId: tab.tabId, url: page.url, title: page.title, failed: is === 'read' ? undefined : 'failed' }, true);
          if (is === 'read') return void found.set(url, page);
          missed.set(url, is === 'refused' ? `${WHY[is]} (${page.status})` : WHY[is]);
          if (is === 'busy' || is === 'check') {
            // One tab of the site is enough for the person to answer its check.
            keep = is === 'check' && !closed.has(siteOf(url));
            closed.set(siteOf(url), WHY[is]);
          }
        } catch (err) {
          missed.set(url, err instanceof Error ? err.message : String(err));
        } finally {
          if (!keep) ctx.close(tab.tabId);
        }
      },
      { over: () => run.stopped() || Date.now() > deadline },
    );

    for (const url of pages) if (!found.has(url) && !missed.has(url)) missed.set(url, 'no time left: ask for it again');
    const parts = pages.flatMap((url) => {
      const page = found.get(url);
      if (!page) return [];
      const cut = page.text.length > each ? `${page.text.slice(0, each)}\n[… ${page.text.length - each} more characters: read_pages with a larger maxChars]` : page.text;
      return [`# ${page.title || page.url}\n${page.url}${page.url === url ? '' : `\n(asked for ${url})`}\n\n${cut}`];
    });
    if (missed.size) parts.push(`# Not read\n${[...missed].map(([url, why]) => `- ${url}: ${why}`).join('\n')}`);
    const answer = text(parts.join('\n\n---\n\n'));
    return found.size ? answer : { ...answer, isError: true };
  }

  async function askService(service: AgentSearch, query: string, limit: number, deadline: number): Promise<SearchResult[]> {
    const { url, headers } = searchRequest(service, query, limit);
    const answer = await fetch(url, { headers, credentials: 'omit', signal: AbortSignal.timeout(Math.max(1, Math.min(15_000, deadline - Date.now()))) });
    if (answer.status === 429) throw new Error('the search service says there were too many requests: wait before searching again');
    if (answer.status === 401 || answer.status === 422) throw new Error('the search service refused the key in Settings › Coding Agents');
    if (answer.status === 403 && service.service === 'searxng') throw new Error('this SearXNG server doesn’t answer programs: its settings need "json" among the search formats');
    if (!answer.ok) throw new Error(`the search service answered ${answer.status}`);
    return searchAnswer(await answer.json(), limit);
  }

  async function askEngine(query: string, limit: number, deadline: number, run: AgentRun): Promise<SearchResult[]> {
    const engine = searchEngine(ctx.engine());
    const tab = await open(engine.url.replace('%s', encodeURIComponent(query)), deadline, run);
    if (!tab) throw new Error('its page couldn’t be opened');
    let keep = false;
    try {
      let results: SearchResult[] = [];
      let page: PageRead | undefined;
      // Its results are there long before the page is done.
      for (const until = Math.min(Date.now() + 10_000, deadline); Date.now() < until && !results.length; await pause(300)) {
        page = ((await within(ctx.evaluate(tab.chromeId, READ_PAGE), until).catch(() => undefined)) as PageRead | undefined) ?? page;
        if (!page || page.ready === 'loading' || page.url === 'about:blank') continue;
        if (/\/sorry\//.test(page.url) || verdict(page) === 'busy' || verdict(page) === 'check') break;
        results = searchResults(((await within(ctx.evaluate(tab.chromeId, READ_RESULTS), until).catch(() => [])) as SearchResult[]) ?? [], page.url, limit);
      }
      run.note({ tool: 'read_page', tabId: tab.tabId, url: page?.url, title: page?.title, failed: results.length ? undefined : 'failed' }, true);
      if (results.length) return results;
      if (page && (/\/sorry\//.test(page.url) || verdict(page) === 'check')) {
        keep = true;
        throw new Stop(`${engine.name} asks for a check that a person is there. Its tab is open in Flecha: ask the person to answer it before searching again. For many searches they can set a search service in Settings › Coding Agents.`);
      }
      if (page && verdict(page) === 'busy') throw new Stop(`${engine.name} says there were too many requests: wait before searching again`);
      return [];
    } finally {
      if (!keep) ctx.close(tab.tabId);
    }
  }

  async function webSearch({ queries, limit = 8, timeoutMs = 90_000 }: { queries: string[]; limit?: number; timeoutMs?: number }, run: AgentRun): Promise<AgentResult> {
    const service = ctx.service();
    const deadline = Date.now() + timeoutMs;
    const parts: string[] = [];
    let any = false;
    let over: string | undefined;
    // One after the other: an engine takes a burst for a robot, and a free service allows one a second.
    for (const [i, query] of queries.map((q) => String(q).trim()).filter(Boolean).entries()) {
      if (!over && run.stopped()) break;
      if (!over && Date.now() > deadline) over = 'no time left: ask for it again';
      if (over) {
        parts.push(`# ${query}\nNot searched: ${over}`);
        continue;
      }
      if (i) await pause(service ? 1100 : SITE_PAUSE);
      try {
        const results = service ? await askService(service, query, limit, deadline) : await askEngine(query, limit, deadline, run);
        any ||= results.length > 0;
        parts.push(`# ${query}\n${results.map((r, n) => `${n + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`).join('\n') || 'No results.'}`);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        parts.push(`# ${query}\nNot searched: ${why}`);
        if (err instanceof Stop || service) over = why;
      }
    }
    if (!parts.length) return fail('Nothing to search for');
    const answer = text(parts.join('\n\n'));
    return any ? answer : { ...answer, isError: true };
  }

  return { read_pages: readPages, web_search: webSearch };
}

/** The engine has had enough: the other searches would fare no better. */
class Stop extends Error {}
