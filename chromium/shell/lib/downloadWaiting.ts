/**
 * What a download that doesn't end is waiting for. chrome.downloads doesn't say: a file Chromium
 * holds back because it came over plain http is "in_progress" and "safe" there, every byte
 * received, until somebody decides; one that waits for its Save dialog is the same without a name.
 */
import type { DownloadWaiting } from '../../shared/types';

type Item = Pick<chrome.downloads.DownloadItem, 'state' | 'danger' | 'filename' | 'startTime' | 'url' | 'finalUrl' | 'referrer' | 'bytesReceived' | 'totalBytes'>;

/** Chromium's own IsDangerous(): with any other danger the file waits for a yes. */
const HARMLESS = new Set<Item['danger']>(['safe', 'accepted', 'allowlistedByPolicy', 'asyncScanning', 'asyncLocalPasswordScanning', 'deepScannedSafe', 'deepScannedFailed']);

/** An http address that isn't this computer, or a file made by a page of one: what Chromium calls insecure. */
function unprotected(address: string | undefined) {
  const page = address?.replace(/^blob:/, '');
  if (!page || !URL.canParse(page)) return false;
  const { protocol, hostname } = new URL(page);
  return protocol === 'http:' && !/^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(hostname);
}

/** Every byte is there. Nothing is known of the size until it is above 0. */
export const isFull = (item: Item) => item.state === 'in_progress' && item.totalBytes > 0 && item.bytesReceived === item.totalBytes;

/** `fullFor` is how long the download has had all its bytes, in ms: one that is simply ending has them for a moment too. */
export function waitingFor(item: Item, now: number, fullFor: number): DownloadWaiting | undefined {
  if (item.state !== 'in_progress') return undefined;
  if (!HARMLESS.has(item.danger)) return 'dangerous';
  if (!item.filename) return now - Date.parse(item.startTime) >= 1000 ? 'place' : undefined;
  if (fullFor >= 1000 && [item.url, item.finalUrl, item.referrer].some(unprotected)) return 'insecure';
  // No http in sight (a redirect, a page that sends no referrer), and still not over.
  return fullFor >= 5000 ? 'held' : undefined;
}
