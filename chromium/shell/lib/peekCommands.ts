/**
 * Keyboard shortcuts while a Peek is open. A Peek's page is in front but isn't a tab, so a
 * shortcut about "this page" must not reach the tab behind it. Each one is the Peek's
 * ('page': the browser runs it there, chrome.flechaPrivate.peekCommand), the shell's own
 * with the Peek's address ('link'), closes the Peek ('close': Close tab closes what is in
 * front), or does nothing ('none': it is about a tab, such as pinning). Any other shortcut is
 * the window's and runs as always (Summarize page looks for a Peek itself: features.ts, openAi).
 */
const PAGE = ['reload', 'hardReload', 'back', 'forward', 'zoomIn', 'zoomOut', 'actualSize', 'devTools'] as const;
const LINK = ['copyLink', 'copyMarkdown'] as const;
const NONE = ['find', 'pinTab', 'duplicateTab', 'muteTab', 'screenshot', 'viewSource', 'responsive', 'nextEnvironment', 'editBoost'] as const;

export type PeekPageCommand = (typeof PAGE)[number];
export type PeekLinkCommand = (typeof LINK)[number];
export type PeekShortcut =
  | { kind: 'page'; command: PeekPageCommand }
  | { kind: 'link'; command: PeekLinkCommand }
  | { kind: 'close' }
  | { kind: 'none' };

/** What shortcut `id` (lib/shortcuts.ts) does to an open Peek; undefined when it isn't about the page. */
export function peekShortcut(id: string): PeekShortcut | undefined {
  const page = PAGE.find((c) => c === id);
  if (page) return { kind: 'page', command: page };
  const link = LINK.find((c) => c === id);
  if (link) return { kind: 'link', command: link };
  if (id === 'closeTab') return { kind: 'close' };
  return NONE.some((c) => c === id) ? { kind: 'none' } : undefined;
}
