/**
 * Chromium turns graphics acceleration off, until it is started again, once its GPU process has
 * crashed or hung three times within a few minutes. From then on no site has WebGL or WebGPU: 3D
 * scenes and maps show their fallback, or nothing. Chromium doesn't say so, and Flecha can stay
 * open for weeks; the sidebar says it once.
 */

/** Kept for the browser's run: graphics have worked in it, or the sidebar has said they went off. */
export type GraphicsKnown = 'worked' | 'said';

/** `refusal` is the message of the webglcontextcreationerror event, when WebGL didn't open. */
export interface WebglAttempt {
  opened: boolean;
  refusal: string;
}

/**
 * What to remember after an attempt, and whether to say that graphics went off. Only when they
 * worked earlier in this run: off from the start, they were turned off on purpose or the machine
 * has none, and starting again wouldn't bring them back. Any other refusal is a passing one, such
 * as the two minutes without WebGL that follow a crash.
 */
export function graphicsAfter(known: GraphicsKnown | undefined, { opened, refusal }: WebglAttempt): { known?: GraphicsKnown; say: boolean } {
  if (known === 'said') return { known, say: false };
  if (opened) return { known: 'worked', say: false };
  const off = refusal.includes('GL_RENDERER = Disabled');
  return known === 'worked' && off ? { known: 'said', say: true } : { known, say: false };
}
