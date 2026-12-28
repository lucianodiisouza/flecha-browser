/**
 * The notepad of a Space: how edits of one note made in several windows at once are put together
 * (the background does it, the editors replay it), what a note's lines mean (checkboxes, links),
 * how Return continues a checklist, and how an editor keeps its text and the stored note in step.
 * No browser needed; the sidebar draws it (ui/app.ts).
 */

// ---- edits of a note's text ------------------------------------------------------------------

/** What changed between two texts: `removed` characters at `at` became `insert`. */
export interface Splice {
  at: number;
  removed: number;
  insert: string;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** The one change that turns `base` into `next`, found from what they share at both ends. */
export function diffText(base: string, next: string): Splice {
  const max = Math.min(base.length, next.length);
  let start = 0;
  while (start < max && base.charCodeAt(start) === next.charCodeAt(start)) start++;
  // Two emoji can share a first half: the change starts before it.
  if (start > 0 && isHigh(base.charCodeAt(start - 1))) start--;
  let endBase = base.length;
  let endNext = next.length;
  while (endBase > start && endNext > start && base.charCodeAt(endBase - 1) === next.charCodeAt(endNext - 1)) {
    endBase--;
    endNext--;
  }
  if (endBase < base.length && isLow(base.charCodeAt(endBase))) {
    endBase++;
    endNext++;
  }
  return { at: start, removed: endBase - start, insert: next.slice(start, endNext) };
}

/**
 * How far the diff looks for the least edits before giving up on telling the changes apart: a
 * rewrite that big is one change. Bounds the time and memory of a keystroke's merge.
 */
const DIFF_EFFORT = 300;

/** Words, single spaces and line breaks, and any other character on its own: the pieces a diff compares. */
const PIECE = /[\p{L}\p{N}_]+|\s|./gsu;

/**
 * The changes that turn `base` into `next`, one for each place that differs, in order. Found from
 * what they share at both ends, then, between those, word by word (the least edits, Myers). A
 * change is `removed` characters at `at` (in `base`) that became `insert`.
 */
export function diffHunks(base: string, next: string): Splice[] {
  if (base === next) return [];
  const whole = diffText(base, next);
  const a = base.slice(whole.at, whole.at + whole.removed).match(PIECE) ?? [];
  const b = whole.insert.match(PIECE) ?? [];
  const script = a.length && b.length ? leastEdits(a, b) : undefined;
  if (!script) return [whole];
  const hunks: Splice[] = [];
  let at = whole.at;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && !script.deleted[i] && !script.added[j]) {
      at += a[i].length;
      i++;
      j++;
      continue;
    }
    let removed = 0;
    let insert = '';
    while (i < a.length && script.deleted[i]) removed += a[i++].length;
    while (j < b.length && script.added[j]) insert += b[j++];
    hunks.push({ at, removed, insert });
    at += removed;
  }
  return hunks;
}

/** Which pieces of `a` are gone and which of `b` are new, in the fewest edits; undefined if that takes more than DIFF_EFFORT. */
function leastEdits(a: string[], b: string[]): { deleted: boolean[]; added: boolean[] } | undefined {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, DIFF_EFFORT);
  const width = 2 * max + 3;
  const furthest = new Int32Array(width);
  const trace: Int32Array[] = [];
  const at = (d: Int32Array, k: number) => d[k + max + 1];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(furthest.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && at(furthest, k - 1) < at(furthest, k + 1)) ? at(furthest, k + 1) : at(furthest, k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      furthest[k + max + 1] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return undefined;
  const deleted = new Array<boolean>(n).fill(false);
  const added = new Array<boolean>(m).fill(false);
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const before = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && at(before, k - 1) < at(before, k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = at(before, prevK);
    const prevY = prevX - prevK;
    if (down) added[prevY] = true;
    else deleted[prevX] = true;
    x = prevX;
    y = prevY;
  }
  return { deleted, added };
}

/**
 * `mine` is `base` with edits made on one window; `theirs` is the note now, which others have
 * changed since `base`. Both are kept: each of my edits is replayed on theirs, moved by whatever
 * was added or removed before it. An edit of mine to words theirs changed can't stand; theirs
 * does, and what mine wrote goes right after, so no text is lost. My other edits are not
 * affected by it.
 */
