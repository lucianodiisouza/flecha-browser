/**
 * Copies of websites, on the disk: the shell reads pages in a tab and fetches their files with the
 * browser, and this writes them, with their addresses turned into paths. It never goes on the web
 * itself: a request from here would leave out the browser's sign-ins, proxy and ad blocker, or
 * would need its cookies.
 *
 * A copy is a new folder in Downloads that can be opened at any moment. index.html and about.txt
 * are there from the start and say it isn't finished; a page is written as soon as its pictures
 * are there, and links between saved pages are drawn as they come. So stopping, quitting or a
 * crash leaves something that works, and says what it is.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pageKey, type CopyEnd, type CopyFileResult, type CopyFileStart, type CopyLink, type CopyPageInput, type CopyRef, type CopyStart, type CopyTotals, type LeftOut } from '../shared/siteCopy';
import { readCss, type Css } from './siteCopyCss';
import { readHtml, relink, type Html } from './siteCopyHtml';
import { markFromWeb } from './siteCopyMark';
import { Names, folderName, relative } from './siteCopyNames';
import { joinPieces, readPlaylist } from './siteCopyStream';

const PARTS = '.parts';
/** A picture this small goes into the stylesheet: from the disk, Chromium refuses SVG files as masks. */
const INLINE_SVG = 32 * 1024;
const LISTED = 300;

interface Page {
  path: string;
  html?: Html;
  frames: Array<{ number: number; page: Page }>;
  /** The pages it links to that weren't saved when it was written, by pageKey. */
  pending: Set<string>;
}

interface OpenFile extends CopyFileStart {
  path: string;
  handle: fs.promises.FileHandle;
  bytes: number;
}

interface Copy extends CopyStart {
  dir: string;
  begun: Date;
  names: Names;
  pages: Map<string, Page>;
  /** Saved files by address. */
  files: Map<string, { path: string; type: string; bytes: number }>;
  /** Stylesheets still to be written with the paths of what they use. */
  sheets: Map<string, Css>;
  open: Map<number, OpenFile>;
  leftOut: Map<string, LeftOut>;
  totals: CopyTotals;
  /** Links are drawn again when the copy has this many pages: 4, 8, 16… */
  relinkAt: number;
}

const REASONS: Record<LeftOut, string> = {
  protected: 'Protected against copying (DRM or encrypted)',
  platform: 'From a service that doesn’t allow copies',
  live: 'Live streams',
  tooBig: 'Over the size limit',
  turnedOff: 'Videos and big files, which were turned off',
  failed: 'Couldn’t be downloaded',
};

export class SiteCopies {
  private readonly copies = new Map<string, Copy>();
  private next = 1;

  constructor(private readonly downloads = path.join(os.homedir(), 'Downloads')) {}

  async start(options: CopyStart): Promise<{ id: string; path: string }> {
    const url = new URL(options.url);
    if (!/^https?:$/.test(url.protocol)) throw new Error('Only web pages can be saved');
    await fs.promises.mkdir(this.downloads, { recursive: true });
    const begun = new Date();
    const name = folderName(url.href, begun);
    let dir = '';
    for (let n = 1; !dir; n++) {
      const wanted = path.join(this.downloads, n > 1 ? `${name} ${n}` : name);
      // mkdir fails on a folder that is there, so nothing of an earlier copy is ever written over.
      dir = await fs.promises.mkdir(wanted).then(
        () => wanted,
        (err: NodeJS.ErrnoException) => {
          if (err.code === 'EEXIST') return '';
          throw err;
        },
      );
    }
    const id = `copy:${this.next++}:${begun.getTime()}`;
    const copy: Copy = {
      ...options, dir, begun, names: new Names(['index.html', 'about.txt']), pages: new Map(), files: new Map(), sheets: new Map(), open: new Map(),
      leftOut: new Map(), totals: { pages: 0, files: 0, bytes: 0 }, relinkAt: 4,
    };
    this.copies.set(id, copy);
    await fs.promises.mkdir(path.join(dir, PARTS));
    await this.put(copy, 'index.html', unfinished(url.href));
    await this.about(copy);
    return { id, path: dir };
  }

