/**
 * The subtitles over a player, in the page: two lines in a box of their own (a closed shadow root
 * the page's styles don't reach), in the browser's top layer, so they are over the video in full
 * screen too. They can be dragged, and pointing at them shows their size buttons and Stop.
 */
import type { SubtitleSize } from '../../shared/subtitles';

const SIZES: SubtitleSize[] = ['small', 'medium', 'large', 'huge'];
const SCALE: Record<SubtitleSize, number> = { small: 0.8, medium: 1, large: 1.3, huge: 1.7 };

const CSS = `
:host { all: initial; }
.box {
  position: relative; box-sizing: border-box; max-width: var(--room); padding: 0.24em 0.62em 0.32em; border-radius: 0.36em;
  background: rgb(12 12 14 / 0.84); color: #fff; font: 600 var(--size)/1.34 system-ui, sans-serif; text-align: center;
  white-space: pre-wrap; text-wrap: balance; cursor: grab; pointer-events: auto; user-select: none; touch-action: none;
}
.box.rolling { width: min(var(--room), calc(var(--size) * 23)); text-align: start; text-wrap: wrap; }
.box.dragging { cursor: grabbing; }
.line { display: block; min-height: 1.34em; }
.mark {
  display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 99px; background: rgb(12 12 14 / 0.84);
  color: #fff; font: 500 12px/1.2 system-ui, sans-serif; pointer-events: auto; cursor: grab; user-select: none; touch-action: none;
}
.dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: #ff5a52; }
.bar {
  position: absolute; left: 50%; bottom: 100%; display: flex; align-items: center; gap: 2px; padding: 3px; translate: -50% -4px;
  border-radius: 9px; background: rgb(12 12 14 / 0.92); opacity: 0; transition: opacity 0.12s; font-size: 12px;
}
.bar::after { content: ''; position: absolute; inset: 100% 0 auto; height: 6px; }
:is(.box, .mark):is(:hover, .dragging) .bar, .bar:focus-within { opacity: 1; }
.mark { position: relative; }
button {
  all: unset; box-sizing: border-box; display: grid; place-items: center; min-width: 28px; height: 24px; padding: 0 6px; border-radius: 6px;
  color: #fff; font: 600 13px/1 system-ui, sans-serif; cursor: default;
}
button:hover { background: rgb(255 255 255 / 0.18); }
button:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
button:disabled { opacity: 0.35; }
[hidden] { display: none !important; }
@media (prefers-reduced-motion: reduce) { .bar { transition: none; } }
`;

export interface OverlayHooks {
  resized(size: SubtitleSize): void;
  stop(): void;
}

export class Overlay {
  private media: () => HTMLMediaElement | undefined;
  private hooks: OverlayHooks;
  private size: SubtitleSize;
  private doc!: Document;
  private host!: HTMLElement;
  private box!: HTMLElement;
  private mark!: HTMLElement;
  private bars: Array<{ smaller: HTMLButtonElement; larger: HTMLButtonElement }> = [];
  /** The bottom middle of the text, as shares of the player's width and height. */
  private spot = { x: 0.5, y: 0.9 };
  private lines: string[] = [];
  private rolling = false;
  private live: boolean;
  private timer: ReturnType<typeof setInterval>;
  private gone = new AbortController();

  /** `live`: a mark stays while nothing is being said, since the sound is being listened to. */
  constructor(media: () => HTMLMediaElement | undefined, size: SubtitleSize, live: boolean, hooks: OverlayHooks) {
    this.media = media;
    this.size = size;
    this.live = live;
    this.hooks = hooks;
    this.mount(media()?.ownerDocument ?? document);
    // Players move without telling anyone (a page that scrolls, a layout that settles).
    this.timer = setInterval(() => this.place(), 250);
  }

  private mount(doc: Document) {
    this.doc = doc;
    this.host?.remove();
    this.host = doc.createElement('div');
    this.host.setAttribute('popover', 'manual');
    const style: Record<string, string> = {
      all: 'initial', position: 'fixed', inset: 'auto', margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'visible',
      width: 'max-content', height: 'auto', 'pointer-events': 'none', 'z-index': '2147483647',
    };
    for (const [name, value] of Object.entries(style)) this.host.style.setProperty(name, value, 'important');
    const root = this.host.attachShadow({ mode: 'closed' });
    // Not a <style>: a page's Content-Security-Policy may refuse those.
    const sheet = new (doc.defaultView ?? window).CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
    this.box = doc.createElement('div');
    this.box.className = 'box';
    this.box.dir = 'auto';
    this.mark = doc.createElement('div');
    this.mark.className = 'mark';
    const dot = doc.createElement('span');
    dot.className = 'dot';
    this.mark.append(dot, doc.createElement('span'));
    this.bars = [];
    this.box.append(doc.createElement('span'), this.bar());
    this.mark.append(this.bar());
    root.append(this.box, this.mark);
    for (const el of [this.box, this.mark]) this.draggable(el);
    this.gone.abort();
    this.gone = new AbortController();
    const { signal } = this.gone;
    // What enters the top layer last is on top: once in full screen, the subtitles again.
    doc.addEventListener('fullscreenchange', () => this.raise(), { signal });
    doc.defaultView?.addEventListener('resize', () => this.place(), { signal });
    doc.addEventListener('scroll', () => this.place(), { signal, capture: true, passive: true });
    this.draw();
    this.raise();
  }

