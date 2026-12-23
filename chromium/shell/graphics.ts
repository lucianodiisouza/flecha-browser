/** Notices when Chromium has turned graphics acceleration off for good (lib/graphics.ts). */
import { sessionKey } from './incognito';
import { graphicsAfter, type GraphicsKnown, type WebglAttempt } from './lib/graphics';

const KEY = sessionKey('graphics');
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

/** Whether graphics went off since they last worked. True once per run of the browser. */
export async function graphicsWentOff(): Promise<boolean> {
  if (Date.now() - tried < EVERY_MS) return false;
  tried = Date.now();
  const before = (await chrome.storage.session.get(KEY))[KEY] as GraphicsKnown | undefined;
  if (before === 'said') return false;
  const { known, say } = graphicsAfter(before, tryWebgl());
  if (known !== before) await chrome.storage.session.set({ [KEY]: known });
  return say;
}