export function mergeEdit(base: string, mine: string, theirs: string): string {
  if (mine === base || mine === theirs) return theirs;
  if (theirs === base) return mine;
  const ts = diffHunks(base, theirs);
  // Where each of theirs' changes starts in `theirs`, once the ones before it are in.
  const starts: number[] = [];
  let shift = 0;
  for (const t of ts) {
    starts.push(t.at + shift);
    shift += t.insert.length - t.removed;
  }
  const replay: Splice[] = [];
  for (const m of diffHunks(base, mine)) {
    const mineEnd = m.at + m.removed;
    let moved = 0;
    let after = -1;
    ts.forEach((t, i) => {
      if (mineEnd <= t.at) return;
      if (t.at + t.removed <= m.at) moved = starts[i] + t.insert.length - (t.at + t.removed);
      else after = starts[i] + t.insert.length;
    });
    if (after < 0) replay.push({ at: m.at + moved, removed: m.removed, insert: m.insert });
    else if (m.insert) replay.push({ at: after, removed: 0, insert: m.insert });
  }
  let note = '';
  let done = 0;
  for (const r of replay.sort((p, q) => p.at - q.at)) {
    const from = Math.max(r.at, done);
    note += theirs.slice(done, from) + r.insert;
    done = Math.max(from, r.at + r.removed);
  }
  return note + theirs.slice(done);
}

/** Where a caret at `pos` in `before` is once the text has become `after` (someone else's edit): it stays with the words around it. */
export function mapCaret(before: string, after: string, pos: number): number {
  let moved = 0;
  for (const { at, removed, insert } of diffHunks(before, after)) {
    if (pos <= at) break;
    if (pos >= at + removed) moved += insert.length - removed;
    else return at + moved + insert.length;
  }
  return pos + moved;
}

/** A page for "Add Page to Notes". `selection` is the text selected on it, if any. */
export interface PageClip {
  title: string;
  url: string;
  selection?: string;
}

/** The most of a selection that goes in one clip. */
const CLIP_SELECTION_MAX = 4000;

/**
 * `note` with the page added at the end: its title, its address and, quoted, the selected text,
 * after a blank line and ending on a fresh line to go on typing. Undefined when it wouldn't fit.
 */
export function addPageToNote(note: string, page: PageClip, limit: number): string | undefined {
  const head = note.trim() ? note : '';
  const gap = !head ? '' : head.endsWith('\n\n') ? '' : head.endsWith('\n') ? '\n' : '\n\n';
  const title = page.title.replace(/\s+/g, ' ').trim();
  const lines = [...(title && title !== page.url ? [title] : []), page.url.trim()];
  const room = limit - head.length - gap.length - lines.join('\n').length - 2;
  if (room < 0) return undefined;
  const quote = (page.selection ?? '')
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((line) => `> ${line}`)
    .join('\n');
  const cut = quote.slice(0, Math.min(CLIP_SELECTION_MAX, Math.max(room - 1, 0)));
  const shown = cut.length < quote.length ? `${cut.replace(/\s+\S*$/, '').trimEnd()}…` : cut;
  // A sliver of a quote ("> ") says nothing.
  const entry = [...lines, ...(cut.length > 3 ? [shown] : [])].join('\n');
  return `${head}${gap}${entry}\n`;
}

// ---- lines, checkboxes and links ------------------------------------------------------------

export interface NoteBox {
  checked: boolean;
  /** The offset, in the note, of the character between the brackets: what ticking changes. */
  mark: number;
  /** The offset where the item's own text starts. */
  body: number;
}

export interface NoteLine {
  /** The offsets, in the note, of the line's first character and of its line break (or the end). */
  start: number;
  end: number;
  /** Set on a line that starts with `- [ ]` or `- [x]`. */
  box?: NoteBox;
}

const BOX = /^([ \t]*)- \[([ xX])\](?=[ \t]|$)/;

/** The note's lines, with the checkboxes among them. */
export function parseNote(text: string): NoteLine[] {
  const lines: NoteLine[] = [];
  let start = 0;
  for (;;) {
    const at = text.indexOf('\n', start);
    const end = at < 0 ? text.length : at;
    const line: NoteLine = { start, end };
    const found = BOX.exec(text.slice(start, end));
    if (found) {
      const marker = found[0].length;
      line.box = {
        checked: found[2] !== ' ',
        mark: start + found[1].length + 3,
        body: start + marker + (/[ \t]/.test(text[start + marker] ?? '') ? 1 : 0),
      };
    }
    lines.push(line);
    if (at < 0) return lines;
    start = at + 1;
  }
}

