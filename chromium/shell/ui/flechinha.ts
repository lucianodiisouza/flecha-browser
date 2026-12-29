import { t, tMessage } from '../../shared/i18n';
import { ICONS, type IconName } from './icons.js';
import type { FlechinhaApi, FlechinhaState } from '../../shared/types';
import { wearGlass } from './glass';
import { IS_WINDOWS, displayKeys, primaryModifier, showKeys } from '../lib/shortcuts';
import { KEY_TIPS } from '../lib/signInForms';
import { readableHost, readableUrl } from '../../shared/unicode.ts';
import { addressField } from './addressField.js';

declare global {
  interface Window {
    flechinha: FlechinhaApi;
  }
}

const api = window.flechinha;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const address = $('address');
const show = $<HTMLButtonElement>('address-show');
const form = $<HTMLFormElement>('address-edit');
const input = $<HTMLInputElement>('address-input');
const back = $<HTMLButtonElement>('back');
const forward = $<HTMLButtonElement>('forward');
const reload = $<HTMLButtonElement>('reload');
const copy = $<HTMLButtonElement>('copy');
const password = $<HTMLButtonElement>('password');
const openInFlecha = $<HTMLButtonElement>('open-in-flecha');

back.title = `${t('Back')}  ${displayKeys('CmdOrCtrl+[')}`;
forward.title = `${t('Forward')}  ${displayKeys('CmdOrCtrl+]')}`;
copy.title = `${t('Copy link')}  ${displayKeys('CmdOrCtrl+Shift+C')}`;
showKeys();
document.documentElement.classList.toggle('windows', IS_WINDOWS);

let state: FlechinhaState | undefined;
let editing = false;
const typed = addressField(input);

function icon(name: IconName) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

for (const el of document.querySelectorAll<HTMLElement>('i[data-icon]')) el.replaceWith(icon(el.dataset.icon as IconName));

/** What the address shows: the site, quieter for the URL schemes people don't type. */
function siteOf(url: string) {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return readableHost(u.host.replace(/^www\./, ''));
    if (u.protocol === 'file:') return decodeURIComponent(u.pathname.split('/').pop() || t('File'));
    return u.protocol.replace(/:$/, '');
  } catch {
    return url;
  }
}

/** An icon that didn't load: some sites (WhatsApp) let no other page show theirs. */
let failedIcon: string | undefined;

function siteIcon(s: FlechinhaState) {
  const wrap = $('site-icon');
  const insecure = s.url.startsWith('http:') && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(s.url);
  wrap.classList.toggle('insecure', insecure);
  if (insecure || !s.favicon) return wrap.replaceChildren(icon(insecure ? 'unlocked' : 'globe'));
  const img = document.createElement('img');
  const failed = s.favicon === failedIcon;
  // The browser's own copy of the icon is one the site can't withhold.
  img.src = failed ? chrome.runtime.getURL(`/_favicon/?size=32&pageUrl=${encodeURIComponent(s.url)}`) : s.favicon;
  img.draggable = false;
  img.onerror = () => {
    if (failed) return wrap.replaceChildren(icon('globe'));
    failedIcon = s.favicon;
    // Unless the page has moved on since.
    if (img.isConnected) siteIcon(s);
  };
  wrap.replaceChildren(img);
}

function render(s: FlechinhaState) {
  const moved = state?.url !== s.url;
  state = s;
  document.documentElement.style.setProperty('--tint', s.tint);
  wearGlass(s, s.tint);
  const empty = !s.url;
  document.body.classList.toggle('is-empty', empty);
  $('empty').hidden = !empty;
  $('empty-hint').textContent = t('Type an address, or anything to search {engine}.', { engine: s.searchEngineName });

  back.disabled = !s.canGoBack;
  forward.disabled = !s.canGoForward;
  reload.disabled = empty;
  reload.replaceChildren(icon(s.loading ? 'close' : 'reload'));
  reload.title = s.loading ? t('Stop') : `${t('Reload')}  ${displayKeys('CmdOrCtrl+R')}`;
  copy.disabled = empty;
  // A sign-in or sign-up form on the page brings the key, as in the sidebar.
  password.hidden = !s.signIn;
  password.title = s.signIn ? KEY_TIPS[s.signIn] : '';
  openInFlecha.disabled = empty;
  const space = `${s.space.emoji ? s.space.emoji + ' ' : ''}${s.space.name}`;
  openInFlecha.title = `${t('Move this page to {space} as a tab', { space })}  ${displayKeys('CmdOrCtrl+O')}`;

  address.classList.toggle('loading', s.loading);
  $('host').textContent = siteOf(s.url);
  const title = s.title && s.title !== s.url ? s.title : '';
  $('page-title').textContent = title;
  show.title = `${readableUrl(s.url)}\n${t('Edit address')}  ${displayKeys('CmdOrCtrl+L')}`;
  siteIcon(s);

  if (empty && !editing) startEditing();
  // The page went somewhere on its own (a link clicked in it, a site picked on the empty
  // page): the open field gives way to the new address, unless something was typed in it.
  else if (!empty && moved && editing && typed.untouched()) stopEditing();
  document.title = title || siteOf(s.url) || 'Flechinha';
}

function startEditing() {
  editing = true;
  address.classList.remove('flashing');
  address.classList.add('editing');
  show.hidden = true;
  form.hidden = false;
  typed.show(state?.url ?? '');
  input.focus();
  input.select();
}

function stopEditing() {
  // An empty Flechinha has nothing to show instead of the field.
  if (!state?.url) return;
  editing = false;
  address.classList.remove('editing');
  show.hidden = false;
  form.hidden = true;
}

show.addEventListener('click', startEditing);
// The address also moves the window (see flechinha.css), where a click on a drag area can
// still reach it.
if (typeof chrome.flechaPrivate?.setDragAreasClickable === 'function') {
  void chrome.flechaPrivate.setDragAreasClickable(true).then(
    () => document.documentElement.classList.add('drag-address'),
    () => undefined,
  );
}
input.addEventListener('blur', stopEditing);
// A click in the page takes the keys from this toolbar without the field always hearing of it.
window.addEventListener('blur', stopEditing);
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = typed.value();
  if (!text) return;
  api.navigate(text);
  editing = false;
  address.classList.remove('editing');
  show.hidden = false;
  form.hidden = true;
});

back.onclick = () => api.back();
forward.onclick = () => api.forward();
reload.onclick = () => (state?.loading ? api.stop() : api.reload());
copy.onclick = () => api.copyLink();
password.onclick = () => api.signIn();
openInFlecha.onclick = () => api.openInFlecha();

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (editing && state?.url) return input.blur();
    api.close();
  } else if (primaryModifier(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    if (state?.url) api.openInFlecha();
  }
});

let flashTimer: number | undefined;
api.onFlash((message) => {
  address.dataset.flash = tMessage(message);
  address.classList.add('flashing');
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => address.classList.remove('flashing'), 1400);
});

api.onEditAddress(startEditing);
api.onState(render);
api.ready();
