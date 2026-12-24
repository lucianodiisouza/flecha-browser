/**
 * Saving a site: what runs in the pages it opens (chrome.scripting, in Flecha's own world, so a
 * page can't tell or interfere). Each function goes there by its source and can use nothing from
 * outside itself. The tab is the copy's own and nobody looks at it, so the page may be changed.
 */

/** Goes down the page once, as a reader would: pictures and sections that wait to be seen come. */
export async function wakePage(): Promise<void> {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const page = document.scrollingElement ?? document.documentElement;
  // Forty screens: an endless feed keeps growing.
  for (let step = 0, y = 0; step < 40 && y < page.scrollHeight; step++, y += innerHeight * 0.9) {
    scrollTo({ top: y, behavior: 'instant' });
    await wait(80);
  }
  scrollTo({ top: 0, behavior: 'instant' });
  const late = [...document.images].filter((image) => !image.complete);
  await Promise.race([Promise.all(late.map((image) => new Promise((done) => ((image.onload = done), (image.onerror = done))))), wait(4000)]);
}

export interface Capture {
  url: string;
  base: string;
  title: string;
  html: string;
  /** Its frames, by the number put on each, with the address it was given. */
  frames: Array<{ number: number; src: string }>;
  text: number;
  password: boolean;
  captcha: boolean;
}

/** Writes into the HTML what only the live page knows, and answers with it. */
export function capturePage(): Capture | undefined {
  if (!document.documentElement) return undefined;
  // A copy has no scripts to take a cookie banner's answer, or to let go of the page it held still.
  const banners = '#onetrust-consent-sdk, #didomi-host, #CybotCookiebotDialog, #CybotCookiebotDialogBodyUnderlay, #usercentrics-root, #usercentrics-cmp-ui, [id^="sp_message_container"], #qc-cmp2-container, #truste-consent-track, .truste_overlay, .truste_box_overlay, #axeptio_overlay, #tarteaucitronRoot, #cmplz-cookiebanner-container, .cky-consent-container, .cky-overlay, #iubenda-cs-banner, .osano-cm-window, .cc-window, #cookie-law-info-bar';
  for (const banner of document.querySelectorAll(banners)) banner.remove();
  for (const el of [document.documentElement, document.body]) {
    if (!el || document.documentElement.scrollHeight <= innerHeight + 50) continue;
    const { overflowY, position } = getComputedStyle(el);
    if (/hidden|clip/.test(overflowY)) el.style.setProperty('overflow-y', 'auto', 'important');
    if (position === 'fixed') el.style.setProperty('position', 'static', 'important');
  }
  const shadows: ShadowRoot[] = [];
  const all: Element[] = [];
  const styles: Array<[Document | ShadowRoot, CSSStyleSheet]> = [];
  const walk = (root: Document | ShadowRoot) => {
    for (const sheet of root.adoptedStyleSheets) styles.push([root, sheet]);
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      const inner = el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null;
      if (inner) shadows.push(inner), walk(inner);
    }
  };
  walk(document);

  const rules = (sheet: CSSStyleSheet) => {
    try {
      return [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
    } catch {
      return '';
    }
  };
  /** A picture of something drawn, as a data: address; nothing when the page may not read it back. */
  const draw = (source: CanvasImageSource, width: number, height: number): string | undefined => {
    if (!width || !height || width * height > 32e6) return undefined;
    try {
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      canvas.getContext('2d')!.drawImage(source, 0, 0, width, height);
      return canvas.toDataURL('image/webp', 0.9);
    } catch {
      return undefined;
    }
  };
  const seen = (el: Element, least = 1) => {
    const box = el.getBoundingClientRect();
    return box.width >= least && box.height >= least && getComputedStyle(el).visibility !== 'hidden';
  };

  // Styles that scripts wrote straight into the browser, which the HTML doesn't show.
  for (const el of all) {
    if (!(el instanceof HTMLStyleElement) || !el.sheet) continue;
    const written = new CSSStyleSheet();
    written.replaceSync(el.textContent ?? '');
    if (written.cssRules.length < el.sheet.cssRules.length && !/@import/.test(el.textContent ?? '')) el.textContent = rules(el.sheet);
  }
  for (const [root, sheet] of styles) {
    const style = document.createElement('style');
    style.textContent = rules(sheet);
    (root instanceof Document ? (root.head ?? root.documentElement) : root).append(style);
  }

  const frames: Capture['frames'] = [];
  let captcha = false;
  let password = false;
  for (const el of all) {
    if (el instanceof HTMLImageElement) {
      if (/^https?:/.test(el.currentSrc)) el.setAttribute('data-flecha-src', el.currentSrc);
      else if (el.currentSrc.startsWith('blob:')) {
        el.removeAttribute('srcset');
        el.src = draw(el, el.naturalWidth, el.naturalHeight) ?? '';
      }
    } else if (el instanceof HTMLCanvasElement) {
      const picture = seen(el) && draw(el, el.width, el.height);
      if (!picture) continue;
      const image = document.createElement('img');
      for (const { name, value } of [...el.attributes]) if (/^(id|class|style|title|aria-label)$/.test(name)) image.setAttribute(name, value);
      image.width = el.clientWidth;
      image.height = el.clientHeight;
      image.src = picture;
      el.replaceWith(image);
    } else if (el instanceof HTMLMediaElement) {
      if (el.mediaKeys) el.setAttribute('data-flecha-why', 'protected');
      if (/^https?:/.test(el.currentSrc)) el.setAttribute('data-flecha-src', el.currentSrc);
      if (el instanceof HTMLVideoElement && !el.poster && el.readyState >= 2) {
        const poster = draw(el, el.videoWidth, el.videoHeight);
        if (poster) el.poster = poster;
      }
    } else if (el instanceof HTMLIFrameElement || el instanceof HTMLFrameElement) {
      const src = el.src;
      if (/hcaptcha\.com|recaptcha\/(api2|enterprise)\/bframe|challenges\.cloudflare\.com|captcha-delivery\.com|arkoselabs\.com|funcaptcha\.com/.test(src) && seen(el, 40)) captcha = true;
      // Counters and message boxes between scripts: nothing to see.
      if (el instanceof HTMLIFrameElement && !seen(el, 20)) {
        el.remove();
        continue;
      }
      el.setAttribute('data-flecha-frame', String(frames.length));
      frames.push({ number: frames.length, src });
    } else if (el instanceof HTMLInputElement && el.type === 'password') password ||= seen(el);
  }

  const outer = (document.documentElement.cloneNode(false) as Element).outerHTML;
  const end = outer.lastIndexOf('</');
  const doctype = document.doctype ? new XMLSerializer().serializeToString(document.doctype) : '';
  return {
    url: location.href,
    base: document.baseURI,
    title: document.title,
    html: doctype + outer.slice(0, end) + document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots: shadows }) + outer.slice(end),
    frames,
    text: document.body?.innerText?.length ?? 0,
    password,
    captcha,
  };
}

/** The addresses a page links to, for the window's first count of pages. */
export function linksOf(): Array<{ url: string; text: string }> {
  return [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].slice(0, 5000).map((a) => ({ url: a.href, text: a.textContent?.trim().slice(0, 80) ?? '' }));
}
