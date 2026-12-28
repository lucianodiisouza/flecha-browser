import type { AgentSessionView, AgentStep } from '../../shared/types';
import type { IconName } from './icons.js';
import { askDialog } from '../settingsUi';
import { sessionPlace, sessionTitle, stepText } from '../lib/agentSessions';

/**
 * Settings › Coding Agents › Sessions: every session that used Flecha, whose it is, the tabs it
 * used and what it did, with a button that blocks it. What a page or an agent calls itself is
 * only ever put in as text.
 */
export function setupAgentsPane(icon: (name: IconName) => SVGSVGElement, newToken: () => void) {
  const api = window.settings;
  const list = document.getElementById('agentSessions')!;
  const clear = document.getElementById('clearAgentHistory') as HTMLButtonElement;
  /** Sessions unfolded here: a new list keeps them so. */
  const unfolded = new Set<string>();
  let sessions: AgentSessionView[] = [];
  let drawn = '';

  const el = (tag: string, className: string, text?: string) => Object.assign(document.createElement(tag), { className, textContent: text ?? '' });
  const button = (text: string, run: () => unknown, className = 'button') => {
    const b = Object.assign(el('button', className, text) as HTMLButtonElement, { type: 'button' });
    b.addEventListener('click', (e) => (e.stopPropagation(), void run()));
    return b;
  };

  const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = (at: number) =>
    new Date(at).toDateString() === new Date().toDateString() ? 'Today' : new Date(at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

  function tabs(session: AgentSessionView) {
    const open = new Set(session.openTabs);
    return [...session.tabs]
      .sort((a, b) => b.at - a.at)
      .map((tab) => {
        const row = Object.assign(el('button', 'agent-tab') as HTMLButtonElement, { type: 'button', title: tab.url });
        const mark = Object.assign(document.createElement('img'), { className: 'favicon', alt: '' });
        if (tab.url) mark.src = chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(tab.url)}&size=32`);
        row.append(mark, el('span', 'grow', tab.title || tab.url || 'New tab'), el('small', '', !open.has(tab.id) ? 'Closed' : tab.opened ? 'Opened by it' : 'Your tab'));
        row.addEventListener('click', () => void (open.has(tab.id) ? api.showTab(tab.id) : api.reopenAgentTab(tab.url)));
        // A closed one whose address was cut short wouldn't open the same page.
        row.disabled = !open.has(tab.id) && (!/^https?:/.test(tab.url) || tab.url.endsWith('…'));
        return row;
      });
  }

  function step(s: AgentStep, before: AgentStep | undefined) {
    const row = el('li', `agent-step${s.failed ? ` ${s.failed}` : ''}`);
    const what = el('span', 'grow');
    what.append(el('span', 'agent-did', stepText(s)));
    const page = s.title || s.url;
    // The page once, not on every line about it, and always beside what brought it up.
    if (page && (s.tool === 'open_tab' || before?.url !== s.url || before?.title !== s.title)) what.append(Object.assign(el('small', '', page), { title: s.url ?? '' }));
    row.append(el('time', '', time(s.at)), what);
    if (s.failed) row.append(el('small', 'agent-failed', s.failed === 'blocked' ? 'Refused' : 'Didn’t work'));
    return row;
  }

  function history(session: AgentSessionView) {
    if (!session.steps.length) return [el('p', 'empty', 'Nothing yet.')];
    const parts: HTMLElement[] = [];
    let current: HTMLElement | undefined;
    let label = '';
    // The latest first, a day at a time.
    const steps = [...session.steps].reverse();
    steps.forEach((s, i) => {
      if (day(s.at) !== label) {
        parts.push(el('div', 'day', (label = day(s.at))), (current = el('ol', 'agent-steps')));
      }
      current!.append(step(s, i && day(steps[i - 1].at) === label ? steps[i - 1] : undefined));
    });
    return parts;
  }

  /** Blocks it before asking anything, then offers what a block can't do. */
  async function blockSession(session: AgentSessionView) {
    await api.blockAgent(session.id, true).then(load);
    const answer = await askDialog({
      message: `“${sessionTitle(session)}” is blocked. Make a new token too?`,
      detail: 'Every agent has the same token, so one that hides may come back as another session. A new token shuts out all of them, until you give it to those you want.',
      buttons: ['New Token', 'Not Now'],
      defaultId: 1,
      cancelId: 1,
    });
    if (answer === 0) newToken();
  }

  function draw(session: AgentSessionView) {
    const item = Object.assign(document.createElement('details'), { className: `agent-session${session.blocked ? ' blocked' : ''}`, open: unfolded.has(session.id) });
    item.dataset.id = session.id;
    const head = el('summary', 'row');
    const text = el('div', 'row-text');
    const name = el('strong', '', sessionTitle(session));
    if (session.busy && !session.blocked) name.append(el('span', 'agent-now', 'Working'));
    if (session.blocked) name.append(el('span', 'agent-now off', 'Blocked'));
    const about = el('small', '', `${sessionPlace(session)} · ${day(session.last)}, ${time(session.last)}`);
    text.append(name, about);
    const chevron = el('span', 'chevron');
    chevron.append(icon('chevron'));
    // The name first: a list of buttons that all say "Block" tells a screen reader nothing.
    const block = button(session.blocked ? 'Unblock' : 'Block', () => (session.blocked ? api.blockAgent(session.id, false).then(load) : blockSession(session)), session.blocked ? 'button' : 'button danger');
    block.setAttribute('aria-label', `${session.blocked ? 'Unblock' : 'Block'} ${sessionTitle(session)}`);
    head.append(chevron, text, block);
    item.append(head);
    const fill = () => {
      const body = el('div', 'agent-body');
      const own = session.tabs.some((t) => t.opened && session.openTabs.includes(t.id));
      const bar = el('div', 'agent-actions');
      if (own) bar.append(button('Close the Tabs It Opened', () => api.closeAgentTabs(session.id).then(load)));
      bar.append(button('Forget What It Did', () => api.forgetAgents(session.id).then(load)));
      if (session.tabs.length) body.append(el('h4', '', 'Tabs'), ...tabs(session));
      body.append(el('h4', '', 'History'), ...history(session), bar);
      item.append(body);
    };
    if (item.open) fill();
    item.addEventListener('toggle', () => {
      if (item.open) unfolded.add(session.id);
      else unfolded.delete(session.id);
      if (item.open && !item.querySelector('.agent-body')) fill();
    });
    return item;
  }

  async function load() {
    sessions = await api.agentSessions();
    // The same list again would only close menus and lose the keyboard's place.
    const now = JSON.stringify(sessions);
    if (now === drawn) return;
    drawn = now;
    const focused = (document.activeElement?.closest('.agent-session') as HTMLElement | null)?.dataset.id;
    const onSummary = document.activeElement?.matches('summary');
    clear.disabled = !sessions.length;
    list.replaceChildren(...(sessions.length ? sessions.map(draw) : [el('p', 'empty', 'No agent has used Flecha yet.')]));
    if (focused) list.querySelector<HTMLElement>(`[data-id="${CSS.escape(focused)}"] ${onSummary ? 'summary' : 'summary .button'}`)?.focus();
  }

  clear.addEventListener('click', async () => {
    const answer = await askDialog({ message: 'Forget what every agent did?', detail: 'Their tabs stay open, and those you blocked stay blocked.', buttons: ['Forget', 'Cancel'], defaultId: 0, cancelId: 1 });
    if (answer === 0) await api.forgetAgents().then(load);
  });
  api.onAgents(() => void load());
  void load();

  return {
    /** Unfolds one session and brings it into view: the sidebar's "Show What It Did". */
    async show(id: string) {
      unfolded.add(id);
      drawn = '';
      await load();
      list.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
    },
  };
}
