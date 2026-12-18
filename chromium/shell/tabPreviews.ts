/**
 * Small pictures of the pages you have looked at, for the tab switcher (ui/tabSwitcher.ts).
 *
 * Chromium only draws the tab on screen, so a page's picture is taken while it shows, once it
 * has been still for a moment. They stay in memory: a picture of a page never goes to disk,
 * and a tab without one (the background restarted, say) shows its icon instead.
 */
const WIDTH = 320;
const HEIGHT = 200;
const SETTLE_MS = 600;

export interface TabPreviewsContext {
  /** Whether pictures are wanted at all. */
  enabled(): boolean;
  /** The tab a window shows: Flecha's id and Chromium's. */
  showing(windowId: number): { id: string; chromeId: number } | undefined;
  exists(id: string): boolean;
}

export class TabPreviews {
  private pictures = new Map<string, string>();
  private timers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(private ctx: TabPreviewsContext) {}

  /** A window shows another tab, or its page finished loading. */
  takeSoon(windowId: number) {
    if (!this.ctx.enabled()) return this.pictures.clear();
    clearTimeout(this.timers.get(windowId));
    this.timers.set(windowId, setTimeout(() => {
      this.timers.delete(windowId);
      // Pages Chromium won't capture, a minimized window, a tab that just closed: no picture.
      this.take(windowId).catch(() => undefined);
    }, SETTLE_MS));
  }

  of(ids: string[]): Record<string, string> {
    return Object.fromEntries(ids.flatMap((id) => (this.pictures.has(id) ? [[id, this.pictures.get(id)!]] : [])));
  }

  private async take(windowId: number) {
    const before = this.ctx.showing(windowId);
    const isShowing = async () => {
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      return !!before && tab?.id === before.chromeId && this.ctx.showing(windowId)?.id === before.id;
    };
    if (!before || !(await isShowing())) return;
    const shot = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 80 });
    // Another tab came up meanwhile: the picture may be of either.
    if (!(await isShowing())) return;
    const picture = await shrink(shot);
    for (const id of this.pictures.keys()) if (!this.ctx.exists(id)) this.pictures.delete(id);
    this.pictures.set(before.id, picture);
  }
}

/** The top of the page at the size of a card, as a data: URL. */
async function shrink(url: string) {
  const image = await createImageBitmap(await (await fetch(url)).blob());
  const scale = Math.max(WIDTH / image.width, HEIGHT / image.height);
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, (WIDTH - image.width * scale) / 2, 0, image.width * scale, image.height * scale);
  image.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
  return `data:image/jpeg;base64,${btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())))}`;
}
