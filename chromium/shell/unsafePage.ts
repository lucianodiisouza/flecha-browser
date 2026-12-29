/** The page a tab gets instead of a dangerous site (features/unsafeSites.ts). */
import './pageLanguage';
import { t } from '../shared/i18n';
import { invoke } from './client';
import type { Danger } from './lib/unsafeSites';

const params = new URLSearchParams(location.search);
const address = params.get('url') ?? '';
const danger = params.get('danger') as Danger | null;
let host = '';
try {
  host = new URL(address).hostname;
} catch {
  // Opened by hand: there is nothing to name.
}

document.getElementById('host')!.textContent = host;
document.getElementById('why')!.textContent =
  danger === 'malware'
    ? t('It has been reported for spreading programs that harm your computer or steal what is on it.')
    : t('It has been reported for pretending to be another site, to get passwords, card numbers or money.');

document.getElementById('back')!.addEventListener('click', async () => {
  // Its own entry and the site's are the last ones; a tab opened for the site has none before.
  const { id } = (await chrome.tabs.getCurrent()) ?? {};
  if (id === undefined) return;
  if (history.length > 1) {
    const left = new Promise((resolve) => addEventListener('pagehide', resolve, { once: true }));
    history.back();
    if (await Promise.race([left.then(() => true), new Promise((r) => setTimeout(() => r(false), 600))])) return;
  }
  await chrome.tabs.remove(id);
});

document.getElementById('open')!.addEventListener('click', async () => {
  await invoke('unsafe:open', address, (await chrome.tabs.getCurrent())?.id);
});
