/**
 * What the Watch page says when a stream doesn't play. Chromium knows only that it failed; the
 * file's name and the error's text tell a format it can't read from a file that is gone.
 */

/** Containers Chromium has no reader for. */
const UNREADABLE = new Set(['avi', 'wmv', 'asf', 'flv', 'f4v', 'mpg', 'mpeg', 'vob', 'rm', 'rmvb', 'iso', 'divx', 'm2ts', 'mts', 'ts']);
const KNOWN = new Set([...UNREADABLE, 'mp4', 'm4v', 'mov', 'mkv', 'webm', 'ogv', 'm3u8', 'mpd']);

/** A stream's file type ("mkv") by its file name, else its address; undefined if neither says. */
export function fileType(url: string, filename?: string): string | undefined {
  const names = [filename ?? ''];
  try {
    names.push(decodeURIComponent(new URL(url).pathname));
  } catch {
    // No address, or a badly encoded one: the name alone.
  }
  return names.map((name) => /\.([a-z0-9]{2,5})$/i.exec(name.trim())?.[1].toLowerCase()).find((type) => type && KNOWN.has(type));
}

/** Whether it is known beforehand that Flecha has no player for it. */
export const unreadable = (type: string | undefined) => type === 'mpd' || (!!type && UNREADABLE.has(type));

export type Trouble = 'format' | 'network' | 'damaged' | 'gone';

/** Why a video stopped or never started, from its MediaError and what its server answers (undefined: nothing). */
export function troubleOf(error: { code: number; message: string }, type: string | undefined, status: number | undefined): Trouble {
  if (status === undefined && error.code !== 3) return 'network';
  if (status !== undefined && status >= 400) return 'gone';
  // MEDIA_ERR_NETWORK
  if (error.code === 2) return 'network';
  // MEDIA_ERR_DECODE: it could be read, up to there.
  if (error.code === 3 && !unreadable(type)) return 'damaged';
  return 'format';
}

/** 1:02:03, or 4:05. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}