  /** Takes a page in: answers with what to fetch for it and what it links to. */
  page(id: string, { page: captured, addresses }: CopyPageInput): { key: string; refs: CopyRef[]; links: CopyLink[]; outside: string[] } {
    const copy = this.get(id);
    const key = pageKey(captured.url);
    const refs = new Map<string, CopyRef>();
    const outside: string[] = [];
    const take = (source: typeof captured, file: string): Page => {
      const html = readHtml(source, copy.begun.toISOString().slice(0, 10));
      for (const ref of html.refs) refs.set(`${ref.kind} ${ref.url}`, ref);
      outside.push(...html.outside);
      return {
        path: file,
        html,
        pending: new Set(html.links.map((l) => pageKey(l.url))),
        frames: Object.entries(source.frames).map(([number, frame]) => ({ number: Number(number), page: take(frame, copy.names.frame(frame.url)) })),
      };
    };
    const page = take(captured, copy.pages.size ? copy.names.page(captured.url) : 'index.html');
    for (const address of [captured.url, ...addresses]) copy.pages.set(pageKey(address), page);
    copy.totals.pages++;
    return { key, refs: [...refs.values()], links: page.html!.links, outside };
  }

  alias(id: string, address: string, saved: string): void {
    const { pages } = this.get(id);
    const page = pages.get(pageKey(saved));
    if (page) pages.set(pageKey(address), page);
  }

  /** Opens a file to write; undefined when it isn't something to keep (a program, a sign-in page for a document). */
  async fileStart(id: string, file: CopyFileStart): Promise<number | undefined> {
    const copy = this.get(id);
    const number = this.next++;
    const temporary = file.part || file.kind === 'stream';
    const name = temporary ? `${PARTS}/${number}` : copy.names.file(file.url, file.kind, file.type);
    if (!name) return undefined;
    const target = this.at(copy, name);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const handle = await fs.promises.open(target, 'wx');
    // Marked while empty, so that no crash leaves one without. A disk that can't hold the mark gets no document.
    if (file.kind === 'document' && !(await markFromWeb(target))) {
      await handle.close();
      await fs.promises.rm(target, { force: true });
      return undefined;
    }
    copy.open.set(number, { ...file, path: name, handle, bytes: 0 });
    return number;
  }

  async fileChunk(id: string, number: number, base64: string): Promise<void> {
    const file = this.get(id).open.get(number);
    if (!file) throw new Error('That file isn’t open');
    const bytes = Buffer.from(base64, 'base64');
    file.bytes += bytes.length;
    await file.handle.write(bytes);
  }

  /** Closes a file; `ok` false throws away what there is of it. */
  async fileEnd(id: string, number: number, ok: boolean): Promise<CopyFileResult> {
    const copy = this.get(id);
    const file = copy.open.get(number);
    if (!file) throw new Error('That file isn’t open');
    copy.open.delete(number);
    await file.handle.close();
    const target = this.at(copy, file.path);
    if (!ok) {
      await fs.promises.rm(target, { force: true });
      return { refs: [] };
    }
    if (file.kind === 'stream') {
      const text = await fs.promises.readFile(target, 'utf8');
      await fs.promises.rm(target, { force: true });
      return readPlaylist(text, file.landed, file.bandwidth);
    }
    copy.files.set(file.url, { path: file.path, type: file.type, bytes: file.bytes });
    if (file.part) return { refs: [] };
    copy.totals.files++;
    copy.totals.bytes += file.bytes;
    if (file.kind !== 'style') return { refs: [] };
    const css = readCss(decode(await fs.promises.readFile(target), file.type), file.landed);
    copy.sheets.set(file.url, css);
    // Until the page is written, its images and fonts are the web's.
    await this.put(copy, file.path, css.write(() => undefined));
    return { refs: css.refs };
  }

  /** Makes one video file of a stream's pieces, all of them saved. */
  async join(id: string, url: string, tracks: string[][]): Promise<void> {
    const copy = this.get(id);
    const parts = tracks.map((urls) => urls.map((piece) => copy.files.get(piece)?.path));
    if (!parts.length || parts.some((p) => !p.length || p.includes(undefined))) throw new Error('Some of the video is missing');
    const name = copy.names.file(url, 'media', 'video/mp4')!;
    const target = this.at(copy, name);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    try {
      await joinPieces(parts.map((p) => p.map((name) => this.at(copy, name!))), target);
    } catch (err) {
      await fs.promises.rm(target, { force: true });
      throw err;
    } finally {
      for (const piece of tracks.flat()) {
        const part = copy.files.get(piece);
        if (!part?.path.startsWith(PARTS)) continue;
        copy.files.delete(piece);
        await fs.promises.rm(this.at(copy, part.path), { force: true });
      }
    }
    const { size } = await fs.promises.stat(target);
    copy.files.set(url, { path: name, type: 'video/mp4', bytes: size });
    copy.totals.files++;
    copy.totals.bytes += size;
  }

