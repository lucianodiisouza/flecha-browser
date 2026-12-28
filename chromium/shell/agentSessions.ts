/**
 * The coding agents that use Flecha, a session at a time (lib/agentSessions.ts has the rules):
 * remembers what each did, refuses the ones you blocked, and answers the sidebar and Settings.
 * Kept in this profile only, each session under a key of its own, so a step doesn't write them all.
 */
import type { Store } from '../shared/store';
import { fail } from '../shared/agentResult';
import type { AgentPeer, AgentResult, AgentToolName } from '../shared/agentTools';
import type { AgentFolder, AgentSession, AgentSessionView, Space } from '../shared/types';
import type { AgentRun } from './agentResearch';
import { broadcast, handle } from './hub';
import { addStep, addTab, agentFolders, dropSince, keptUrl, meet, sessionPlace, sessionTitle, stepDetail, tooMany } from './lib/agentSessions';

const INDEX_KEY = 'agentSessions';
const BLOCKED_KEY = 'agentBlocked';
const keyOf = (id: string) => `agentSession:${id}`;
/** An agent counts as working for this long after a step, so the marks don't flicker between two. */
export const BUSY_LASTS = 3500;

const BLOCKED: AgentResult = fail(
  'The person using Flecha has blocked this session, so none of its tools work here. Don’t try to reach Flecha another way; tell them if you need it, and they can unblock you in Flecha’s Settings › Coding Agents.',
);

const UNSURE: AgentResult = fail(
  'Flecha couldn’t tell which program this request is from, and the person has blocked some, so it was refused. Try again in a moment; if it goes on, tell them.',
);

/** Tools about no tab in particular. */
const NO_TAB = new Set<AgentToolName>(['list_tabs', 'open_tab', 'save_boost', 'delete_boost', 'list_extensions', 'install_extension', 'read_pages', 'web_search']);

export interface AgentSessionsContext {
  store: Store;
  broadcastState(): void;
  /** Closes Flecha tabs, the pinned ones and favorites only unloaded. */
  closeTabs(ids: string[]): void;
  openTab(url: string): void;
}

