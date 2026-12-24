/**
 * Settings › Downloads, Torrents: which app torrents go to, and how to reach it. The background
 * (../torrents.ts) keeps the password; this page only learns whether there is one.
 */
import { invoke } from '../client';
import { IS_MAC } from '../lib/shortcuts';
import type { TorrentPatch } from '../lib/torrentApps';
import type { TorrentSettingsView } from '../torrents';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function setupTorrentSettings() {
  const app = $<HTMLSelectElement>('torrentApp');
  const address = $<HTMLInputElement>('torrentAddress');
  const username = $<HTMLInputElement>('torrentUsername');
  const password = $<HTMLInputElement>('torrentPassword');
  const hint = $('torrentAddressHint');
  const status = $('torrentStatus');
  const test = $<HTMLButtonElement>('torrentTest');
  if (!IS_MAC) app.querySelector('option[value="system"]')!.remove();

  function render(view: TorrentSettingsView) {
    app.value = view.app;
    for (const row of document.querySelectorAll<HTMLElement>('[data-torrent]')) {
      row.hidden = row.dataset.torrent === 'system' ? view.app !== 'system' : view.app === 'off' || view.app === 'system';
    }
    // Not the field being typed in: the answer about the last one comes a little later.
    for (const [field, value] of [[address, view.address], [username, view.username], [password, '']] as const) if (field !== document.activeElement) field.value = value;
    password.placeholder = view.hasPassword ? 'Saved' : '';
    hint.textContent = view.app === 'transmission' ? 'Turn on remote access in Transmission’s settings, under Remote.' : 'Turn on the Web UI in qBittorrent’s settings, under WebUI.';
  }

  function say(text: string, problem = false) {
    status.textContent = text;
    status.classList.toggle('host-error', problem);
  }

  const set = async (patch: TorrentPatch) => {
    say('');
    const view = await invoke<TorrentSettingsView>('torrents:set', patch);
    render(view);
    if (view.problem) say(view.problem, true);
  };
  app.addEventListener('change', () => void set({ app: app.value as TorrentPatch['app'] }));
  address.addEventListener('change', () => void set({ address: address.value }));
  username.addEventListener('change', () => void set({ username: username.value }));

  /** Whether the login works. Once at a time: every wrong password counts towards being blocked. */
  async function check() {
    if (test.disabled) return;
    test.disabled = true;
    say(`Asking ${app.selectedOptions[0].textContent}…`);
    const { ok, text } = await invoke<{ ok: boolean; text: string }>('torrents:test').catch((err) => ({ ok: false, text: String(err.message ?? err) }));
    say(text, !ok);
    test.disabled = false;
    // The whole row: the answer may take more lines than the button.
    test.closest('.row')!.scrollIntoView({ block: 'nearest' });
  }
  test.addEventListener('click', () => void check());
  // The last thing filled in: whether it works is known without looking for a button.
  password.addEventListener('change', async () => {
    const typed = !!password.value;
    await set({ password: password.value });
    if (typed) await check();
  });

  void invoke<TorrentSettingsView>('torrents:settings').then(render);
}
