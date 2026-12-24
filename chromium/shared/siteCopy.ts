/**
 * Saving a website (Save This Page, Save This Site): what the shell, which reads the pages and
 * fetches their files, and the native host, which rewrites and writes them, say to each other.
 */

/** How far a copy goes from the page it starts on. Never to another site. */
export type CopyScope = 'page' | 'links' | 'section' | 'site';

export type RefKind = 'image' | 'style' | 'font' | 'media' | 'stream' | 'track' | 'document';

/** A file a page or stylesheet uses. */
export interface CopyRef {
  url: string;
  kind: RefKind;
}

/** A link on a page, with what says whether following it is safe (shell/lib/siteCopyScope.ts). */
export interface CopyLink {
  url: string;
  text: string;
  /** It carries a method or a question to answer first (Rails' data-method, data-confirm). */
  acts?: boolean;
}

/** A page, or a frame in one, as it stood after its scripts ran (shell/features/siteCopyCapture.ts). */
export interface CapturedPage {
  url: string;
  base: string;
  title: string;
  html: string;
  /** What its <iframe>s show, by the number the capture put on them. */
  frames: Record<number, CapturedPage>;
  /** The playlists its players asked for, for videos whose address is only a blob:. */
  streams: string[];
}

export interface CopyPageInput {
  page: CapturedPage;
  /** Every address that leads to this page: the one asked for, and where it landed. */
  addresses: string[];
}

export interface CopyStart {
  url: string;
  scope: CopyScope;
}

export interface CopyFileStart extends CopyRef {
  /** Where the address led in the end; relative addresses in the file start from there. */
  landed: string;
  /** Its Content-Type, whole. */
  type: string;
  /** A piece of a video, to be joined with the others. */
  part?: boolean;
  /** For a playlist: what the main one said of this version, in bits per second. */
  bandwidth?: number;
}

/** What a finished file led to: a stylesheet's images and fonts, a playlist's segments. */
export interface CopyFileResult {
  refs: CopyRef[];
  /** A stream's pieces: of the whole video, or of its pictures and of its sound. */
  tracks?: string[][];
  /** Why a stream can't be kept, if it can't. */
  refused?: LeftOut;
  bandwidth?: number;
  /** A stream's likely size in bytes, from its playlist; 0 when it doesn't say. */
  size?: number;
}

/** Why something the pages use or link to isn't in the copy. */
export type LeftOut = 'protected' | 'platform' | 'live' | 'tooBig' | 'turnedOff' | 'failed';

export interface CopyEnd {
  /** Why it stopped before the end; a finished copy has none. */
  stopped?: string;
  leftOut: Array<{ url: string; why: LeftOut }>;
  /** Pages that didn't open, or answered with an error. */
  unopened: string[];
  /** Pages found and not opened, by why. */
  skipped: { limit: number; robots: number; acts: number; trap: number };
}

export interface CopyTotals {
  pages: number;
  files: number;
  bytes: number;
}

/**
 * What a link may bring along as a document. Programs and archives stay on the web: a file written
 * here doesn't carry macOS's quarantine mark, so nothing would check it before it runs.
 */
export const DOCUMENTS: readonly string[] = [
  'pdf', 'epub', 'txt', 'csv', 'rtf', 'md', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'mp3', 'm4a', 'ogg', 'mp4', 'webm',
];

/** Query keys that only say where a visitor came from. */
const TRACKING = /^(utm_\w+|fbclid|gclid|msclkid|mc_[ce]id|ref_src|_hs(enc|mi))$/i;

/**
 * One name per page: without the #part, and without the query keys that only track. The scheme is
 * left out too: a site whose links mix http and https has one set of pages, not two.
 */
export function pageKey(address: string): string {
  try {
    const url = new URL(address);
    const query = [...url.searchParams].filter(([key]) => !TRACKING.test(key));
    const search = query.length === url.searchParams.size ? url.search : query.length ? `?${new URLSearchParams(query)}` : '';
    return `${url.host.replace(/^www\./, '')}${url.pathname}${search}`;
  } catch {
    return address;
  }
}
