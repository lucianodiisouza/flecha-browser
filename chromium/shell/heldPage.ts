/**
 * held.html: what a tab shows while the connection its page needs isn't there. It waits, says
 * what is happening, and goes on to the page by itself once the way is open.
 */
import './noPageMenu';
import { invoke, on } from './client';
import { heldAddress } from './lib/held';
import type { TailscaleRefusal } from './tailscale';

const $ = (id: string) => document.getElementById(id)!;
const address = heldAddress(location.href);

interface Explained {
  state: 'ready' | 'starting' | 'down';
  /** Not a fault: it is set not to. */
  off: boolean;
  progress?: number;
  why?: string;
  through: string;
  onion: boolean;
  /** An incognito window, which can't go this way. */
  shut: boolean;
  /** Its settings are those of the Flecha that opened it. */
  privateWindow?: boolean;
  /** An address that is kept to some Spaces and tabs. */
  tailscale?: TailscaleRefusal;
}

const sentence = (text: string | undefined) => (text && !/[.!?]$/.test(text) ? `${text}.` : (text ?? ''));

/** Whether this page has already waited: a page that then fails is the site's doing, and isn't tried in a loop. */
let waited = false;

function show(title: string, text: string, actions: Array<[string, () => unknown]>, note = '', progress?: number) {
  $('title').textContent = title;
  $('text').textContent = text;
  $('note').textContent = note;
  $('bar').hidden = progress === undefined;
  $('bar').style.setProperty('--progress', String((progress ?? 0) / 100));
  $('bar').setAttribute('aria-valuenow', String(progress ?? 0));
  $('actions').replaceChildren(
    ...actions.map(([label, run]) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
      button.addEventListener('click', () => void run());
      return button;
    }),
  );
}

const open = () => address && location.replace(address);
const settings = () => invoke('openSettings', 'connection');
const NOTHING_SENT = 'Nothing was sent to this site, and nothing goes out another way while you wait.';

/** An address of the person's Tailscale network, or one they added to it, that doesn't open here now. */
function showKept({ why, message, added, guess, space }: TailscaleRefusal) {
  const nothing = 'Nothing was sent to it.';
  if (why === 'incognito') return show('Tailscale isn’t used in incognito windows', `This address is kept to the Spaces and tabs you choose. Open it in a normal window. ${nothing}`, []);
  if (why === 'tor') return show('Tailscale isn’t used through Tor', `Normal windows go through Tor, which never reaches your own network. ${nothing}`, [['Connection Settings', settings]]);
  if (why === 'elsewhere') {
    const what = added ? 'You keep this address to some Spaces and tabs' : guess ? 'This may be a device of your Tailscale network, which Flecha can’t ask about now. You keep it to some Spaces and tabs' : 'This is on your Tailscale network, which you keep to some Spaces and tabs';
    const allow = (where: 'space' | 'tab') => () => invoke('tailscale:allow', where, address);
    return show(
      'Not allowed in this tab',
      `${what}, and this isn’t one of them. ${nothing}`,
      [...(space ? [['Allow in This Space', allow('space')] as [string, () => unknown]] : []), ['Allow in This Tab', allow('tab')]],
      space ? `“${space}” then opens your whole network. A tab’s permission ends when you close it.` : 'It ends when you close the tab.',
    );
  }
  waited = true;
  if (why === 'starting') return show('Connecting to Tailscale', sentence(message) || 'The page opens by itself in a moment.', [], nothing);
  if (why === 'signin') return show('Sign in to Tailscale', 'Flecha’s own Tailscale isn’t signed in yet. The page opens by itself once it is.', [['Sign In…', () => invoke('tailscale:signIn')], ['Connection Settings', settings]], nothing);
  show('Tailscale isn’t connected', `${sentence(message)} The page opens by itself once it is.`.trim(), [['Try Again', () => invoke('tailscale:ask')], ['Connection Settings', settings]], nothing);
}

async function refresh() {
  if (!address) return show('Nothing to open', '', []);
  if (location.search === '?https') {
    return show('This site has no secure version', 'Opened anyway, the last Tor relay on the way can read and change what the site sends.', [
      ['Go Back', () => history.go(-1)],
      ['Open Without Encryption', async () => (await invoke('connection:plainHttp', address), setTimeout(open, 200))],
    ]);
  }
  if (location.search === '?onion') {
    return show('This onion site opens in a Tor window', 'It has no https. An onion site doesn’t need it, but Chromium turns such sites down in normal windows.', [['Open in a Tor Window', () => invoke('newTorWindow', address)]]);
  }
  if (location.search === '?plain') return show('This site has no https', 'Chromium doesn’t open such a site by a public name. Open it by its address in your network, like http://192.168.1.20.', [['Try Again', open]]);
  const now = await invoke<Explained>('connection:explain', address).catch(() => undefined);
  if (!now) return;
  if (now.tailscale && now.tailscale.why !== 'ready') return showKept(now.tailscale);
  if (now.state === 'ready') {
    if (waited || location.search !== '?failed') return open();
    return show('This page didn’t open', `${sentence(now.why) || 'The site didn’t answer.'} Pages here go through ${now.through}.`, [['Try Again', open], ...(now.through === 'Tor' ? ([['New Circuit for This Site', newCircuit]] as Array<[string, () => unknown]>) : [])]);
  }
  if (now.off) {
    return show('This is an onion site', sentence(now.why), [['Open in a Tor Window', () => invoke('newTorWindow', address)], ['Connection Settings', settings]]);
  }
  if (now.shut) {
    return show('Incognito windows are closed for now', sentence(now.why), [['Open in a Private Window', () => invoke('newPrivateWindow', address)]], `Such a window goes through ${now.through} and keeps nothing. This site got nothing from here.`);
  }
  waited = true;
  if (now.state === 'starting') {
    const tor = now.through.includes('Tor');
    return show(tor ? 'Connecting to Tor' : `Connecting to ${now.through}`, sentence(now.why) || 'The page opens by itself in a moment.', [], NOTHING_SENT, tor ? (now.progress ?? 0) : undefined);
  }
  show(`${now.through} isn’t connected`, sentence(now.why), [['Try Again', () => invoke('retryConnection')], ...(now.privateWindow ? [] : [['Connection Settings', settings] as [string, () => unknown]])], NOTHING_SENT);
}

async function newCircuit() {
  await invoke('connection:circuitFor', address);
  open();
}

if (address) {
  const { host } = new URL(address);
  document.title = host;
  $('site').textContent = host;
}
on('connection:changed', () => void refresh());
void refresh();
