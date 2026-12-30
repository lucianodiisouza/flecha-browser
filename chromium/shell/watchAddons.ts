/**
 * The add-ons of the Watch page: adding one by its address, after seeing what it is and what it
 * will know; turning one off; removing it. None comes with Flecha. The one suggestion is
 * Stremio's own catalog, which has titles and posters but nothing to play.
 */
import { addonAddress, configureUrl, type Addon, type Manifest } from './lib/addonProtocol';
import { cmd } from './client';
import { incognito } from './incognito';
import { addons, changeAddons, fetchManifest, watched } from './watchData';
import { h, picture } from './watchDom';
import { askDialog, toast } from './settingsUi';

const CATALOG = { url: 'https://v3-cinemeta.strem.io/manifest.json', name: 'Cinemeta' };

const RESOURCES: Record<string, string> = { catalog: 'catalogs', meta: 'details', stream: 'streams', subtitles: 'subtitles' };
const TYPES: Record<string, string> = { movie: 'movies', series: 'series', channel: 'channels', tv: 'live TV' };

const hostOf = (url: string) => new URL(url).host;
const and = (words: string[]) => new Intl.ListFormat(document.documentElement.lang || 'en').format(words);

/** "Catalogs and streams for movies and series" */
function provides({ resources, types, catalogs }: Manifest): string {
  const names = Object.keys(RESOURCES).filter((r) => resources.some((x) => x.name === r) || (r === 'catalog' && catalogs.length > 0));
  const what = and(names.map((r) => RESOURCES[r]));
  const forWhat = and([...new Set([...types, ...resources.flatMap((r) => r.types)])].slice(0, 6).map((t) => TYPES[t] ?? t));
  if (!what) return 'Nothing Flecha can use';
  const first = what.charAt(0).toUpperCase() + what.slice(1);
  return forWhat ? `${first} for ${forWhat}` : first;
}

/** Finding a file's subtitles takes telling the add-on its name. */
const willSee = (url: string, manifest?: Manifest) =>
  manifest?.resources.some((r) => r.name === 'subtitles')
    ? `${hostOf(url)} will see your searches, the titles you open and the names of the files you play, with your IP address.`
    : `${hostOf(url)} will see your searches and the titles you open, with your IP address.`;

const button = (label: string, run: () => void, kind = '') => h('button', { class: `button ${kind}`.trim(), type: 'button', onClick: run }, label);

async function add(url: string, manifest: Manifest) {
  await changeAddons((list) => [...list.filter((a) => a.url !== url), { url, manifest, enabled: true, checked: Date.now() }]);
  toast(`${manifest.name} added`);
}

function about(url: string, manifest: Manifest): HTMLElement[] {
  return [
    h('strong', {}, manifest.name, manifest.version && h('small', {}, manifest.version)),
    ...(manifest.description ? [h('p', {}, manifest.description)] : []),
    h('p', { class: 'fine' }, provides(manifest), h('br'), hostOf(url)),
  ];
}

function logo(manifest: Manifest): HTMLElement {
  return h('span', { class: 'logo', 'aria-hidden': true }, h('span', {}, manifest.name.charAt(0).toUpperCase()), picture(manifest.logo));
}

/** What adding this one means, before it is added. */
function preview(url: string, manifest: Manifest, close: () => void): HTMLElement {
  const warnings = [
    manifest.adult && 'It says it has adult content.',
    manifest.p2p && 'It says it uses peer-to-peer sharing: a torrent app shows your IP address to the others sharing a file.',
    manifest.configurationRequired && 'It needs its own settings first. Fill in its page, then paste the address that page gives you here.',
  ].filter((w): w is string => !!w);
  const known = addons.some((a) => a.url === url);
  const settings = () => cmd('newTab')(configureUrl(url));
  return h(
    'div',
    { class: 'preview', role: 'group', 'aria-label': manifest.name },
    logo(manifest),
    h(
      'div',
      { class: 'about' },
      ...about(url, manifest),
      ...warnings.map((w) => h('p', { class: 'warning' }, w)),
      h('p', { class: 'fine' }, willSee(url, manifest), ' ', 'Flecha sends it no cookies. What it offers is its author’s choice, not Flecha’s.'),
      h(
        'div',
        { class: 'actions' },
        !manifest.configurationRequired && button(known ? 'Add Again' : 'Add', () => void add(url, manifest), 'primary'),
        (manifest.configurable || manifest.configurationRequired) && button('Open Its Settings', settings, manifest.configurationRequired ? 'primary' : ''),
        button('Cancel', close),
      ),
    ),
  );
}

