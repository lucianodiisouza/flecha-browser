/**
 * The native host names a few things itself, in English: the Space and folders of bookmarks
 * that came without a name. In the current language, before they are added.
 */
import type { BrowserImportData, ImportNode } from '../../shared/importApply';
import { t } from '../../shared/i18n.ts';

const NAMES = new Set(['Imported Bookmarks', 'Other Bookmarks', 'Mobile Bookmarks', 'Untitled folder']);
const own = (name: string) => (NAMES.has(name) ? t(name) : name);
const folders = (nodes: ImportNode[]): ImportNode[] => nodes.map((n) => (n.kind === 'folder' ? { ...n, name: own(n.name), children: folders(n.children) } : n));

export const nameImport = (data: BrowserImportData): BrowserImportData => ({
  ...data,
  name: own(data.name),
  bookmarks: data.bookmarks && folders(data.bookmarks),
  // Arc's own unnamed Space is just "Space" (arcImport.ts).
  arc: data.arc && { ...data.arc, spaces: data.arc.spaces.map((s) => ({ ...s, name: s.name === 'Space' ? t('Space') : s.name, pinned: folders(s.pinned) })) },
});
