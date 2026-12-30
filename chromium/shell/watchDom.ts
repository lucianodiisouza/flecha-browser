/** Building the Watch page's elements. Text only ever goes in as text: most of it comes from add-ons. */
import { ICONS, type IconName } from './ui/icons';

type Props = Record<string, string | number | boolean | undefined | ((event: any) => void)>;
type Child = Node | string | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props, ...children: Child[]): HTMLElementTagNameMap[K];
export function h(tag: string, props?: Props, ...children: Child[]): HTMLElement;
export function h(tag: string, props: Props = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else el.setAttribute(key, value === true && !key.startsWith('aria-') ? '' : String(value));
  }
  el.append(...children.filter((c) => c !== undefined && c !== false));
  return el;
}

export function icon(name: IconName, slot?: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  if (slot) svg.setAttribute('slot', slot);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/** A picture from an add-on: loaded when it comes near, and out of the way if it doesn't load. */
export function picture(url: string | undefined, eager = false): HTMLImageElement | undefined {
  if (!url) return undefined;
  const img = h('img', { alt: '', decoding: 'async', loading: eager ? 'eager' : 'lazy', referrerpolicy: 'no-referrer', draggable: 'false' });
  img.onload = () => img.classList.add('loaded');
  img.onerror = () => img.remove();
  img.src = url;
  return img;
}
