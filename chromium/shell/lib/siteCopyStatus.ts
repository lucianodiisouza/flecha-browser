/** The line under a saved site's name in the downloads panel. */
import type { DownloadInfo } from '../../shared/types';

const pages = (n: number) => (n === 1 ? '1 page' : `${n} pages`);

export function copyStatus({ pages: saved, expected, bytes, leftOut, stopped }: NonNullable<DownloadInfo['copy']>, running: boolean, size: (bytes: number) => string): string {
  // The number of pages grows as links are found, so it is only what is known so far.
  if (running) return expected > 1 ? `${saved} of ${expected} pages found, ${size(bytes)}` : bytes ? `Saving, ${size(bytes)}` : 'Saving…';
  if (stopped && !saved) return `Not saved: ${stopped}`;
  const parts = [`${pages(saved)}, ${size(bytes)}`];
  // about.txt, in the folder, says which and why.
  if (leftOut) parts.push(leftOut === 1 ? '1 item left out' : `${leftOut} items left out`);
  if (stopped) parts.push(`Not complete: ${stopped}`);
  return parts.join('. ');
}
