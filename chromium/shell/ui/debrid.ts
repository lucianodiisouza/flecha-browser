/**
 * The window's part of the debrid service (../debrid.ts): what it is fetching, at the top of the
 * downloads panel, and the command bar's lines for a pasted link and for the current page. Names
 * come from links and from the service, so they are only ever set as text.
 */
import { cmd, invoke, on } from '../client';
import type { DebridRow } from '../debrid';
import type { TorrentsUi } from './torrents.js';

export function setupDebrid({ panel, h, icon, formatBytes }: TorrentsUi) {
  const list = document.getElementById('debrid-list')!;
  /** The service's name, while there is one with a key. */
  let service: string | undefined;
  /** The links the command bar asked about: whether the service takes them, or false until it has said so. */
  const taken = new Map<string, boolean>();

  on('debrid:rows', (rows: DebridRow[], name?: string) => {
    if (name !== service) taken.clear();
    service = name;
    render(rows);
  });
  on('debrid:started', () => (panel.hidden = false));
  document.getElementById('btn-clear-downloads')!.addEventListener('click', () => cmd('debrid:clear')());

  function status(row: DebridRow) {
    if (row.problem) return row.problem;
    if (row.files) return `${row.files} files are ready`;
    if (!row.progress) return row.progress === undefined ? `Asking ${service}…` : `${service} is getting it…`;
    const parts = [`${Math.floor(row.progress * 100)}%${row.size ? ` of ${formatBytes(row.size)}` : ''}`];
    if (row.speed) parts.push(`${formatBytes(row.speed)}/s`);
    return parts.join(' · ');
  }

  function render(rows: DebridRow[]) {
    document.getElementById('btn-downloads')!.classList.toggle('debrid-moving', rows.some((row) => !row.problem && !row.files));
    if (!rows.length) return list.replaceChildren();
    list.replaceChildren(
      h('li', { class: 'torrent-app' }, service),
      ...rows.map((row) =>
        h(
          'li',
          { class: `download debrid${row.problem ? ' failed' : ''}`, title: row.name },
          h('span', { class: 'name' }, row.name),
          h('span', { class: 'status' }, status(row)),
          row.progress && !row.problem && !row.files ? h('span', { class: 'bar' }, h('span', { class: 'fill', style: `width: ${Math.round(row.progress * 100)}%` })) : null,
          h(
            'span',
            { class: 'torrent-actions' },
            row.files ? h('button', { class: 'icon-button', title: 'Download', 'aria-label': 'Download', onclick: () => cmd('debrid:save')(row.id) }, icon('download')) : null,
            h('button', { class: 'icon-button', title: 'Remove from the list', 'aria-label': 'Remove from the list', onclick: () => cmd('debrid:forget')(row.id) }, icon('close')),
          ),
        ),
      ),
    );
  }

  /** Whether the service takes the link; asks, then calls `again`, when that isn't known yet. */
  function takes(link: string, again: () => void) {
    if (taken.has(link)) return taken.get(link);
    if (taken.size > 200) taken.clear();
    taken.set(link, false);
    // A no isn't kept: it may be a wrong key, or no network, and be over by the next time.
    void invoke<boolean>('debrid:takes', link).catch(() => false).then((yes) => {
      if (!yes) return void taken.delete(link);
      taken.set(link, true);
      again();
    });
    return false;
  }

  return {
    /**
     * The command bar's line for a pasted link, or for the current page once something like
     * "download" or the service's name is typed; only for sites the service says it takes.
     */
    suggestions: (q: string, page: string | undefined, again: () => void) => {
      if (!service) return [];
      const pasted = /^https?:\/\/\S+$/i.test(q);
      const asked = q.length > 2 && `download through ${service}`.toLowerCase().split(' ').some((word) => word.startsWith(q.toLowerCase().split(' ')[0]));
      const link = pasted ? q : asked ? page : undefined;
      if (!link || !/^https?:/i.test(link) || !takes(link, again)) return [];
      return [{ group: 'Actions' as const, icon: 'download' as const, label: pasted ? `Download through ${service}` : `Download this page’s link through ${service}`, sub: new URL(link).hostname.replace(/^www\./, ''), run: () => cmd('debrid:link')(link) }];
    },
  };
}
