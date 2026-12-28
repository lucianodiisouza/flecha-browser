/**
 * Runs in chrome://downloads: opens the menu of a file held back there, which has the button
 * that keeps it. Pressing it is left to the user: Chromium only takes it from a real click.
 * Injected as it is, so it can't use anything outside itself. Resolves with whether it could.
 */
export async function openKeepMenu(filename: string, incognito: boolean): Promise<boolean> {
  for (let tries = 0; tries < 30; tries++) {
    const rows = document.querySelector('downloads-manager')?.shadowRoot?.querySelectorAll('downloads-item') ?? [];
    for (const row of rows) {
      const inRow = (selector: string) => row.shadowRoot?.querySelector<HTMLElement>(selector);
      const keep = inRow('#save-dangerous');
      const menu = inRow('#more-actions');
      if (inRow('#name')?.textContent?.trim() !== filename || !keep || keep.hidden || !menu) continue;
      // In an incognito window the page lists the regular downloads too.
      if (incognito && inRow('#incognito')?.hidden) continue;
      row.scrollIntoView({ block: 'center' });
      menu.click();
      // Once open, the menu goes to its first entry, which deletes the file.
      await new Promise((resolve) => setTimeout(resolve, 150));
      keep.focus();
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}
