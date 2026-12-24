/**
 * Settings › Downloads, Debrid service: which one, and the person's own API key for it. The
 * background (../debrid.ts) keeps the key; this page only learns whether there is one.
 */
import { cmd, invoke } from '../client';
import type { DebridSettingsView } from '../debrid';
import { DEBRIDS } from '../lib/debrid';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function setupDebridSettings() {
  const service = $<HTMLSelectElement>('debridService');
  const key = $<HTMLInputElement>('debridKey');
  const status = $('debridStatus');
  const test = $<HTMLButtonElement>('debridTest');
  service.append(...Object.entries(DEBRIDS).map(([id, { name }]) => new Option(name, id)));

  function say(text: string, problem = false) {
    status.textContent = text;
    status.classList.toggle('host-error', problem);
  }

  function render(view: DebridSettingsView) {
    service.value = view.service;
    for (const row of document.querySelectorAll<HTMLElement>('[data-debrid]')) row.hidden = view.service === 'off';
    if (key !== document.activeElement) key.value = '';
    key.placeholder = view.hasKey ? 'Saved' : 'Paste your key';
  }

  const set = async (patch: { service?: string; key?: string }) => {
    say('');
    render(await invoke<DebridSettingsView>('debrid:set', patch));
  };
  service.addEventListener('change', () => void set({ service: service.value }));
  $('debridGetKey').addEventListener('click', () => cmd('debrid:key-page')());

  /** Whether the service takes the key. */
  async function check() {
    if (test.disabled) return;
    test.disabled = true;
    say(`Asking ${service.selectedOptions[0].textContent}…`);
    const { ok, text } = await invoke<{ ok: boolean; text: string }>('debrid:test').catch((err) => ({ ok: false, text: String(err.message ?? err) }));
    say(text, !ok);
    test.disabled = false;
    // The whole row: the answer may take more lines than the button.
    test.closest('.row')!.scrollIntoView({ block: 'nearest' });
  }
  test.addEventListener('click', () => void check());
  key.addEventListener('change', async () => {
    const typed = !!key.value.trim();
    await set({ key: key.value });
    if (typed) await check();
  });

  void invoke<DebridSettingsView>('debrid:settings').then(render);
}
