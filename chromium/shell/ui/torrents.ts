/**
 * The window's part of torrents (../torrents.ts): the question before one goes to the app, those
 * added from Flecha at the top of the downloads panel, and the command bar's line for a pasted
 * magnet link. Names come from links, files and the app, so they are only ever set as text.
 */
import { cmd, invoke, on } from '../client';
import { isMagnet } from '../lib/magnet';
import { timeLeft } from '../lib/timeLeft';
import type { Peers } from '../lib/torrentApps';
import { askDialog } from '../settingsUi';
import type { TorrentQuestion, TorrentRow } from '../torrents';
import { overWindow } from '../windowUi';
import type { IconName } from './icons.js';

export interface TorrentsUi {
  /** The downloads panel. */
  panel: HTMLElement;
  h(tag: string, props?: Record<string, unknown>, ...children: Array<Node | string | null | undefined>): HTMLElement;
  icon(name: IconName): SVGElement;
  formatBytes(n: number): string;
}

/** How often the app is asked: with the panel open, while something moves and while nothing does; with it closed, only while something moves. */
const BUSY_MS = 2000;
const QUIET_MS = 10_000;
const CLOSED_MS = 15_000;
const BUSY = new Set<TorrentRow['state']>(['downloading', 'waiting', 'checking']);