  /**
   * Writes a page with what has been saved so far. It is written twice when it has videos: before
   * them, so there is something to open, and after (`last`), when it is let go of.
   */
  async writePage(id: string, key: string, last: boolean, leftOut: Array<{ url: string; why: LeftOut }>): Promise<CopyTotals> {
    const copy = this.get(id);
    for (const { url, why } of leftOut) copy.leftOut.set(url, why);
    for (const [url, css] of copy.sheets) {
      const from = copy.files.get(url)!.path;
      await this.put(copy, from, css.write((ref) => this.local(copy, from, ref, true)));
    }
    copy.sheets.clear();
    const page = copy.pages.get(key);
    if (page) await this.write(copy, page, last);
    if (last && copy.totals.pages >= copy.relinkAt) {
      copy.relinkAt *= 2;
      await this.relinkAll(copy);
      await this.about(copy);
    }
    return copy.totals;
  }

  private async write(copy: Copy, page: Page, last: boolean): Promise<void> {
    if (!page.html) return;
    for (const frame of page.frames) await this.write(copy, frame.page, last);
    const html = page.html.write(
      {
        file: (ref) => this.local(copy, page.path, ref, false),
        text: (url) => {
          const file = copy.files.get(url);
          return file && file.bytes < 1024 * 1024 ? fs.readFileSync(this.at(copy, file.path), 'utf8') : undefined;
        },
        frame: (number) => {
          const frame = page.frames.find((f) => f.number === number);
          return frame && relative(page.path, frame.page.path);
        },
        why: (url) => copy.leftOut.get(url),
      },
      last,
    );
    await this.put(copy, page.path, relink(html, (url) => this.link(copy, page, url)));
    if (last) page.html = undefined;
  }

  /** A saved file's address from another file of the copy; its content where a path wouldn't work from the disk. */
  private local(copy: Copy, from: string, ref: CopyRef, css: boolean): string | undefined {
    const file = copy.files.get(ref.url);
    if (!file || file.path.startsWith(PARTS)) return undefined;
    const inline = ref.kind === 'track' ? 'text/vtt' : css && file.path.endsWith('.svg') && file.bytes <= INLINE_SVG ? 'image/svg+xml' : undefined;
    if (inline) return `data:${inline};base64,${fs.readFileSync(this.at(copy, file.path)).toString('base64')}`;
    return relative(from, file.path);
  }

  private link(copy: Copy, page: Page, url: string): string | undefined {
    const key = pageKey(url);
    const [address, hash] = url.split('#');
    const to = copy.pages.get(key)?.path ?? copy.files.get(address)?.path;
    // An SVG opened by itself runs its scripts, which a picture in a page doesn't: that link stays on the web.
    if (!to || to.startsWith(PARTS) || to.endsWith('.svg')) return undefined;
    page.pending.delete(key);
    return relative(page.path, to) + (hash ? `#${hash}` : '');
  }

  /** Points links at the pages that were saved after the page they are on. */
  private async relinkAll(copy: Copy): Promise<void> {
    const pages = new Set([...copy.pages.values()].flatMap((page) => [page, ...page.frames.map((f) => f.page)]));
    for (const page of pages) {
      if (page.html || ![...page.pending].some((key) => copy.pages.has(key))) continue;
      const html = await fs.promises.readFile(this.at(copy, page.path), 'utf8');
      await this.put(copy, page.path, relink(html, (url) => this.link(copy, page, url)));
    }
  }

  async finish(id: string, end: CopyEnd): Promise<CopyTotals & { path: string }> {
    const copy = this.get(id);
    this.copies.delete(id);
    for (const { url, why } of end.leftOut) copy.leftOut.set(url, why);
    // First, in case there is no time for the rest: Chromium gives a host two seconds as it quits.
    await this.about(copy, end);
    for (const file of copy.open.values()) {
      await file.handle.close().catch(() => undefined);
      await fs.promises.rm(this.at(copy, file.path), { force: true });
    }
    for (const page of new Set(copy.pages.values())) if (page.html) await this.write(copy, page, true);
    await this.relinkAll(copy);
    await fs.promises.rm(path.join(copy.dir, PARTS), { recursive: true, force: true });
    return { ...copy.totals, path: copy.dir };
  }

  /** Flecha is quitting: every copy under way ends here, as it is. */
  async endAll(): Promise<void> {
    const end: CopyEnd = { stopped: 'Flecha was closed', leftOut: [], unopened: [], skipped: { limit: 0, robots: 0, acts: 0, trap: 0 } };
    await Promise.allSettled([...this.copies.keys()].map((id) => this.finish(id, end)));
  }

