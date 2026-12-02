/** Page zoom, as ⌘+ and ⌘- step it: a tenth at a time, between a quarter and five times. */
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;

/** The zoom after a step: `step` > 0 in, < 0 out, 0 back to actual size. */
export function nextZoom(zoom: number, step: number): number {
  if (step === 0) return 1;
  // Rounded: ten steps of a tenth must land on 2, not 1.9999999999999998.
  const next = Math.round((zoom + (step > 0 ? 0.1 : -0.1)) * 100) / 100;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
}
