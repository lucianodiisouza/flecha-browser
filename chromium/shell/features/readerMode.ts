/**
 * Reader Mode from the background's side: the reader (reader.ts) goes into a page the first
 * time it is asked for, rather than into every page.
 */
type Toggled = 'open' | 'closed' | 'none';

const run = async (tabId: number) => {
  // `undefined` when the reader isn't in the page yet: injecting it twice would fail.
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.flechaReader?.toggle() });
  return result as Toggled | undefined;
};

/** Opens or closes the reader in a tab. Undefined where extensions can't run (Chromium's own pages, the Web Store). */
export async function toggleReader(tabId: number): Promise<Toggled | undefined> {
  try {
    const result = await run(tabId);
    if (result) return result;
    await chrome.scripting.executeScript({ target: { tabId }, files: ['reader.js'] });
    return await run(tabId);
  } catch (err) {
    console.warn('Flecha: Reader Mode can’t run here', err);
    return undefined;
  }
}
