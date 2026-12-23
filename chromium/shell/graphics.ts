/** Notices when Chromium has turned graphics acceleration off for good, and whether starting again helped (lib/graphics.ts). */
import { incognito, sessionKey } from './incognito';
import { graphicsAfter, type GraphicsKnown, type GraphicsNews, type WebglAttempt } from './lib/graphics';

const KEY = sessionKey('graphics');
/** In chrome.storage.local, so that the next run knows graphics went off in this one. */
const WENT_OFF_KEY = 'graphicsWentOff';
/** An attempt takes a few milliseconds; pages can load many times a minute. */
const EVERY_MS = 60_000;
let tried = 0;

/** Opens WebGL and lets go of it at once: a context kept open would count in Chromium's own crash limits. */
function tryWebgl(): WebglAttempt {
  const canvas = new OffscreenCanvas(1, 1);
  let refusal = '';
  canvas.addEventListener('webglcontextcreationerror', (e) => (refusal = (e as WebGLContextEvent).statusMessage));
  const gl = canvas.getContext('webgl', { powerPreference: 'low-power' });
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return { opened: !!gl, refusal };
}

/** What there is to say about graphics now, each thing once per run of the browser. */
export async function graphicsNews(): Promise<GraphicsNews | undefined> {
  if (Date.now() - tried < EVERY_MS) return undefined;
  tried = Date.now();
  const before = (await chrome.storage.session.get(KEY))[KEY] as GraphicsKnown | undefined;
  if (before === 'said') return undefined;
  // Only the regular windows' copy: the incognito one can't tell a new run from its first window.
  const restarted = !before && !incognito && !!(await chrome.storage.local.get(WENT_OFF_KEY))[WENT_OFF_KEY];
  const { known, say } = graphicsAfter(restarted ? 'restarted' : before, tryWebgl());
  if (known !== before) await chrome.storage.session.set({ [KEY]: known });
  if (restarted) await chrome.storage.local.remove(WENT_OFF_KEY);
  if (say === 'off' && !incognito) await chrome.storage.local.set({ [WENT_OFF_KEY]: true });
  return say;
}