function addForm(): HTMLElement {
  const input = h('input', { type: 'text', placeholder: 'https://example.com/manifest.json', 'aria-label': 'Add-on address', 'aria-describedby': 'add-said', spellcheck: 'false', autocomplete: 'off' });
  const look = h('button', { class: 'button primary' }, 'Look It Up');
  const said = h('p', { id: 'add-said', class: 'said', role: 'status' });
  const found = h('div');
  let asked = 0;
  const form = h(
    'form',
    {
      class: 'add',
      onSubmit: async (e: SubmitEvent) => {
        e.preventDefault();
        const url = addonAddress(input.value);
        found.replaceChildren();
        said.textContent = url ? `Asking ${hostOf(url)}…` : 'That isn’t an add-on’s address. It looks like https://example.com/manifest.json.';
        if (!url) return input.focus();
        const mine = ++asked;
        const manifest = await fetchManifest(url).catch(() => undefined);
        if (mine !== asked) return;
        said.textContent = manifest ? '' : `There’s no add-on at ${hostOf(url)}, or it doesn’t answer.`;
        if (!manifest) return;
        found.replaceChildren(preview(url, manifest, () => found.replaceChildren()));
        found.querySelector<HTMLElement>('.button')?.focus();
      },
    },
    input,
    look,
  );
  return h('div', {}, form, said, found);
}

function addonRow(addon: Addon): HTMLElement {
  const { url, manifest, enabled } = addon;
  const set = (on: boolean) => void changeAddons((list) => list.map((a) => (a.url === url ? { ...a, enabled: on } : a)));
  const remove = async () => {
    const answer = await askDialog({ message: `Remove ${manifest.name}?`, detail: 'Its catalogs and streams go. Adding it again takes its address.', buttons: ['Remove', 'Cancel'], defaultId: 0, cancelId: 1 });
    if (answer === 0) await changeAddons((list) => list.filter((a) => a.url !== url));
  };
  return h(
    'li',
    { class: enabled ? '' : 'off' },
    logo(manifest),
    h('div', { class: 'about' }, ...about(url, manifest)),
    !incognito &&
      h(
        'div',
        { class: 'actions' },
        manifest.configurable && button('Settings', () => cmd('newTab')(configureUrl(url))),
        button('Remove…', () => void remove()),
        h('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': `Use ${manifest.name}`, checked: enabled, onChange: (e: Event) => set((e.target as HTMLInputElement).checked) }),
      ),
  );
}

function suggestion(welcome: boolean): HTMLElement {
  const run = async () => {
    const manifest = await fetchManifest(CATALOG.url).catch(() => undefined);
    if (manifest) await add(CATALOG.url, manifest);
    else toast(`${CATALOG.name} doesn’t answer`);
  };
  return h(
    'div',
    { class: 'suggestion' },
    h('div', { class: 'about' }, h('strong', {}, CATALOG.name), h('p', {}, 'Stremio’s own catalog: titles, posters and episode lists for movies and series. It has nothing to play.'), h('p', { class: 'fine' }, willSee(CATALOG.url))),
    button('Add', () => void run(), welcome ? 'primary' : ''),
  );
}

export function addonsView(clearWatched: () => Promise<void>, welcome = false): { nodes: Array<Node | undefined> } {
  const suggest = !incognito && !addons.some((a) => a.url === CATALOG.url) && suggestion(welcome);
  const installed = !!addons.length && h('ul', { class: 'addon-list' }, ...addons.map(addonRow));
  if (incognito) return page('Add-ons', [LEAD], h('p', { class: 'said' }, 'Add-ons are added and removed in a regular window.'), installed);
  if (welcome) return page('Watch', ['Browse movies and series and play them here, from the add-ons you choose.', ' ', LEAD], suggest, h('h2', {}, 'Add one by its address'), addForm(), installed);
  const about = watched.length ? 'Where you stopped in each title. Kept in this profile on this computer, and sent nowhere.' : 'Nothing yet. Where you stop in a title is kept in this profile on this computer, and sent nowhere.';
  const history = h('section', { class: 'history' }, h('div', { class: 'about' }, h('strong', {}, 'What you watched'), h('p', { class: 'fine' }, about)), !!watched.length && button('Forget…', () => void clearWatched()));
  return page('Add-ons', [LEAD], addForm(), installed, suggest, history);
}

const LEAD = 'An add-on is a web address that lists titles or says where to play them, in Stremio’s open format. Flecha comes with none.';

const page = (title: string, lead: string[], ...rest: Array<HTMLElement | false>) => ({ nodes: [h('div', { class: 'addons' }, h('h1', {}, title), h('p', { class: 'lead' }, ...lead), ...rest)] });
