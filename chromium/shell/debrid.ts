/**
 * "Download through <service>": the person's own debrid subscription (Settings › Downloads),
 * for a link from the command bar and for magnet links beside the torrent app (torrents.ts). The
 * service fetches the files; Flecha follows how far it is, then downloads them like any other.
 *
 * Only the regular shell does any of this. The API key stays in this file: pages are told whether
 * there is one, never what it is, and it is only sent to the service it belongs to.
 */
import type { Store } from '../shared/store';
import type { DebridSettings } from '../shared/types';
import { broadcast, handle, onConnect } from './hub';
import { DEBRIDS, DebridError, debridService, debridText, isDebrid, savedName, type DebridAnswer, type DebridFile, type DebridId, type DebridService } from './lib/debrid';
import { plainText, readMagnet } from './lib/torrents';

export interface DebridContext {
  store: Store;
  /** Opens a page in a tab: the one where a service shows its key. */
  open(url: string): void;
}

/** One row of the downloads panel: what the service is fetching, until its files download. */
export interface DebridRow {
  id: string;
  name: string;
  /** 0 to 1; undefined while there is nothing to tell. */
  progress?: number;
  size?: number;
  speed?: number;
  /** So many files are ready that they wait for a click. */
  files?: number;
  /** Why it stopped, in words. */
  problem?: string;
}

export interface DebridSettingsView {
  service: DebridId | 'off';
  hasKey: boolean;
}

/** What the torrent question needs of this (torrents.ts). */
export interface Debrid {
  /** The service's name, when there is one with a key. */
  name(): string | undefined;
  magnet(link: string): void;
}

/** More files than this wait for a click, rather than fill the downloads folder by themselves. */
const MANY = 20;
/** How often a job is asked about: every 5 seconds at first, once a minute for one that takes hours. */
const FIRST_WAIT = 5000;
const LAST_WAIT = 60_000;
/** Problems that pass by themselves: the job is asked about again. */
const PASSING = new Set(['offline', 'limit', 'hostDown']);

type Job = NonNullable<DebridSettings['jobs']>[number];