/** The note with the box whose bracket character is at `mark` ticked or cleared; unchanged if there is no box there (the note has moved on since). */
export function toggleBox(text: string, mark: number): string {
  if (text[mark - 1] !== '[' || text[mark + 1] !== ']' || !/[ xX]/.test(text[mark] ?? '')) return text;
  return `${text.slice(0, mark)}${text[mark] === ' ' ? 'x' : ' '}${text.slice(mark + 1)}`;
}

export interface NoteLink {
  /** Offsets in the text searched. */
  start: number;
  end: number;
  url: string;
}

const URL_AT = /https?:\/\/[^\s<>"]+/gi;

/** The web addresses in a piece of text, without the punctuation that follows them in a sentence. */
export function findLinks(text: string): NoteLink[] {
  const links: NoteLink[] = [];
  for (const found of text.matchAll(URL_AT)) {
    let url = found[0];
    for (;;) {
      const last = url[url.length - 1];
      const opens = url.split('(').length - 1;
      const closes = url.split(')').length - 1;
      if (/[.,;:!?'\]}]/.test(last) || (last === ')' && closes > opens)) url = url.slice(0, -1);
      else break;
    }
    try {
      if (!/^https?:$/.test(new URL(url).protocol)) continue;
    } catch {
      continue;
    }
    links.push({ start: found.index, end: found.index + url.length, url });
  }
  return links;
}

/**
 * What Return does inside a checklist: the next item starts with an empty box, at the same
 * indent. On an item with nothing in it, Return ends the list instead. Undefined: Return is an
 * ordinary line break. `start` and `end` are the selection; the text between them is replaced.
 */
export function continueList(text: string, start: number, end = start): { from: number; to: number; insert: string } | undefined {
  const line = parseNote(text).find((l) => start >= l.start && start <= l.end);
  if (!line?.box || start < line.box.body) return undefined;
  const empty = text.slice(line.box.body, line.end).trim() === '';
  if (empty && start === end && start === line.end) return { from: line.start, to: line.end, insert: '' };
  const indent = /^[ \t]*/.exec(text.slice(line.start, line.end))![0];
  return { from: start, to: end, insert: `\n${indent}- [ ] ` };
}

// ---- keeping the editor and the stored note together ----------------------------------------

/**
 * One Space's note as an editor has it. `base` is the note as the background last said it,
 * `value` what the editor shows. An edit is sent as `base` and `value` (take); the background
 * puts it together with what other windows wrote, and answers with the note as it stands (ack).
 * What others wrote meanwhile comes in as remote(), and is put together with the editor's text
 * the same way, so typing is never overwritten and nothing typed is lost.
 */
export class NoteSync {
  base: string;
  value: string;
  /** What was sent and not answered yet, moved along with what has come in since. */
  private sent?: string;

  constructor(
    readonly spaceId: string,
    text: string,
  ) {
    this.base = this.value = text;
  }

  /** Something is waiting to be sent. */
  get dirty() {
    return this.value !== this.base;
  }

  edit(value: string) {
    this.value = value;
  }

  /** The edit to send, unless one is on its way already or there is none. */
  take(): { base: string; text: string } | undefined {
    if (this.sent !== undefined || !this.dirty) return undefined;
    this.sent = this.value;
    return { base: this.base, text: this.value };
  }

  /** The background's answer to take(). Returns whether the editor's text changed. */
  ack(note: string): boolean {
    if (this.sent === undefined) return false;
    const before = this.value;
    // What was typed since is what `value` has beyond `sent`; it goes on top of the stored note.
    this.value = mergeEdit(this.sent, this.value, note);
    this.base = note;
    this.sent = undefined;
    return this.value !== before;
  }

  /** The edit never got there: it stays to be sent again. */
  fail() {
    this.sent = undefined;
  }

  /** The note as another window (or a page added to it) left it. Returns whether the editor's text changed. */
  remote(note: string): boolean {
    if (note === this.base) return false;
    const before = this.value;
    if (this.sent !== undefined) this.sent = mergeEdit(this.base, this.sent, note);
    this.value = mergeEdit(this.base, this.value, note);
    this.base = note;
    return this.value !== before;
  }
}

export interface NoteTransport {
  get(spaceId: string): Promise<string>;
  /** Resolves with the stored note, or nothing when the Space is gone. */
  edit(spaceId: string, base: string, text: string, from: string): Promise<string | undefined>;
}

export interface NotePadOptions {
  /** The text of a Space's note changed under the editor: another window wrote it, or the background merged someone's edit into it. */
  changed(spaceId: string): void;
  /** Runs `fn` later; returns what cancels it. */
  schedule?(fn: () => void, ms: number): () => void;
}

/** How long after the last key an edit is sent: short, since Flecha may quit before a page's last message gets through. */
export const NOTE_SAVE_DELAY = 150;
const RETRY_DELAY = 2000;

/**
 * The editors of every Space this page has opened, and which one is on screen. Everything typed
 * goes to the Space that was on screen when it was typed, and is sent under that Space's id:
 * leaving a Space sends its text then and there, and nothing is looked up again afterwards.
 */
export class NotePad {
  /** Names this editor, so it can tell the background's news of its own edits from the others'. */
  readonly id = Math.random().toString(36).slice(2);
  /** The Space whose note the textarea shows. */
  shown?: string;
  private syncs = new Map<string, NoteSync>();
  private timers = new Map<string, () => void>();
  private schedule: (fn: () => void, ms: number) => () => void;

  constructor(
    private transport: NoteTransport,
    private options: NotePadOptions,
  ) {
    this.schedule =
      options.schedule ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      });
  }

  /** The editor of the Space on screen, once its note has loaded. */
  get current(): NoteSync | undefined {
    return this.shown ? this.syncs.get(this.shown) : undefined;
  }

  /**
   * Puts a Space's note on screen, sending what was typed in the one before. Resolves once its
   * text is there (`current` has it, ready to draw), false if it can't be loaded. A note this
   * page had open before is `current` at once.
   */
  async show(spaceId: string): Promise<boolean> {
    if (this.shown && this.shown !== spaceId) void this.flush(this.shown);
    this.shown = spaceId;
    let text: string;
    try {
      text = await this.transport.get(spaceId);
    } catch {
      // Nothing to show or type into: asking again is up to whoever shows it next.
      if (this.shown === spaceId && !this.syncs.has(spaceId)) this.shown = undefined;
      return false;
    }
    const sync = this.syncs.get(spaceId);
    if (sync) sync.remote(text);
    else this.syncs.set(spaceId, new NoteSync(spaceId, text));
    return true;
  }

  /** The textarea changed. Goes to the Space on screen, and is sent after a pause. */
  type(value: string) {
    const id = this.shown;
    const sync = this.current;
    if (!id || !sync) return;
    sync.edit(value);
    this.timers.get(id)?.();
    this.timers.set(id, this.schedule(() => void this.flush(id), NOTE_SAVE_DELAY));
  }

  /** Sends a Space's unsent text now. */
  async flush(spaceId: string): Promise<void> {
    this.timers.get(spaceId)?.();
    this.timers.delete(spaceId);
    const sync = this.syncs.get(spaceId);
    const edit = sync?.take();
    if (!sync || !edit) return;
    let note: string | undefined;
    try {
      note = await this.transport.edit(spaceId, edit.base, edit.text, this.id);
    } catch {
      sync.fail();
      this.timers.set(spaceId, this.schedule(() => void this.flush(spaceId), RETRY_DELAY));
      return;
    }
    // The Space was deleted: its note goes with it.
    if (note === undefined) return void this.syncs.delete(spaceId);
    if (sync.ack(note)) this.options.changed(spaceId);
    // Typed while it was on its way.
    if (sync.dirty) void this.flush(spaceId);
  }

  /** Everything unsent, for a page that is going away. */
  flushAll() {
    for (const id of this.syncs.keys()) void this.flush(id);
  }

  /** The background says a note changed. `from` is the editor that wrote it; this one already knows its own. */
  receive(spaceId: string, text: string, from?: string) {
    if (from === this.id) return;
    if (this.syncs.get(spaceId)?.remote(text)) this.options.changed(spaceId);
  }
}
