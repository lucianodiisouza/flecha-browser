type Area = { left: number; top: number; width: number; height: number };

/** Where a window opened for a tab dropped at `x`, `y` goes: under the pointer, whole on the screen it was dropped on. */
export function dropPlace(x: number, y: number, size: { width: number; height: number }, screens: Area[]) {
  const on = screens.find((s) => x >= s.left && x < s.left + s.width && y >= s.top && y < s.top + s.height);
  if (!on) return undefined;
  const fit = (at: number, start: number, room: number, length: number) => Math.round(Math.max(start, Math.min(at, start + room - length)));
  return { left: fit(x - 80, on.left, on.width, size.width), top: fit(y - 20, on.top, on.height, size.height) };
}