export function agentSessions(ctx: AgentSessionsContext) {
  const { store } = ctx;
  const sessions = new Map<string, AgentSession>();
  const blocked = new Set<string>();
  /** How many tools each session has running. */
  const running = new Map<string, number>();

  const ready = (async () => {
    const saved = await chrome.storage.local.get([INDEX_KEY, BLOCKED_KEY]);
    const ids = (saved[INDEX_KEY] as string[] | undefined) ?? [];
    for (const lock of (saved[BLOCKED_KEY] as string[] | undefined) ?? []) blocked.add(lock);
    const kept = await chrome.storage.local.get(ids.map(keyOf));
    for (const id of ids) if (kept[keyOf(id)]) sessions.set(id, kept[keyOf(id)] as AgentSession);
  })().catch((err) => console.error('Flecha shell: the agents’ history couldn’t be read', err));

  const unsaved = new Set<string>();
  let saving: ReturnType<typeof setTimeout> | undefined;
  function changed(session?: AgentSession) {
    if (session) unsaved.add(session.id);
    saving ??= setTimeout(() => {
      saving = undefined;
      const entries = [...unsaved].filter((id) => sessions.has(id)).map((id) => [keyOf(id), sessions.get(id)]);
      unsaved.clear();
      void chrome.storage.local.set({ ...Object.fromEntries(entries), [INDEX_KEY]: [...sessions.keys()] });
      broadcast('agents:changed');
    }, 800);
  }

  function forget(ids: string[]) {
    const gone: string[] = [];
    for (const id of ids) {
      const session = sessions.get(id);
      if (!session) continue;
      // A blocked one stays in the list, to be unblocked, without what it did.
      if (blocked.has(session.lock)) Object.assign(session, { tabs: [], steps: [] }), changed(session);
      else sessions.delete(id), gone.push(keyOf(id));
    }
    if (gone.length) void chrome.storage.local.remove(gone);
    changed();
    ctx.broadcastState();
  }

  const busy = (id: string) => {
    const session = sessions.get(id);
    return !!running.get(id) || (!!session && !blocked.has(session.lock) && Date.now() - session.last < BUSY_LASTS);
  };
  const pageOf = (tabId: string | undefined) => {
    const tab = tabId ? store.state.tabs[tabId] : undefined;
    return { url: tab && keptUrl(tab.url), title: (tab?.customTitle || tab?.title)?.slice(0, 150) };
  };

  async function block(id: string, on: boolean) {
    await ready;
    const session = sessions.get(id);
    if (!session) return;
    if (on) blocked.add(session.lock);
    else blocked.delete(session.lock);
    // Before anything else: a block that a crash undoes isn't one.
    await chrome.storage.local.set({ [BLOCKED_KEY]: [...blocked] });
    changed();
    ctx.broadcastState();
  }

  const closeTabs = (id: string) => {
    const own = sessions.get(id)?.tabs.filter((t) => t.opened && store.state.tabs[t.id]);
    if (own?.length) ctx.closeTabs(own.map((t) => t.id));
    ctx.broadcastState();
  };

  function list(): AgentSessionView[] {
    return [...sessions.values()]
      .sort((a, b) => b.last - a.last)
      .map((s) => ({ ...s, blocked: blocked.has(s.lock), busy: busy(s.id), openTabs: s.tabs.filter((t) => store.state.tabs[t.id]).map((t) => t.id) }));
  }

  handle({
    'agents:sessions': async () => (await ready, list()),
    'agents:block': (id: string, on: boolean) => block(String(id), !!on),
    'agents:forget': async (id?: string) => (await ready, forget(id === undefined ? [...sessions.keys()] : [String(id)])),
    'agents:close-tabs': (id: string) => closeTabs(String(id)),
    'agents:reopen': (url: string) => {
      if (/^https?:/.test(String(url))) ctx.openTab(String(url));
    },
    toggleAgentFolder: (id: string) => {
      const session = sessions.get(String(id));
      if (!session) return;
      session.collapsed = !session.collapsed;
      changed(session);
      ctx.broadcastState();
    },
  });

  return {
    ready,
    /** Whether a session's folder menu can be shown, and with what. */
    about(id: string) {
      const session = sessions.get(id);
      return session && { title: sessionTitle(session), place: sessionPlace(session), blocked: blocked.has(session.lock), tabs: session.tabs.flatMap((t) => store.state.tabs[t.id] ? [{ opened: t.opened, url: store.state.tabs[t.id].url }] : []) };
    },
    name: (id: string | undefined) => (id && sessions.has(id) ? sessionTitle(sessions.get(id)!) : undefined),
    /**
     * Runs a tool for a session and writes it down, unless you blocked it. A block also counts for
     * what was already under way: its answer doesn't leave Flecha, though what it did isn't undone.
     */
    async run(peer: AgentPeer, tool: AgentToolName, args: Record<string, unknown>, active: string | undefined, work: (run: AgentRun) => Promise<AgentResult>): Promise<AgentResult> {
      await ready;
      // One you blocked that starts again goes on as the same line in the list, not as a new one.
      const known = sessions.has(peer.id) || !blocked.has(peer.lock) ? undefined : [...sessions.values()].find((s) => s.lock === peer.lock);
      const session = known ?? meet(sessions, peer, Date.now());
      const old = tooMany(sessions.values());
      if (old.length) forget(old);
      const about = NO_TAB.has(tool) ? undefined : typeof args.tabId === 'string' ? args.tabId : active;
      const detail = stepDetail(tool, args);
      const was = pageOf(about);
      const write = (failed?: 'failed' | 'blocked', tabId = about, opened = false) => {
        // A closed tab has no page any more: the one it had.
        const page = pageOf(tabId);
        addStep(session, { at: Date.now(), tool, detail, tabId, url: page.url ?? was.url, title: page.title ?? was.title, failed }, opened);
        changed(session);
      };
      if (blocked.has(session.lock)) {
        write('blocked', undefined);
        return BLOCKED;
      }
      if (peer.unsure && blocked.size) {
        write('blocked', undefined);
        return UNSURE;
      }
      running.set(session.id, (running.get(session.id) ?? 0) + 1);
      try {
        const before = new Set(Object.keys(store.state.tabs));
        const result = await work({
          stopped: () => blocked.has(session.lock),
          opens: (tabId, url) => {
            addTab(session, { tabId, url: keptUrl(url), at: Date.now() }, true);
            changed(session);
            ctx.broadcastState();
          },
          note: (step, own) => {
            addStep(session, { ...step, at: Date.now(), url: step.url && keptUrl(step.url), title: step.title?.slice(0, 150) }, own);
            changed(session);
          },
        });
        const opened = tool === 'open_tab' && !result.isError ? openedTab(result) : undefined;
        if (blocked.has(session.lock)) return write('blocked', opened ?? about, !!opened && !before.has(opened)), BLOCKED;
        // A tab id nobody has is no tab of its folder.
        const tabId = opened ?? (about && (before.has(about) || store.state.tabs[about]) ? about : undefined);
        write(result.isError ? 'failed' : undefined, tabId, !!opened);
        return result;
      } finally {
        const left = (running.get(session.id) ?? 1) - 1;
        if (left) running.set(session.id, left);
        else running.delete(session.id);
        ctx.broadcastState();
      }
    },
    /** Clearing the browsing history clears this one too. `since`: a time, 0 for all of it. */
    async clearSince(since: number) {
      await ready;
      const empty: string[] = [];
      for (const session of sessions.values()) {
        if (!dropSince(session, since, (id) => !!store.state.tabs[id])) continue;
        changed(session);
        if (!session.steps.length && !session.tabs.length) empty.push(session.id);
      }
      if (empty.length) forget(empty);
    },
    /** A tab you moved by hand is yours: it leaves its session's folder. */
    release(tabId: string) {
      for (const session of sessions.values()) {
        const tab = session.tabs.find((t) => t.id === tabId && t.opened);
        if (tab) (tab.opened = false), changed(session);
      }
    },
    folders(space: Space): AgentFolder[] {
      if (!sessions.size) return [];
      const today = new Set(space.today.filter((id) => !space.split?.includes(id)));
      return agentFolders(sessions.values(), { today, all: new Set([...store.allTabIds(space), ...store.state.favorites]) }, { now: Date.now(), busy, blocked: (lock) => blocked.has(lock) });
    },
  };
}

/** The tab open_tab answered with. */
function openedTab(result: AgentResult): string | undefined {
  const [first] = result.content;
  try {
    const { tabId } = JSON.parse(first?.type === 'text' ? first.text : '') as { tabId?: unknown };
    return typeof tabId === 'string' ? tabId : undefined;
  } catch {
    return undefined;
  }
}
