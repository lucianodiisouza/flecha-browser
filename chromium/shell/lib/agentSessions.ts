/**
 * What coding agents did in Flecha, session by session: the tabs each one used, what it did in
 * them, and which ones you blocked. The background keeps it (agentSessions.ts); the sidebar shows
 * a session's tabs as a folder, and Settings › Coding Agents the rest.
 */
import type { AgentPeer, AgentToolName } from '../../shared/agentTools';
import type { AgentFolder, AgentSession, AgentStep } from '../../shared/types';

/** Kept: this many sessions, the latest ones, and this many of each one's steps and tabs. */
export const MAX_SESSIONS = 40;
export const MAX_STEPS = 300;
export const MAX_TABS = 100;
/** How long a session that only used tabs of yours keeps its folder once it's quiet. */
export const FOLDER_LASTS = 30 * 60_000;

export const NO_PEER: AgentPeer = { id: 'client:', lock: 'client:', app: 'Unknown program', unseen: true };

const cut = (text: unknown, max: number) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/**
 * The part of a tool's arguments worth keeping. What an agent types is left out, since it may be
 * a password: only where it went and how long it was.
 */
export function stepDetail(tool: AgentToolName, args: Record<string, unknown>): string | undefined {
  const at = args.selector ? cut(args.selector, 120) : '';
  switch (tool) {
    case 'open_tab':
      return cut(args.url, 300);
    case 'navigate':
      return args.url ? cut(args.url, 300) : cut(args.action, 20) || undefined;
    case 'read_pages':
      return String(Array.isArray(args.urls) ? args.urls.length : 0);
    case 'web_search':
      return cut(Array.isArray(args.queries) ? args.queries.join(' · ') : '', 300);
    case 'read_page':
      return args.format && args.format !== 'text' ? cut(args.format, 20) : undefined;
    case 'click':
    case 'wait_for':
      return at || undefined;
    case 'type':
      return `${String(args.text ?? '').length}${at && ` ${at}`}`;
    case 'press_key':
      return cut(args.key, 30);
    case 'evaluate':
      return cut(args.expression, 200);
    case 'install_extension':
      return cut(args.extension, 200);
    default:
      return undefined;
  }
}

/** A step in words, for its history. */
export function stepText({ tool, detail }: Pick<AgentStep, 'tool' | 'detail'>): string {
  switch (tool as AgentToolName) {
    case 'list_tabs':
      return 'Listed your tabs';
    case 'open_tab':
      return 'Opened a tab';
    case 'activate_tab':
      return 'Went to the tab';
    case 'close_tab':
      return 'Closed the tab';
    case 'navigate':
      return detail === 'back' ? 'Went back' : detail === 'forward' ? 'Went forward' : detail === 'reload' ? 'Reloaded the page' : `Went to ${detail}`;
    case 'read_page':
      return detail === 'html' ? 'Read the page’s HTML' : detail === 'links' ? 'Read the page’s links' : 'Read the page';
    case 'read_pages':
      return `Read ${detail} pages at once`;
    case 'web_search':
      return `Searched for ${detail}`;
    case 'screenshot':
      return 'Took a screenshot';
    case 'console_logs':
      return 'Read the console';
    case 'click':
      return `Clicked ${detail}`;
    case 'type': {
      const [, length, at] = /^(\d+) ?(.*)$/.exec(detail ?? '') ?? [];
      return `Typed ${length} character${length === '1' ? '' : 's'}${at ? ` in ${at}` : ''}`;
    }
    case 'press_key':
      return `Pressed ${detail}`;
    case 'evaluate':
      return `Ran JavaScript: ${detail}`;
    case 'wait_for':
      return detail ? `Waited for ${detail}` : 'Waited for the page';
    case 'list_extensions':
      return 'Listed your extensions';
    case 'install_extension':
      return `Asked to install the extension ${detail}`;
    default:
      return tool;
  }
}

/** The session's name, or the app and folder it works in when it has none. */
export function sessionTitle(s: Pick<AgentSession, 'name' | 'app' | 'folder'>): string {
  const folder = s.folder && s.folder.split('/').filter(Boolean).at(-1);
  return s.name || (folder && folder !== '~' ? `${s.app} · ${folder}` : s.app);
}

/** Where it runs: the app, the one that app is in, the folder and the computer. */
export function sessionPlace(s: AgentPeer): string {
  const app = s.inside ? `${s.app} in ${s.inside}` : s.app;
  const device = s.device ? `another device (${s.device})` : s.unseen ? 'program not identified' : 'this computer';
  return [app, s.folder, device].filter(Boolean).join(' · ');
}

/** The session of a peer, new or known, with what the peer says now (a name may have changed). */
export function meet(sessions: Map<string, AgentSession>, peer: AgentPeer, now: number): AgentSession {
  let session = sessions.get(peer.id);
  if (!session) {
    session = { ...peer, first: now, last: now, tabs: [], steps: [] };
    sessions.set(peer.id, session);
  }
  const { first, tabs, steps, collapsed } = session;
  // Only the known keys: the peer comes from another program.
  const { id, lock, app, inside, name, folder, device, tunnel, unseen } = peer;
  return Object.assign(session, { id, lock, app, inside, name: name ?? session.name, folder, device, tunnel, unseen, first, last: now, tabs, steps, collapsed });
}

/** Adds a step, and its tab to those the session used. */
export function addStep(session: AgentSession, step: AgentStep, opened = false) {
  session.last = step.at;
  session.steps.push(step);
  if (session.steps.length > MAX_STEPS) session.steps.splice(0, session.steps.length - MAX_STEPS);
  if (!step.tabId) return;
  const known = session.tabs.find((t) => t.id === step.tabId);
  if (known) Object.assign(known, { url: step.url || known.url, title: step.title || known.title, at: step.at });
  else session.tabs.push({ id: step.tabId, url: step.url ?? '', title: step.title ?? '', opened, at: step.at });
  if (session.tabs.length > MAX_TABS) session.tabs.splice(0, session.tabs.length - MAX_TABS);
}

/** The ids of the sessions to forget: all but the latest ones. */
export function tooMany(sessions: Iterable<AgentSession>): string[] {
  return [...sessions]
    .sort((a, b) => b.last - a.last)
    .slice(MAX_SESSIONS)
    .map((s) => s.id);
}

/**
 * The folders of one Space, oldest first: the tabs a session opened there, which show in it and
 * nowhere else, and yours that it used, which also stay where they are.
 */
export function agentFolders(
  sessions: Iterable<AgentSession>,
  /** The Space's Today tabs that may be in a folder, and all its tabs. */
  space: { today: ReadonlySet<string>; all: ReadonlySet<string> },
  about: { now: number; busy(id: string): boolean; blocked(lock: string): boolean },
): AgentFolder[] {
  const folders: AgentFolder[] = [];
  const taken = new Set<string>();
  for (const s of [...sessions].sort((a, b) => a.first - b.first)) {
    const own = s.tabs.filter((t) => t.opened && space.today.has(t.id) && !taken.has(t.id)).map((t) => t.id);
    for (const id of own) taken.add(id);
    const busy = about.busy(s.id);
    const used = s.tabs.filter((t) => space.all.has(t.id) && !own.includes(t.id)).map((t) => t.id);
    if (!own.length && !(used.length && (busy || about.now - s.last < FOLDER_LASTS))) continue;
    folders.push({ id: s.id, title: sessionTitle(s), place: sessionPlace(s), own, used, busy, blocked: about.blocked(s.lock), collapsed: !!s.collapsed });
  }
  return folders;
}
