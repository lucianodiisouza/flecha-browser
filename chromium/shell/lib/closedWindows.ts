/**
 * The windows that closed this session. Chromium sends tabs.onRemoved once per tab of a
 * closing window, and the first of them already forgets the window (background.ts closeWin),
 * so the tabs after it must still learn that they went with one of Flecha's main windows. A
 * window can also close while the shell is still getting to know it (ensureWin awaits the
 * browser), and must not be taken up after that. Chromium doesn't reuse window ids.
 */
export class ClosedWindows {
  private readonly any = new Set<number>();
  private readonly main = new Set<number>();

  /** A window closed; `main` when it was one of Flecha's main windows. */
  add(windowId: number, main: boolean) {
    this.any.add(windowId);
    if (main) this.main.add(windowId);
  }

  has(windowId: number): boolean {
    return this.any.has(windowId);
  }

  /**
   * Whether a removed tab went with one of Flecha's main windows: `open` says the window is
   * still known as one; after the first of its tabs it no longer is.
   */
  wentWithWindow(info: { windowId: number; isWindowClosing: boolean }, open: boolean): boolean {
    return info.isWindowClosing && (open || this.main.has(info.windowId));
  }
}