  /** Shows a copy in the Finder, or opens it: the shell may do neither with a file it didn't download. */
  async show(folder: string, open: boolean): Promise<void> {
    const dir = path.resolve(String(folder));
    if (path.dirname(dir) !== path.resolve(this.downloads) || !fs.existsSync(path.join(dir, 'about.txt'))) throw new Error('That isn’t a copy');
    const page = path.join(dir, 'index.html');
    // In the Flecha this helper is part of, whichever browser is the default.
    const app = /^.*?\.app(?=\/)/.exec(process.execPath)?.[0];
    const [command, args]: [string, string[]] =
      process.platform === 'darwin' ? ['open', open ? [...(app ? ['-a', app] : []), page] : ['-R', dir]]
      : process.platform === 'win32' ? ['explorer.exe', [open ? page : `/select,${dir}`]]
      : ['xdg-open', [open ? page : dir]];
    // Windows' Explorer answers 1 even when it worked.
    await new Promise<void>((resolve, reject) => execFile(command, args, (err) => (err && process.platform !== 'win32' ? reject(err) : resolve())));
  }

  private get(id: string): Copy {
    const copy = this.copies.get(id);
    if (!copy) throw new Error('That copy is over');
    return copy;
  }

  /** A path inside the copy; anything that would leave it is refused, whatever made the name. */
  private at(copy: Copy, name: string): string {
    const target = path.resolve(copy.dir, name);
    if (!target.startsWith(copy.dir + path.sep)) throw new Error('A name led outside the copy');
    return target;
  }

  /** Writes one of the copy's own files whole, in place of its earlier version. */
  private async put(copy: Copy, name: string, text: string): Promise<void> {
    const target = this.at(copy, name);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const part = this.at(copy, `${PARTS}/${this.next++}`);
    await fs.promises.writeFile(part, text, { flag: 'wx' });
    await fs.promises.rename(part, target);
  }

  private async about(copy: Copy, end?: CopyEnd): Promise<void> {
    const { pages, files, bytes } = copy.totals;
    const skipped = end?.skipped;
    const scope = { page: 'this page only', links: 'this page and the pages it links to', section: 'this section of the site', site: 'the whole site' }[copy.scope];
    const lines = [
      `Copy of ${copy.url}`,
      `Made with Flecha on ${copy.begun.toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' })}`,
      `Asked for: ${scope}`,
      '',
      !end ? 'THIS COPY IS NOT FINISHED. It is still being made, or was cut short.' : end.stopped ? `THIS COPY IS NOT COMPLETE. It stopped early: ${end.stopped}.` : 'The copy is finished.',
      `${count(pages, 'page')}, ${count(files, 'file')}, ${size(bytes)}`,
      '',
      'Open index.html to browse it. It works offline and asks nothing of the web.',
      'The pages are as they stood after their scripts ran; the scripts themselves are left out.',
      'Links to pages that were not saved go to the web.',
      ...(skipped?.limit ? ['', `${count(skipped.limit, 'more page')} found, over the limit of pages.`] : []),
      ...(skipped?.robots ? ['', `${count(skipped.robots, 'page')} left out because the site’s robots.txt asks programs to stay away.`] : []),
      ...(skipped?.acts ? ['', `${count(skipped.acts, 'link')} not followed because they looked like they do something (sign out, delete, add to cart).`] : []),
      ...(skipped?.trap ? ['', `${count(skipped.trap, 'page')} left out because they looked endless (calendars, filters).`] : []),
    ];
    const list = (title: string, urls: string[]) => {
      if (!urls.length) return;
      lines.push('', `${title} (${urls.length}):`, ...urls.slice(0, LISTED).map((url) => `  ${url.length > 200 ? `${url.slice(0, 200)}…` : url}`));
      if (urls.length > LISTED) lines.push(`  and ${urls.length - LISTED} more`);
    };
    list('Pages that didn’t open', end?.unopened ?? []);
    for (const [why, title] of Object.entries(REASONS)) {
      list(title, [...copy.leftOut].filter(([, w]) => w === why).map(([url]) => url));
    }
    await this.put(copy, 'about.txt', `${lines.join('\n')}\n`);
  }
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const unfinished = (url: string) => `<!DOCTYPE html>
<meta charset="utf-8">
<title>Copy not finished</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:34em;margin:4em auto;padding:0 1em">
<p>This copy was stopped before its first page was saved.</p>
<p><a href="${escape(url)}">${escape(url)}</a></p>
`;

/** A stylesheet's text: by its byte order mark, the server's word, its own @charset, or UTF-8. */
function decode(bytes: Buffer, type: string): string {
  const own = /^@charset "([\w-]+)"/.exec(bytes.subarray(0, 64).toString('latin1'))?.[1];
  const name = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? own ?? 'utf-8';
  try {
    return new TextDecoder(name).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}
