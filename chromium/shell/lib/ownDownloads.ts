/**
 * Which downloads are this copy of the shell's: the incognito copy is given the regular ones
 * too, and the two are numbered apart, so one number can be both a regular download and an
 * incognito one. chrome.downloads then marks both as incognito, and takes the number for the
 * regular one: Cancel in an incognito window would stop a download of a regular window.
 */
type Item = chrome.downloads.DownloadItem;

/** `all` as chrome.downloads.search() gives it without an order: the regular ones first. */
export function ownDownloads(all: Item[], incognito: boolean): Item[] {
  const own = new Map<number, Item>();
  for (const item of all) if (item.incognito === incognito) own.set(item.id, item);
  return [...own.values()];
}

/** Whether chrome.downloads would take this number for another download than ours. */
export const isShared = (all: Item[], id: number) => all.filter((item) => item.id === id).length > 1;
