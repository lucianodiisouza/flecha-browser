/** Which windows' frame pages (window.html) lost touch with the background, from Chromium's list of pages. */

export interface FramePage {
  targetId: string;
  windowId: number;
}

/**
 * The frame pages among `targets` whose window is in `windows` and not in `connected`. One that
 * is here may still be fine: just opened, or about to connect again.
 */
export function silentFramePages(
  targets: ReadonlyArray<{ id: string; url: string }>,
  origin: string,
  windows: ReadonlySet<number>,
  connected: ReadonlySet<number>,
): FramePage[] {
  return targets.flatMap(({ id, url }) => {
    if (!url.startsWith(`${origin}/window.html?`)) return [];
    const windowId = Number(new URL(url).searchParams.get('window') || NaN);
    return windows.has(windowId) && !connected.has(windowId) ? [{ targetId: id, windowId }] : [];
  });
}
