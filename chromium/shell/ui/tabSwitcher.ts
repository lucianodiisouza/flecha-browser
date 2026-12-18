/**
 * The tab switcher: the last tabs used, in a panel that stays up while the keys are held, as in
 * Arc and Firefox. The background sends a step for each press of Next or Previous tab and gives
 * this page the keyboard, so that it hears the modifier being let go, which picks the tab.
 */
import type { FlechaApi, TabInfo } from '../../shared/types';

/** A quick press and release changes tab without the panel flashing up. */
const SHOW_DELAY_MS = 120;

interface Helpers {
  h(tag: string, props?: Record<string, unknown>, ...children: Array<Node | string | null | undefined>): HTMLElement;
  favicon(tab: TabInfo): HTMLElement;
  tab(id: string): TabInfo | undefined;
}

const held = (e: KeyboardEvent | MouseEvent) => e.ctrlKey || e.metaKey || e.altKey;

export function setupTabSwitcher(api: FlechaApi, root: HTMLElement, { h, favicon, tab }: Helpers) {
  let ids: string[] = [];
  let index = 0;
  let timer: number | undefined;

  const isOpen = () => ids.length > 0;

  function end(id?: string) {
    if (!isOpen()) return;
    clearTimeout(timer);
    ids = [];
    root.hidden = true;
    root.replaceChildren();
    api.endTabSwitch(id);
  }
  const pick = () => end(ids[index]);

  function select(i: number) {
    index = (i + ids.length) % ids.length;
    [...(root.firstElementChild?.children ?? [])].forEach((card, n) => card.setAttribute('aria-selected', String(n === index)));
  }

  function show() {
    const cards = ids.map((id) => {
      const info = tab(id);
      return h(
        'button',
        { class: 'switcher-card', role: 'option', tabindex: '-1', dataset: { id }, onpointerup: () => end(id) },
        h('span', { class: 'switcher-preview' }, info && favicon(info)),
        h('span', { class: 'switcher-title' }, info && favicon(info), h('span', {}, info?.customTitle ?? info?.title ?? '')),
      );
    });
    root.replaceChildren(h('div', { class: 'switcher-box', role: 'listbox', 'aria-label': 'Recent tabs' }, ...cards));
    select(index);
    root.hidden = false;
    api.showTabSwitch();
    void api.tabPreviews(ids).then((pictures) => {
      for (const card of cards) {
        const src = pictures[card.dataset.id!];
        if (src) card.querySelector('.switcher-preview')!.replaceChildren(h('img', { src, alt: '', draggable: 'false' }));
      }
    });
  }

  api.onTabSwitch((recent, step) => {
    if (isOpen()) return select(index + step);
    ids = recent;
    index = (step + ids.length) % ids.length;
    timer = window.setTimeout(show, SHOW_DELAY_MS);
  });

  window.addEventListener('keyup', (e) => isOpen() && !held(e) && pick(), true);
  window.addEventListener(
    'keydown',
    (e) => {
      if (!isOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') end();
      else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') select(index + 1);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') select(index - 1);
      // Let go before this page had the keyboard, so nothing said so.
      else if (e.key === 'Enter' || !held(e)) pick();
    },
    true,
  );
  // The same, told by the mouse. Chromium also sends moves of its own, with no movement.
  window.addEventListener('pointermove', (e) => isOpen() && (e.movementX || e.movementY) && !held(e) && pick(), true);
  // On release, or the rest of the click takes the keyboard back from the page. Not on click:
  // macOS makes a Control-click a right click.
  root.addEventListener('pointerup', (e) => e.target === root && end());
  root.addEventListener('mousedown', (e) => e.preventDefault());
  window.addEventListener('blur', () => end());
}
