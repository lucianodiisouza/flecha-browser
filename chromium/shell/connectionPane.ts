/**
 * Settings › Connection: the choices, the saved proxies, and a drawing of the way with who sees
 * what along it. It talks to connection.ts, whose settings are apart from the rest of Settings.
 */
import { hopName, hopsFor, KIND_NAMES, seenBehindTor, whoSees, type ConnectionSettings, type Hops, type RouteState, type SavedProxy, type TorStatus } from '../shared/connection';
import { cmd, invoke, on } from './client';
import { askDialog, toast } from './settingsUi';

interface View {
  settings: ConnectionSettings;
  state: RouteState;
  tor?: TorStatus;
  problems: Record<string, string>;
  /** Unset when the native host couldn't be asked. */
  tools?: { tor?: string; wireproxy?: string };
  hostProblem?: string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const normal = $<HTMLSelectElement>('connectionNormal');
const torThrough = $<HTMLSelectElement>('torThrough');
const offer = $<HTMLInputElement>('offerOnion');
const form = $<HTMLFormElement>('proxyForm');
const kind = $<HTMLSelectElement>('proxyKind');
let view: View | undefined;
/** The proxy in the form; undefined for a new one. */
let editing: SavedProxy | undefined;

const message = (err: unknown) => String(err instanceof Error ? err.message : err).replace(/^(Error: )+/, '');

async function refresh() {
  view = await invoke<View>('connection:get').catch(() => view);
  render();
}

async function set(next: Partial<ConnectionSettings>) {
  const keep = await askAboutPages(next);
  if (keep === undefined) return render();
  await invoke('connection:set', next, keep).catch((err) => toast(message(err)));
  await refresh();
}

/**
 * Before a way that hides less than the one now: whether the pages opened along that one stay.
 * Undefined: nothing is to change after all.
 */
async function askAboutPages(next: Partial<ConnectionSettings>): Promise<boolean | undefined> {
  const open = await invoke<{ pages: number; through: string; shown: string } | undefined>('connection:exposes', next).catch(() => undefined);
  if (!open) return false;
  const answer = await askDialog({
    message: open.pages === 1 ? `Close the page opened through ${open.through}?` : `Close the ${open.pages} pages opened through ${open.through}?`,
    detail: `Kept open, the next thing they ask for shows these sites ${open.shown}, and what you did there with it. Pages from onion sites close either way.`,
    buttons: ['Close These Pages', 'Keep Them Open', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
  });
  return answer === 2 ? undefined : answer === 1;
}

function options(select: HTMLSelectElement, list: Array<[string, string]>, value: string) {
  // A choice whose proxy is gone stays in view: its windows hold their pages until another is made.
  if (!list.some(([id]) => id === value)) list.push([value, 'Removed proxy']);
  select.replaceChildren(...list.map(([id, label]) => new Option(label, id)));
  select.value = value;
}

/** You → … → Sites, with who sees what below. */
function way(title: string, hops: Hops, settings: ConnectionSettings) {
  const stop = (name: string, detail = '', end = false) => el('li', { className: end ? 'end' : '' }, el('strong', { textContent: name }), ...(detail ? [el('small', { textContent: detail })] : []));
  const detail = (hop: string) => {
    if (hop === 'tor') return 'three relays';
    const proxy = settings.proxies.find((p) => p.id === hop);
    return proxy ? KIND_NAMES[proxy.kind] : '';
  };
  return el(
    'figure',
    { className: 'way' },
    el('figcaption', { textContent: title }),
    el('ol', {}, stop('You', '', true), ...hops.map((hop) => stop(hopName(hop, settings), detail(hop))), stop('Sites', '', true)),
    el('ul', {}, ...whoSees(hops, settings).map((line) => el('li', { textContent: line }))),
  );
}

function render() {
  if (!view) return;
  const { settings, state, tools, problems } = view;
  const proxies = settings.proxies.map((p): [string, string] => [p.id, p.name]);
  const all: Array<[string, string]> = [['direct', 'Direct'], ['tor', 'Tor'], ...proxies];
  options(normal, [...all], settings.normal);
  options(torThrough, [['', 'Nothing before it'], ...settings.proxies.filter((p) => !p.overTor).map((p): [string, string] => [p.id, p.name])], settings.torThrough ?? '');
  offer.checked = settings.offerOnion;

  const hops = hopsFor(settings.normal, settings);
  const status = $('connectionStatus');
  status.hidden = !hops.length;
  status.className = `row connection-status ${state.state}`;
  $('connectionState').textContent = state.state === 'ready' ? 'Connected' : state.state === 'down' ? 'Not connected' : `Connecting…${state.progress === undefined ? '' : ` ${state.progress}%`}`;
  $('connectionMessage').textContent = state.message ?? '';
  $('connectionRetry').hidden = state.state !== 'down';

  $('incognitoNote').hidden = !hops.length;
  const window = hopsFor('tor', settings);
  const same = (a: Hops, b: Hops) => a.join() === b.join();
  $('connectionWays').replaceChildren(
    way('Normal windows', hops, settings),
    ...(same(window, hops) || !settings.torThrough ? [] : [way('Tor windows', window, settings)]),
  );

  $('torMissing').hidden = !tools || !!tools.tor;
  $('wireproxyMissing').hidden = !tools || !!tools.wireproxy;
  $('proxyList').replaceChildren(...settings.proxies.map((proxy) => row(proxy, problems[proxy.id])));
}

function row(proxy: SavedProxy, problem: string | undefined) {
  const wireguard = proxy.kind === 'wireguard';
  const where = wireguard ? 'WireGuard' : `${KIND_NAMES[proxy.kind]} · ${proxy.host}:${proxy.port}`;
  const text = el('div', { className: 'row-text' }, el('strong', { textContent: proxy.name }), el('small', { className: problem ? 'host-error' : '', textContent: problem ?? where }));
  const node = el('div', { className: 'row' }, text);
  if (wireguard) text.append(el('small', { textContent: 'Can’t go through Tor, which carries only TCP; WireGuard is UDP.' }));
  else {
    const seen = proxy.overTor && seenBehindTor(proxy);
    if (seen) text.append(el('small', { textContent: seen }));
    const through = el('input', { type: 'checkbox', className: 'switch', checked: !!proxy.overTor, disabled: view?.settings.torThrough === proxy.id });
    through.addEventListener('change', () => void save({ ...proxy, overTor: through.checked }));
    const label = el('label', { className: 'proxy-over', title: `You, then Tor, then this proxy, then the site. ${seenBehindTor(proxy) ?? ''}`.trim() }, 'Reach through Tor', through);
    const edit = el('button', { type: 'button', className: 'button', textContent: 'Edit' });
    edit.addEventListener('click', () => openForm(proxy));
    node.append(label, edit);
  }
  const remove = el('button', { type: 'button', className: 'button danger', textContent: 'Remove' });
  remove.addEventListener('click', async () => {
    const yes = await askDialog({ message: `Remove “${proxy.name}”?`, detail: 'Its password goes from the keychain too.', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1 });
    if (yes !== 0) return;
    await invoke('connection:removeProxy', proxy.id).catch((err) => toast(message(err)));
    await refresh();
  });
  node.append(remove);
  return node;
}

async function save(proxy: Partial<SavedProxy>, secret?: string) {
  const proxies = view?.settings.proxies.map((p) => (p.id === proxy.id ? { ...p, ...proxy } : p));
  const keep = await askAboutPages({ proxies });
  if (keep === undefined) return void render();
  try {
    await invoke('connection:saveProxy', proxy, secret, keep);
    return true;
  } catch (err) {
    const why = message(err);
    if (form.hidden) toast(why);
    else $('proxyError').textContent = why;
    return false;
  } finally {
    await refresh();
  }
}

// ---- adding and editing --------------------------------------------------------------

const NOTES: Record<string, string> = {
  socks5: 'Hides your address from sites. The way to the proxy isn’t encrypted: your internet provider can read the login and which sites you open.',
  http: 'Hides your address from sites. The way to the proxy isn’t encrypted: your internet provider can read the login and which sites you open.',
  https: 'Hides your address from sites, and the way to the proxy is encrypted.',
};
const showNote = () => ($('proxyKindNote').textContent = NOTES[kind.value]);
kind.addEventListener('change', showNote);

function openForm(proxy?: SavedProxy) {
  editing = proxy;
  form.reset();
  $('proxyError').textContent = '';
  $<HTMLInputElement>('proxyName').value = proxy?.name ?? '';
  kind.value = proxy?.kind ?? 'socks5';
  $<HTMLInputElement>('proxyHost').value = proxy?.host ?? '';
  $<HTMLInputElement>('proxyPort').value = proxy ? String(proxy.port) : '';
  $<HTMLInputElement>('proxyUser').value = proxy?.username ?? '';
  $<HTMLInputElement>('proxyPassword').placeholder = proxy?.hasSecret ? 'Unchanged' : '';
  showNote();
  form.hidden = false;
  $('proxyAddRow').hidden = true;
  $<HTMLInputElement>('proxyName').focus();
}

function closeForm() {
  form.hidden = true;
  $('proxyAddRow').hidden = false;
  editing = undefined;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $<HTMLInputElement>('proxyUser').value.trim();
  const password = $<HTMLInputElement>('proxyPassword').value;
  const proxy: Partial<SavedProxy> = {
    ...editing,
    name: $<HTMLInputElement>('proxyName').value,
    kind: kind.value as SavedProxy['kind'],
    host: $<HTMLInputElement>('proxyHost').value.trim(),
    port: Number($<HTMLInputElement>('proxyPort').value),
    username,
  };
  // Left empty, a saved password stays, unless the username went too.
  const secret = password || (editing?.hasSecret && username ? undefined : '');
  if (await save(proxy, secret)) closeForm();
});
$('proxyCancel').addEventListener('click', closeForm);
$('addProxy').addEventListener('click', () => openForm());

const file = $<HTMLInputElement>('wireguardFile');
$('addWireguard').addEventListener('click', () => file.click());
file.addEventListener('change', async () => {
  const chosen = file.files?.[0];
  file.value = '';
  if (!chosen) return;
  if (chosen.size > 20_000) return toast('This isn’t a WireGuard configuration file');
  const text = await chosen.text();
  if (!/^\s*\[interface\]/im.test(text)) return toast('This isn’t a WireGuard configuration file');
  await save({ kind: 'wireguard', name: chosen.name.replace(/\.conf$/i, '') }, text);
});

// ---- the rest ------------------------------------------------------------------------------

normal.addEventListener('change', () => void set({ normal: normal.value }));
torThrough.addEventListener('change', () => void set({ torThrough: torThrough.value }));
offer.addEventListener('change', () => void set({ offerOnion: offer.checked }));
$('connectionRetry').addEventListener('click', () => cmd('retryConnection')());
$('openTorWindow').addEventListener('click', () => cmd('newTorWindow')());
$('checkConnection').addEventListener('click', () => cmd('checkConnection')());
$('copyTorInstall').addEventListener('click', () => void navigator.clipboard.writeText('brew install tor').then(() => toast('Command copied')));
on('connection:changed', () => void refresh());
void refresh();
