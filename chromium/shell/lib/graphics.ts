/**
 * Chromium turns graphics acceleration off, until it is started again, once its GPU process has
 * crashed or hung three times within a few minutes. From then on no site has WebGL or WebGPU: 3D
 * scenes and maps show their fallback, or nothing. Chromium doesn't say so, and Flecha can stay
 * open for weeks; the sidebar says it once, and after a restart whether that helped.
 */

/** Kept for the browser's run: graphics went off in the run before, have worked in this one, or the sidebar has said they are off. */
export type GraphicsKnown = 'restarted' | 'worked' | 'said';

/** 'still off' is after a restart: another one wouldn't help either. */
export type GraphicsNews = 'off' | 'still off' | 'back';

/** `refusal` is the message of the webglcontextcreationerror event, when WebGL didn't open. */
export interface WebglAttempt {
  opened: boolean;
  refusal: string;
}

/**
 * What to remember after an attempt, and what to say. Off from the start without a restart to
 * check on, graphics were turned off on purpose or the machine has none: nothing to say. Any other
 * refusal is a passing one, such as the two minutes without WebGL that follow a crash.
 */
export function graphicsAfter(known: GraphicsKnown | undefined, { opened, refusal }: WebglAttempt): { known?: GraphicsKnown; say?: GraphicsNews } {
  if (known === 'said') return { known };
  if (opened) return known === 'restarted' ? { known: 'worked', say: 'back' } : { known: 'worked' };
  if (!known || !refusal.includes('GL_RENDERER = Disabled')) return { known };
  return { known: 'said', say: known === 'restarted' ? 'still off' : 'off' };
}