  private bar() {
    const bar = this.doc.createElement('div');
    bar.className = 'bar';
    const button = (text: string, label: string, run: () => void) => {
      const b = this.doc.createElement('button');
      b.textContent = text;
      b.title = label;
      b.setAttribute('aria-label', label);
      // Only a person's click: the page's scripts can't press these.
      b.addEventListener('click', (e) => (e.stopPropagation(), e.isTrusted && run()));
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      bar.append(b);
      return b;
    };
    const step = (by: number) => {
      this.resize(SIZES[Math.max(0, Math.min(SIZES.length - 1, SIZES.indexOf(this.size) + by))]);
      this.hooks.resized(this.size);
    };
    this.bars.push({ smaller: button('A−', 'Smaller subtitles', () => step(-1)), larger: button('A+', 'Larger subtitles', () => step(1)) });
    button('✕', this.live ? 'Stop subtitles' : 'Hide subtitles', () => this.hooks.stop());
    return bar;
  }

  private draggable(el: HTMLElement) {
    el.addEventListener('pointerdown', (e) => {
      if (!e.isTrusted || e.button) return;
      e.preventDefault();
      const area = this.area();
      const from = { x: e.clientX, y: e.clientY, spot: this.spot };
      el.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
      const move = (m: PointerEvent) => {
        this.spot = {
          x: Math.max(0.02, Math.min(0.98, from.spot.x + (m.clientX - from.x) / area.width)),
          y: Math.max(0.08, Math.min(1, from.spot.y + (m.clientY - from.y) / area.height)),
        };
        this.place();
      };
      const end = () => {
        el.classList.remove('dragging');
        el.removeEventListener('pointermove', move);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end, { once: true });
      el.addEventListener('pointercancel', end, { once: true });
    });
    // The player under it would pause, or leave full screen.
    for (const type of ['click', 'dblclick', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'keydown', 'keyup']) el.addEventListener(type, (e) => e.stopPropagation());
  }

  /** The player on screen, or the window when there is none to see; `most`: the largest the text gets there, in px. */
  private area(): { left: number; top: number; width: number; height: number; most: number } {
    const view = this.doc.defaultView ?? window;
    const window_ = { left: 0, top: 0, width: view.innerWidth, height: view.innerHeight, most: 24 };
    const media = this.media();
    if (!media || media.localName !== 'video') return window_;
    const { left, top, width, height } = media.getBoundingClientRect();
    if (width < 160 || height < 90 || top > view.innerHeight - 40 || top + height < 40) return window_;
    return { left, top, width, height, most: 56 };
  }

  private place() {
    const doc = this.media()?.ownerDocument;
    // Moved to a picture-in-picture window of the page's own, or back.
    if (doc && doc !== this.doc && doc.defaultView) return this.mount(doc);
    if (!this.host.isConnected) return this.raise();
    const area = this.area();
    const view = this.doc.defaultView ?? window;
    const size = Math.max(14, Math.min(area.most, area.height * 0.048, area.width * 0.034)) * SCALE[this.size];
    this.host.style.setProperty('--size', `${size.toFixed(1)}px`);
    this.host.style.setProperty('--room', `${Math.round(area.width * 0.94)}px`);
    const { offsetWidth: width, offsetHeight: height } = this.host;
    const left = Math.max(4, Math.min(view.innerWidth - width - 4, area.left + area.width * this.spot.x - width / 2));
    const top = Math.max(4, Math.min(view.innerHeight - height - 4, area.top + area.height * this.spot.y - height));
    this.host.style.setProperty('left', `${Math.round(left)}px`, 'important');
    this.host.style.setProperty('top', `${Math.round(top)}px`, 'important');
  }

  /**
   * In full screen the subtitles go inside the player: Chromium lets nobody click outside of it.
   * A bare <video> can have nothing inside: over that one they are seen, but can't be moved.
   */
  private fullScreen(): Element | undefined {
    let found: Element | undefined;
    for (let next = this.doc.fullscreenElement; next; ) {
      found = next;
      next = (chrome.dom.openOrClosedShadowRoot(next as HTMLElement) as ShadowRoot | null)?.fullscreenElement ?? null;
    }
    return found && !/^(video|audio|iframe|canvas|img|svg)$/.test(found.localName) ? found : undefined;
  }

  private raise() {
    const page = this.doc.body ?? this.doc.documentElement;
    const put = (home: Element) => {
      if (this.host.parentElement !== home) home.append(this.host);
      if (this.host.matches(':popover-open')) this.host.hidePopover();
      this.host.showPopover();
    };
    try {
      put(this.fullScreen() ?? page);
      // A player made of web components may leave out what it doesn't know.
      if (!this.host.getClientRects().length) put(page);
    } catch {
      // A document on its way out.
    }
    if (this.host.isConnected) this.place();
  }

  resize(size: SubtitleSize) {
    this.size = size;
    this.draw();
  }

  /** `rolling`: text that grows as it's said, which reads better from one edge than from the middle. */
  show(lines: string[], rolling = false) {
    if (lines.join('\n') === this.lines.join('\n') && rolling === this.rolling) return;
    this.lines = lines;
    this.rolling = rolling;
    this.draw();
  }

  /** What the mark says while there is no text: "Listening…" at first, then only its dot. */
  note(text: string) {
    this.mark.children[1].textContent = text;
    this.place();
  }

  private draw() {
    const text = this.box.firstElementChild!;
    text.replaceChildren(
      ...this.lines.map((line) => {
        const el = this.doc.createElement('span');
        el.className = 'line';
        el.textContent = line;
        return el;
      }),
    );
    this.box.hidden = !this.lines.length;
    this.box.classList.toggle('rolling', this.rolling);
    this.mark.hidden = !this.live || !!this.lines.length;
    for (const { smaller, larger } of this.bars) {
      smaller.disabled = this.size === SIZES[0];
      larger.disabled = this.size === SIZES.at(-1);
    }
    this.place();
  }

  remove() {
    clearInterval(this.timer);
    this.gone.abort();
    this.host.remove();
  }
}
