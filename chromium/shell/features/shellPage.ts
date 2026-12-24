/** Opens one of Flecha's own pages in a tab, or brings the open one forward: where it was, unless `hash` says where to go. */
export async function openShellPage(page: string, hash?: string) {
  const base = chrome.runtime.getURL(page);
  const url = hash ? `${base}#${hash}` : base;
  const open = (await chrome.tabs.query({})).find((t) => t.url?.startsWith(base));
  if (open?.id !== undefined) {
    await chrome.tabs.update(open.id, { ...(hash !== undefined && { url }), active: true });
    if (open.windowId !== undefined) await chrome.windows.update(open.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url });
}
