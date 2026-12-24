/**
 * Names for a copy's files, from addresses a site chose: always inside the folder, valid on macOS,
 * Windows and Linux, and never the same twice. filenamify makes each part safe; two names that
 * differ only in case or in how an accent is written are one file on a Mac, so they count as one.
 */
import filenamify from 'filenamify';
import mime from 'mime';
import { DOCUMENTS, type RefKind } from '../shared/siteCopy';

const FOLDERS: Record<RefKind, string> = {
  image: 'images', style: 'styles', font: 'fonts', media: 'media', stream: 'media', track: 'media', document: 'documents',
};

/** What a file of each kind may be called. Nothing here is a program: these files carry no quarantine mark. */
const ENDINGS: Record<RefKind, readonly string[]> = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'bmp', 'apng'],
  style: ['css'],
  font: ['woff2', 'woff', 'ttf', 'otf', 'eot', 'svg'],
  media: ['mp4', 'm4v', 'm4a', 'm4s', 'webm', 'ogv', 'ogg', 'oga', 'opus', 'mp3', 'wav', 'flac', 'aac', 'mov', 'ts', 'vtt', 'webvtt'],
  stream: ['m3u8'],
  track: ['vtt'],
  document: DOCUMENTS,
};
const DEFAULT: Partial<Record<RefKind, string>> = { style: 'css', stream: 'm3u8', track: 'vtt' };

const decode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** One part of a path: no separators, no leading dot (hidden, or `..`), 60 characters at most. */
export function safePart(text: string): string {
  const name = filenamify(decode(text).normalize('NFC'), { replacement: '-', maxLength: 60 })
    .replace(/[%#]/g, '-')
    .replace(/^[.\s-]+|[.\s]+$/g, '');
  return name || '_';
}

/** A short tail that tells two queries apart. */
function tail(search: string): string {
  if (!search) return '';
  let hash = 5381;
  for (const char of search) hash = ((hash * 33) ^ char.codePointAt(0)!) >>> 0;
  return `-${safePart(search.slice(1)).slice(0, 24)}-${hash.toString(36)}`;
}

export class Names {
  private readonly used = new Set<string>();

  constructor(taken: string[] = []) {
    for (const name of taken) this.used.add(this.key(name));
  }

  private key = (name: string) => name.normalize('NFC').toLowerCase();

  private unique(stem: string, ending: string): string {
    for (let n = 1; ; n++) {
      const name = `${stem}${n > 1 ? `-${n}` : ''}${ending}`;
      if (this.used.has(this.key(name))) continue;
      this.used.add(this.key(name));
      return name;
    }
  }

  /** `https://site/docs/intro?x=1` → `pages/docs/intro-x=1-1ab2.html`; ten folders deep at most. */
  page(address: string): string {
    const url = new URL(address);
    const parts = url.pathname.split('/').slice(1);
    const last = parts.pop()!;
    const name = safePart(last ? last.replace(/\.(x?html?|php\d?|aspx?|jsp)$/i, '') : 'index');
    return this.unique(['pages', ...parts.filter(Boolean).slice(0, 10).map(safePart), name + tail(url.search)].join('/'), '.html');
  }

  frame(address: string): string {
    return this.unique(`files/frames/${this.stem(address, 'frame')}`, '.html');
  }

  /**
   * The ending comes from what the server says the file is, then from its address, never from
   * outside its kind's list. No name for a document that isn't one (a sign-in page, a program).
   */
  file(address: string, kind: RefKind, type: string): string | undefined {
    const allowed = ENDINGS[kind];
    const said = kind === 'track' ? '' : (mime.getExtension(type) ?? '');
    const written = /\.(\w{1,6})$/.exec(new URL(address).pathname)?.[1].toLowerCase() ?? '';
    const ending = [DEFAULT[kind], said, written].find((e) => e && allowed.includes(e));
    if (!ending && kind === 'document') return undefined;
    return this.unique(`files/${FOLDERS[kind]}/${this.stem(address, kind)}`, `.${ending ?? 'bin'}`);
  }

  private stem(address: string, fallback: string): string {
    const last = new URL(address).pathname.split('/').filter(Boolean).at(-1) ?? '';
    const name = safePart(last).replace(/\.\w{1,10}$/, '');
    return name === '_' || !name ? fallback : name;
  }
}

/** From one file of the copy to another, as an address: `../files/images/a%20b.png`. */
export function relative(from: string, to: string): string {
  const a = from.split('/').slice(0, -1);
  const b = to.split('/');
  while (a.length && a[0] === b[0]) a.shift(), b.shift();
  return [...a.map(() => '..'), ...b.map(encodeURIComponent)].join('/');
}

/** The copy's folder: `example.org 2026-12-24`. */
export function folderName(address: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${safePart(new URL(address).host.replace(/^www\./, '').replace(':', ' '))} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
