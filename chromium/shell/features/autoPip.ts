/**
 * Controls Settings -> Tabs -> "Automatic Picture-in-Picture" (`state.autoPictureInPicture`,
 * on unless turned off). When disabled, registers `autoPipHook.js` in the page's MAIN world
 * so switching tabs never pops out a video or call automatically.
 */
const SCRIPT_ID = 'flecha-auto-pip-block';

let applied: boolean | undefined;
let applying = Promise.resolve();

export function setAutoPictureInPicture(enabled: boolean) {
  applying = applying.then(async () => {
    if (applied === enabled) return;
    applied = enabled;
    try {
      const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
      if (enabled) {
        if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
        return;
      }
      if (!existing.length) {
        await chrome.scripting.registerContentScripts([
          {
            id: SCRIPT_ID,
            matches: ['http://*/*', 'https://*/*'],
            js: ['autoPipHook.js'],
            world: 'MAIN',
            runAt: 'document_start',
            allFrames: true,
            persistAcrossSessions: true,
          },
        ]);
      }
      // Also clear any active enterpictureinpicture handlers on already-open tabs.
      const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }).catch(() => []);
      for (const tab of tabs) {
        if (tab.id === undefined) continue;
        void chrome.scripting
          .executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['autoPipHook.js'], world: 'MAIN' })
          .catch(() => {});
      }
    } catch (err) {
      applied = undefined;
      console.error('Flecha: auto Picture-in-Picture toggle failed', err);
    }
  });
  return applying;
}