export function registerDebrid(ctx: DebridContext): Debrid {
  const { store } = ctx;
  const settings = () => store.state.debrid;
  const name = () => (settings()?.key ? DEBRIDS[settings()!.service].name : undefined);
  const jobs = () => settings()?.jobs ?? [];

  // ---- the service -------------------------------------------------------------------

  let client: { id: string; service: DebridService } | undefined;

  /** Asks the service. A key it refused is remembered, and not sent again until it changes. */
  async function use<T>(ask: (service: DebridService) => Promise<T>): Promise<T> {
    const now = settings();
    if (!now?.key || now.refused) throw new DebridError('key');
    const id = JSON.stringify([now.service, now.key]);
    if (client?.id !== id) client = { id, service: debridService(now.service, now.key, (url, init) => fetch(url, init)) };
    try {
      return await ask(client.service);
    } catch (err) {
      const later = settings();
      if (err instanceof DebridError && err.problem === 'key' && later?.key === now.key) store.setDebrid({ ...later, refused: true });
      throw err;
    }
  }

  // ---- the rows ------------------------------------------------------------------------

  /** The reason, and what to do about a key, for a place that isn't Settings. */
  const words = (service: DebridId, err: unknown, link?: string) =>
    debridText(service, err, link) + (err instanceof DebridError && err.problem === 'key' ? ' Paste a new one in Settings › Downloads.' : '');

  /** How far each job is, by row; only the row itself is saved. */
  const live = new Map<string, { progress?: number; size?: number; speed?: number }>();
  const rows = (): DebridRow[] => {
    const now = settings();
    // Jobs outlive a refused key: they go on with the next one.
    const waiting = now?.refused ? words(now.service, new DebridError('key')) : undefined;
    return jobs().map(({ id, name, files, problem }) => ({ id, name, files, problem: problem ?? waiting, ...live.get(id) }));
  };
  const tell = () => broadcast('debrid:rows', rows(), name());

  function change(id: string, patch: Partial<Job> | undefined) {
    const now = settings();
    if (!now?.jobs?.some((j) => j.id === id)) return;
    store.setDebrid({ ...now, jobs: patch ? now.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) : now.jobs.filter((j) => j.id !== id) });
    if (!patch) live.delete(id);
    tell();
  }

  const stop = (id: string, err: unknown, link?: string) => {
    const now = settings();
    if (now) change(id, { problem: words(now.service, err, link) });
  };

  /** Shows the row at once, so that a slow answer or a refusal has a place to be seen. */
  async function begin(label: string, ask: (service: DebridService) => Promise<DebridAnswer>, link?: string) {
    const now = settings();
    if (!now) return;
    const id = crypto.randomUUID();
    store.setDebrid({ ...now, jobs: [{ id, name: label, since: Date.now() }, ...jobs()].slice(0, 100) });
    tell();
    broadcast('debrid:started');
    try {
      const answer = await use(ask);
      if ('job' in answer) {
        change(id, { job: answer.job });
        follow();
      } else await save(id, answer.files);
    } catch (err) {
      stop(id, err, link);
    }
  }

  /** Hands the files to the browser's own downloads, and the row goes. */
  async function save(id: string, files: DebridFile[]) {
    if (!files.length) throw new DebridError('gone');
    const folder = files.length > 1 ? jobs().find((j) => j.id === id)?.name : undefined;
    // One file follows "Ask where to save each file"; for a whole folder that would be one question each.
    for (const file of files) await chrome.downloads.download({ url: file.url, filename: savedName(file.name, folder), conflictAction: 'uniquify', ...(folder && { saveAs: false }) });
    change(id, undefined);
  }

  // ---- following what the service fetches --------------------------------------------------

  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  const running = () => jobs().filter((j) => j.job && !j.problem && !j.files);

  /** Asks again soon about young jobs, and less and less often about old ones. */
  function follow() {
    clearTimeout(timer);
    if (!running().length || settings()?.refused) return;
    const youngest = Math.min(...running().map((j) => Date.now() - j.since));
    timer = setTimeout(() => void check(), Math.min(LAST_WAIT, Math.max(FIRST_WAIT, youngest / 10)));
  }

  async function check() {
    if (checking) return;
    checking = true;
    for (const { id, job } of running()) {
      try {
        const t = await use((service) => service.progress(job!));
        if (t.state === 'error') throw new DebridError(t.problem ?? 'failed');
        live.set(id, { progress: t.progress, size: t.size, speed: t.speed });
        if (t.name) change(id, { name: t.name });
        if (t.state === 'ready') await fetchFiles(id);
      } catch (err) {
        if (settings()?.refused) break;
        if (!(err instanceof DebridError && PASSING.has(err.problem))) stop(id, err);
      }
    }
    checking = false;
    tell();
    follow();
  }

  async function fetchFiles(id: string, all = false) {
    const job = jobs().find((j) => j.id === id)?.job;
    if (!job) return;
    const files = await use((service) => service.files(job));
    if (files.length > MANY && !all) change(id, { files: files.length });
    else await save(id, files);
  }

  // ---- Settings -------------------------------------------------------------------------------

  const settingsNow = (): DebridSettingsView => ({ service: settings()?.service ?? 'off', hasKey: !!settings()?.key });

  handle({
    /** Whether the service takes this link, for the command bar to offer it. */
    'debrid:takes': async (link: string) => !!name() && /^https?:/i.test(String(link)) && use((service) => service.takes(String(link))).catch(() => false),
    'debrid:link': (link: string) => {
      const url = String(link).trim();
      if (!name() || !/^https?:\/\/[^\s/]/i.test(url)) return;
      const { hostname, pathname } = new URL(url);
      const last = plainText(pathname.split('/').filter(Boolean).pop()) || hostname;
      void begin(
        last,
        async (service) => {
          if (!(await service.takes(url))) throw new DebridError('host');
          return service.link(url);
        },
        url,
      );
    },
    'debrid:save': (id: string) => {
      change(String(id), { files: undefined });
      return fetchFiles(String(id), true).catch((err) => stop(String(id), err));
    },
    /** Takes the row away; what the service has stays in the person's account there. */
    'debrid:forget': (id: string) => change(String(id), undefined),
    /** The panel's Clear: those that stopped leave it. */
    'debrid:clear': () => jobs().filter((j) => j.problem).forEach((j) => change(j.id, undefined)),
    'debrid:settings': settingsNow,
    'debrid:set': (patch: { service?: string; key?: string }) => {
      const now = settings();
      // A key belongs to its service: another one starts without.
      if (patch?.service === 'off') store.setDebrid(undefined);
      else if (isDebrid(patch?.service) && patch.service !== now?.service) store.setDebrid({ service: patch.service, key: '' });
      const next = settings();
      if (next && typeof patch?.key === 'string') store.setDebrid({ ...next, key: patch.key.trim(), refused: undefined });
      tell();
      follow();
      return settingsNow();
    },
    'debrid:key-page': () => {
      const service = settings()?.service;
      if (service) ctx.open(DEBRIDS[service].keyPage);
    },
    'debrid:test': async (): Promise<{ ok: boolean; text: string }> => {
      const now = settings();
      if (!now?.key) return { ok: false, text: 'Paste your API key first.' };
      if (now.refused) store.setDebrid({ ...now, refused: undefined });
      try {
        const { premium } = await use((service) => service.account());
        follow();
        return premium ? { ok: true, text: `${name()} accepts the key, and your subscription is running.` } : { ok: false, text: `${name()} accepts the key, but you have no subscription running there.` };
      } catch (err) {
        return { ok: false, text: debridText(now.service, err) };
      }
    },
  });

  // One that was still being asked for when the background stopped will get no answer.
  for (const job of jobs()) if (!job.job && !job.problem) change(job.id, { problem: 'Flecha restarted meanwhile. Try again.' });
  follow();

  let told: string | undefined;
  store.onChange(() => {
    if (name() !== told) tell();
    told = name();
  });
  onConnect(tell);

  return {
    name,
    magnet: (link) => {
      const torrent = readMagnet(link);
      if (torrent) void begin(torrent.name || 'Unnamed torrent', (service) => service.magnet(link));
    },
  };
}