export function setupTorrents({ panel, h, icon, formatBytes }: TorrentsUi) {
  const list = document.getElementById('torrents-list')!;
  const button = document.getElementById('btn-downloads')!;
  /** The torrent app's name; undefined for the Mac's own, or when there is none (`enabled`). */
  let app: string | undefined;
  let enabled = false;
  /** The debrid service's name, when there is one (debrid.ts). */
  let debrid: string | undefined;
  on('torrents', (state: { app?: string; on: boolean; debrid?: string }) => {
    ({ app, on: enabled, debrid } = state);
    void refresh();
  });

  // ---- how they get on -----------------------------------------------------------------

  let timer: number | undefined;
  let asking = false;
  /** Asked for again while an answer was on its way: that one may be too old. */
  let stale = false;
  /** Those that were moving at the last answer, to say when one is done. */
  let moving = new Set<string>();
  /** Why the last button pressed did nothing; goes with the next one, or the panel. */
  let trouble: string | undefined;

  async function refresh() {
    clearTimeout(timer);
    if (!app) {
      moving.clear();
      button.classList.remove('torrents-moving');
      return list.replaceChildren();
    }
    if (document.visibilityState !== 'visible') return;
    if (asking) return void (stale = true);
    asking = true;
    stale = false;
    const { rows, error } = await invoke<{ rows: TorrentRow[]; error?: string }>('torrents:list').catch(() => ({ rows: [], error: undefined }));
    asking = false;
    render(rows, error);
    const done = panel.hidden && rows.find((t) => moving.has(t.hash) && (t.state === 'done' || t.state === 'seeding'));
    if (done) cmd('flash')(`Downloaded: ${done.name || 'Unnamed torrent'}`);
    moving = new Set(rows.filter((t) => BUSY.has(t.state)).map((t) => t.hash));
    button.classList.toggle('torrents-moving', moving.size > 0);
    clearTimeout(timer);
    if (stale) return void refresh();
    if (!panel.hidden) timer = window.setTimeout(refresh, moving.size ? BUSY_MS : QUIET_MS);
    else if (moving.size) timer = window.setTimeout(refresh, CLOSED_MS);
  }
  new MutationObserver(() => {
    if (panel.hidden) trouble = undefined;
    else void refresh();
  }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', () => void refresh());
  document.getElementById('btn-clear-downloads')!.addEventListener('click', () => void invoke('torrents:clear').then(refresh));

  function status(t: TorrentRow) {
    const percent = `${Math.floor(t.progress * 100)}%`;
    if (t.state === 'downloading') return `${percent} of ${formatBytes(t.size)} · ${formatBytes(t.speed)}/s`;
    if (t.state === 'waiting') return !t.size ? 'Getting its details…' : (t.seeders?.connected ?? t.seeders?.all) === 0 ? `Waiting for a seeder · ${percent}` : `Waiting · ${percent}`;
    if (t.state === 'checking') return 'Checking files…';
    if (t.state === 'paused') return `Paused · ${percent}`;
    if (t.state === 'seeding') return `Done, sharing · ${formatBytes(t.size)}`;
    if (t.state === 'error') return `Stopped: see ${app}`;
    return `Done · ${formatBytes(t.size)}`;
  }

  /** "12/85": connected, and in all where the tracker knows of more. */
  const people = ({ connected, all }: Peers = {}) => (connected === undefined ? all : all !== undefined && all > connected ? `${connected}/${all}` : connected);

  /** The line below: with whom, how long still, and what it gives back. */
  function sharing(t: TorrentRow) {
    if (t.state !== 'downloading' && t.state !== 'waiting' && t.state !== 'seeding') return '';
    const [seeders, leechers] = [people(t.seeders), people(t.leechers)];
    const left = t.state === 'downloading' ? timeLeft(t.left) : undefined;
    return [
      ...(seeders === undefined ? [] : [`Seeders ${seeders}`]),
      ...(leechers === undefined ? [] : [`Leechers ${leechers}`]),
      ...(left ? [left.text.replace('{n}', String(left.n))] : []),
      ...(t.up ? [`↑ ${formatBytes(t.up)}/s`] : []),
    ].join(' · ');
  }

  /** The rows on screen by hash. They are kept from one answer to the next, so a click isn't lost to a redraw. */
  const shown = new Map<string, { row: HTMLElement; update(t: TorrentRow): void }>();

  function makeRow(first: TorrentRow) {
    let t = first;
    const act = (name: string, ...args: unknown[]) =>
      void invoke<string | undefined>(name, t.hash, ...args)
        .catch((err) => String(err.message ?? err))
        .then((problem) => {
          trouble = problem;
          return refresh();
        });
    const name = h('span', { class: 'name' });
    const line = h('span', { class: 'status' });
    const via = h('span', { class: 'via' });
    const fill = h('span', { class: 'fill' });
    const bar = h('span', { class: 'bar' }, fill);
    const pause = h('button', { class: 'icon-button', onclick: () => act(resumes() ? 'torrents:resume' : 'torrents:pause') });
    const resumes = () => t.state === 'paused' || t.state === 'error';
    const remove = h('button', { class: 'icon-button', title: 'Remove', 'aria-label': 'Remove', onclick: () => void askRemove(t, (deleteFiles) => act('torrents:remove', deleteFiles)) }, icon('close'));
    const row = h('li', {}, name, line, via, bar, h('span', { class: 'torrent-actions' }, pause, remove));
    let shows = '';
    const update = (next: TorrentRow) => {
      t = next;
      row.className = `download ${t.state}`;
      name.textContent = t.name || 'Unnamed torrent';
      row.dataset.tip = t.name;
      line.textContent = status(t);
      via.textContent = sharing(t);
      via.hidden = !via.textContent;
      bar.hidden = t.state === 'done' || t.state === 'seeding';
      fill.style.width = `${Math.round(t.progress * 100)}%`;
      pause.hidden = t.state === 'done';
      const label = resumes() ? 'Resume' : 'Pause';
      if (label === shows) return;
      shows = label;
      pause.dataset.tip = label;
      pause.setAttribute('aria-label', label);
      pause.replaceChildren(icon(resumes() ? 'play' : 'pause'));
    };
    return { row, update };
  }

  function render(rows: TorrentRow[], error?: string) {
    // While the app doesn't answer, what was there stays, with the reason above it.
    if (!error) for (const hash of [...shown.keys()]) if (!rows.some((t) => t.hash === hash)) shown.delete(hash);
    for (const t of rows) {
      if (!shown.has(t.hash)) shown.set(t.hash, makeRow(t));
      shown.get(t.hash)!.update(t);
    }
    const items = error ? [...shown.values()] : rows.map((t) => shown.get(t.hash)!);
    if (!items.length && !error) return list.replaceChildren();
    const why = error ?? trouble;
    const wanted = [h('li', { class: 'torrent-app' }, app), ...(why ? [h('li', { class: 'torrent-error', role: 'status' }, why)] : []), ...items.map((i) => i.row)];
    // Only the lines around the rows are new; the rows themselves stay where they are.
    if (list.children.length === wanted.length && items.every((i, n) => list.children[wanted.length - items.length + n] === i.row)) {
      if (why) list.querySelector('.torrent-error')!.textContent = why;
      list.querySelector('.torrent-app')!.textContent = app ?? '';
    } else list.replaceChildren(...wanted);
  }

  async function askRemove(t: TorrentRow, remove: (deleteFiles: boolean) => void) {
    const answer = await overWindow('dialog', () =>
      askDialog({
        message: `Remove “${t.name || 'Unnamed torrent'}” from ${app}?`,
        detail: 'What it has downloaded stays on the disk, unless you delete it too.',
        buttons: ['Remove', 'Delete Files Too', 'Cancel'],
        defaultId: 2,
        cancelId: 2,
      }),
    );
    if (answer === 0 || answer === 1) remove(answer === 1);
  }

  // ---- the question ---------------------------------------------------------------------

  let open = false;
  on('torrents:ask', async (question: TorrentQuestion) => {
    // One at a time: a page can't pile them up.
    if (open) return cmd('torrents:cancel')(question.id);
    open = true;
    const added = await overWindow('dialog', () => ask(question)).finally(() => (open = false));
    if (!added) return cmd('torrents:cancel')(question.id);
    if (!question.app) return;
    panel.hidden = false;
    void refresh();
  });

  /** Names the torrent and where it goes; resolves with whether it was added. */
  function ask({ id, name, size, app: to, on: hasApp, debrid: service, around }: TorrentQuestion): Promise<boolean> {
    return new Promise((resolve) => {
      let added = false;
      /** The app's own folder, sent back only when it was changed. */
      let own = '';
      const folder = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', placeholder: `Asking ${to}…` }) as HTMLInputElement;
      const problem = h('p', { class: 'torrent-problem', role: 'alert' });
      const add = h('button', { class: 'button primary', type: 'submit' }, !hasApp ? 'Download' : to ? 'Add' : 'Open') as HTMLButtonElement;
      const through = () => {
        added = true;
        cmd('torrents:debrid')(id);
        dialog.close();
      };
      const title = !hasApp ? `Download through ${service}?` : to ? `Add this torrent to ${to}?` : 'Open this torrent in your torrent app?';
      const form = h(
        'form',
        {},
        h('strong', {}, title),
        h('p', { class: 'torrent-name' }, name || 'Unnamed torrent', size ? h('small', {}, formatBytes(size)) : null),
        around ? h('p', {}, `It downloads by its own connection, not through ${around}: the others in the torrent see your address, unless you set a proxy there too.`) : null,
        to ? h('label', { class: 'torrent-folder' }, 'Save to', folder) : null,
        problem,
        h('div', { class: 'shell-dialog-buttons' }, h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Cancel'), hasApp && service ? h('button', { class: 'button', type: 'button', onclick: through }, `Use ${service}`) : null, add),
      );
      const dialog = h('dialog', { class: 'shell-dialog' }, form) as HTMLDialogElement;
      const lookUp = async () => {
        const answer = await invoke<{ folder?: string; error?: string }>('torrents:folder').catch(() => undefined);
        folder.placeholder = answer?.folder ? '' : `${to}’s own folder`;
        if (answer?.folder && !folder.value) folder.value = own = answer.folder;
        problem.textContent = answer?.error ?? '';
      };
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!hasApp) return through();
        add.disabled = true;
        problem.textContent = '';
        const chosen = folder.value.trim();
        const error = await invoke<string | undefined>('torrents:add', id, chosen && chosen !== own ? chosen : undefined).catch((err) => String(err.message ?? err));
        add.disabled = false;
        if (error) return void (problem.textContent = error);
        added = true;
        dialog.close();
      });
      // Esc cancels.
      dialog.addEventListener('close', () => {
        dialog.remove();
        window.dispatchEvent(new CustomEvent('shell-menu-close'));
        resolve(added);
      });
      window.dispatchEvent(new CustomEvent('shell-menu-open'));
      document.body.append(dialog);
      dialog.showModal();
      add.focus();
      if (to) void lookUp();
    });
  }

  return {
    /** The command bar's line for what was pasted, if it is a magnet link and there is an app or a service for it. */
    suggestions: (q: string) =>
      (enabled || debrid) && isMagnet(q)
        ? [{ group: '' as const, icon: 'download' as const, label: !enabled ? `Download this torrent through ${debrid}` : app ? `Add this torrent to ${app}` : 'Open this torrent in your torrent app', sub: '', run: () => cmd('torrents:magnet')(q) }]
        : [],
  };
}
