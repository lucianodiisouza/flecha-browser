/**
 * The main windows as they were when Flecha was last open, for a new session to open them
 * again: each one's view of the Store, its place on screen and what the browser needs to put
 * it back on its desktop (chrome.flechaPrivate.getWindowRestoration, patch 0064).
 */
import type { WindowView } from '../../shared/types';

export interface WindowPlace {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SavedWindow {
  view: WindowView;
  /** Where it was while it was neither minimized nor in full screen. */
  bounds?: WindowPlace;
  /** Opaque, from the browser; it holds the window's desktop. */
  restoration?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function place(value: unknown): WindowPlace | undefined {
  if (!isRecord(value)) return undefined;
  const { left, top, width, height } = value;
  if (![left, top, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
  if ((width as number) < 1 || (height as number) < 1) return undefined;
  return { left: left as number, top: top as number, width: width as number, height: height as number };
}

/** What storage holds, as saved windows, the one last in front first; anything else is dropped. */
export function parseSavedWindows(raw: unknown): SavedWindow[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): SavedWindow[] => {
    if (!isRecord(entry) || !isRecord(entry.view)) return [];
    const view = entry.view;
    if (typeof view.activeSpaceId !== 'string' || !isRecord(view.activeTabs)) return [];
    const bounds = place(entry.bounds);
    return [
      {
        view: {
          activeSpaceId: view.activeSpaceId,
          activeTabs: view.activeTabs as WindowView['activeTabs'],
          recent: isRecord(view.recent) ? (view.recent as WindowView['recent']) : {},
          sidebarVisible: view.sidebarVisible !== false,
          ...(view.inheritsHistory ? { inheritsHistory: true } : {}),
        },
        ...(bounds ? { bounds } : {}),
        ...(typeof entry.restoration === 'string' && entry.restoration ? { restoration: entry.restoration } : {}),
      },
    ];
  });
}

/**
 * The order to open them in: the window last in front comes last and takes the focus, so the
 * session begins on its desktop; the others open behind it, without coming to the front.
 */
export function reopenOrder(saved: SavedWindow[]): Array<{ window: SavedWindow; focused: boolean }> {
  return saved.map((window, i) => ({ window, focused: i === 0 })).reverse();
}
