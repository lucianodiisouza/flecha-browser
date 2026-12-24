/** Which downloads can be fetched in pieces through several connections, from what the server answered. */
import { FAST_MIN_SIZE, type Validator } from '../../shared/fastDownloads';

/** A request of Chromium's that may turn out to be a download, and its answer. */
export interface Answer {
  url: string;
  method: string;
  /** Whether it was https all the way, redirects included. */
  secure: boolean;
  status: number;
  /** By name in lower case. */
  headers: Record<string, string>;
  /** What Chromium sent, for the host to send the same. */
  sent: Array<[name: string, value: string]>;
  address?: string;
}

/** What Chromium sends that decides which file it gets. Not a password it was asked for (Authorization). */
const SENT_ALONG = ['cookie', 'referer', 'user-agent', 'accept', 'accept-language'];

/**
 * What the host sends too. For a link with a `download` attribute Chromium doesn't tell
 * extensions what it sent: the host says at least which browser asks, and a file that takes
 * cookies is refused to it, so that download stays an ordinary one.
 */
export function sentAlong(headers: chrome.webRequest.HttpHeader[] = [], userAgent: string): Answer['sent'] {
  const sent = headers.flatMap(({ name, value }): Answer['sent'] => (value && SENT_ALONG.includes(name.toLowerCase()) ? [[name, value]] : []));
  return sent.some(([name]) => name.toLowerCase() === 'user-agent') ? sent : [...sent, ['User-Agent', userAgent]];
}

/**
 * What tells whether a piece is of the same file: an ETag that means every byte (not W/"…"), or
 * a date old enough that the file can't have changed twice in that second (RFC 9110, 8.8.2.2).
 */
export function validatorOf(headers: Record<string, string>): Validator | undefined {
  if (/^"[^"]*"$/.test(headers.etag ?? '')) return { etag: headers.etag };
  const lastModified = headers['last-modified'];
  return Date.parse(headers.date) - Date.parse(lastModified) >= 60_000 ? { lastModified } : undefined;
}

export function comesInPieces({ method, secure, status, headers }: Answer): boolean {
  return (
    method === 'GET' &&
    status === 200 &&
    // Chromium holds any other back as insecure, without a word of it to extensions: "safe", and all there.
    secure &&
    Number(headers['content-length']) >= FAST_MIN_SIZE &&
    (headers['content-encoding'] ?? 'identity') === 'identity' &&
    headers['accept-ranges'] !== 'none' &&
    !!validatorOf(headers)
  );
}

/**
 * Two accounts (Spaces with their own logins) may ask for the same address at once. Whose
 * download is whose can't be told then, and neither may come with the other's cookies: so it
 * is an answer no download can use.
 */
export const unlessShared = (answer: Answer, before?: Answer): Answer =>
  before && (!before.status || JSON.stringify(before.sent) !== JSON.stringify(answer.sent)) ? { ...answer, status: 0 } : answer;

/** Whether Chromium's download is the one that was answered so, and one it has nothing against. */
export const canSpeedUp = (item: Pick<chrome.downloads.DownloadItem, 'state' | 'paused' | 'incognito' | 'danger' | 'filename' | 'totalBytes'>, answer: Answer) =>
  item.state === 'in_progress' &&
  !item.paused &&
  !item.incognito &&
  (item.danger === 'safe' || item.danger === 'accepted') &&
  !!item.filename &&
  item.totalBytes === Number(answer.headers['content-length']) &&
  comesInPieces(answer);
