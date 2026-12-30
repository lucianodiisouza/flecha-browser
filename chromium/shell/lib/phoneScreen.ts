/**
 * The Phones page's arithmetic: where a pointer is on the phone's own picture, how its video is
 * described to the decoder, and which dropped files are an app.
 */

/** Quarter turns clockwise that show the phone's picture upright (a simulator turned sideways). */
export type Turn = 0 | 1 | 2 | 3;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const within = (n: number) => Math.max(0, Math.min(1, n));

/** A point of the page as fractions of the phone's picture, before it was turned. A drag that leaves the picture stays on its edge. */
export function onPhone(x: number, y: number, box: Box, turn: Turn): { x: number; y: number } {
  if (!box.width || !box.height) return { x: 0, y: 0 };
  const right = within((x - box.left) / box.width);
  const down = within((y - box.top) / box.height);
  if (turn === 1) return { x: down, y: 1 - right };
  if (turn === 2) return { x: 1 - right, y: 1 - down };
  if (turn === 3) return { x: 1 - down, y: right };
  return { x: right, y: down };
}

/** A scroll of the page, in pixels, as fractions of the phone's picture before it was turned. */
export function scrollOnPhone(dx: number, dy: number, box: Box, turn: Turn): { dx: number; dy: number } {
  if (!box.width || !box.height) return { dx: 0, dy: 0 };
  const right = dx / box.width;
  const down = dy / box.height;
  if (turn === 1) return { dx: down, dy: -right };
  if (turn === 2) return { dx: -right, dy: -down };
  if (turn === 3) return { dx: -down, dy: right };
  return { dx: right, dy: down };
}

/** `avc1.PPCCLL`: H.264 by its profile and level, as WebCodecs wants it. */
const avc = (bytes: Uint8Array) => (bytes.length === 3 ? `avc1.${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}` : undefined);

/** The codec of an avcC box. */
export const avccCodec = (data: Uint8Array) => avc(data.subarray(1, 4));

/** The codec of Annex B parameters: the three bytes that open the sequence parameter set. */
export function annexbCodec(data: Uint8Array): string | undefined {
  for (let i = 0; i + 6 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3] & 0x1f) === 7) return avc(data.subarray(i + 4, i + 7));
  }
  return undefined;
}

export function join(a: Uint8Array, b: Uint8Array): Uint8Array {
  const both = new Uint8Array(a.length + b.length);
  both.set(a);
  both.set(b, a.length);
  return both;
}

/** What kind of app dropped files are, by the name of the first: an .apk, a zip of a .app, or a .app folder. */
export function appKind(name: string, folder = false): 'apk' | 'app' | 'zip' | undefined {
  const lower = name.toLowerCase();
  if (folder) return lower.endsWith('.app') ? 'app' : undefined;
  if (lower.endsWith('.apk')) return 'apk';
  return lower.endsWith('.zip') ? 'zip' : undefined;
}

/** `Pixel 9a 2026-12-24 at 17.05.09.png`, in local time, without what a file name can't have. */
export function screenshotName(phone: string, at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const name = phone.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/^[ .]+/, '').trim() || 'Phone';
  return `${name} ${day} at ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.png`;
}
