/**
 * The window "Save This Site…" opens: how far the copy goes, how many pages at most, and whether
 * videos come along. The counts are what the page in front links to; the downloads panel has the
 * real ones, which grow as the copy finds more.
 */
import type { CopyScope } from '../shared/siteCopy';
import { cmd, invoke } from './client';
import type { SiteLook } from './siteCopy';
import { overWindow } from './windowUi';

const PAGES = [20, 100, 500, 2000];
const SIZES: Array<[number, string]> = [[50, '50 MB'], [200, '200 MB'], [500, '500 MB'], [2000, '2 GB']];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

export async function saveSiteDialog() {
  const look = await invoke<SiteLook | undefined>('siteCopy:look');
  if (look) await overWindow('dialog', () => ask(look));
}

function ask(look: SiteLook): Promise<void> {
  window.dispatchEvent(new CustomEvent('shell-menu-open'));
  return new Promise((resolve) => {
    const host = new URL(look.url).host.replace(/^www\./, '');
    const atLeast = (n: number) => (n > 1 ? `${n} pages or more` : '1 page or more');
    const scopes: Array<[CopyScope, string, string]> = [
      ['links', 'This page and the pages it links to', n(look.found.links + 1)],
      // For a page at the top of a site, its section is the site.
      ...(look.section === '/' ? [] : [['section', `This section, ${host}${readable(look.section)}`, atLeast(look.found.section + 1)] as [CopyScope, string, string]]),
      ['site', 'The whole site', atLeast(look.found.site + 1)],
    ];
    const radios = scopes.map(([scope, label, found], i) =>
      el('label', { className: 'copy-choice' }, el('input', { type: 'radio', name: 'copy-scope', value: scope, checked: i === 0 }), el('span', {}, el('span', {}, label), el('small', {}, found))),
    );
    const pages = el('select', { id: 'copy-pages' }, ...PAGES.map((n) => el('option', { value: String(n), textContent: `${n} pages`, selected: n === 100 })));
    const videos = el('input', { type: 'checkbox', id: 'copy-videos', className: 'switch', checked: true });
    const size = el('select', { id: 'copy-size' }, ...SIZES.map(([mb, label]) => el('option', { value: String(mb), textContent: label, selected: mb === 500 })));
    videos.addEventListener('change', () => (size.disabled = !videos.checked));

    const row = (text: string, hint: string, control: HTMLElement) =>
      el('label', { className: 'copy-row' }, el('span', {}, el('span', {}, text), ...(hint ? [el('small', {}, hint)] : [])), control);
    const cancel = el('button', { type: 'button', className: 'button', textContent: 'Cancel' });
    const save = el('button', { type: 'submit', className: 'button primary', textContent: 'Save' });
    const form = el(
      'form',
      { method: 'dialog' },
      el('strong', {}, `Save ${host}`),
      el('p', {}, 'A copy in Downloads that opens and browses offline, 10 GB at most. Flecha opens each page signed in as you are, so choose no more of the site than you need.'),
      el('div', { className: 'copy-choices' }, ...radios),
      row('At most', '', pages),
      row('Videos and big files', 'Without this, only files under 10 MB', videos),
      row('Each up to', '', size),
      el('div', { className: 'shell-dialog-buttons' }, cancel, save),
    );
    const dialog = el('dialog', { className: 'shell-dialog copy-dialog' }, form);
    cancel.addEventListener('click', () => dialog.close());
    form.addEventListener('submit', () => {
      const scope = form.querySelector<HTMLInputElement>('input[name="copy-scope"]:checked')?.value;
      cmd('saveSite')({ scope, maxPages: Number(pages.value), big: videos.checked, maxFileMB: Number(size.value) });
    });
    // Esc cancels, and so does a click outside.
    dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
    dialog.addEventListener('close', () => {
      dialog.remove();
      window.dispatchEvent(new CustomEvent('shell-menu-close'));
      resolve();
    });
    document.body.append(dialog);
    dialog.showModal();
    save.focus();
  });
}

/** `/caf%C3%A9/` as the address bar would show it. */
const readable = (path: string) => {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
};

const n = (pages: number) => (pages === 1 ? '1 page' : `${pages} pages`);
