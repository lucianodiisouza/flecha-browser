/**
 * What changed between two versions of a text, word by word, to mark it in the writing window and
 * to tell a correction from a rewrite.
 */

/** A stretch of the text: the same in both versions, or `before` turned into `after` (either can be empty). */
export interface Change {
  before: string;
  after: string;
  same: boolean;
}

// A word keeps its elision ("l'", "j'") apart from the next one, so only the wrong half is marked. An emoji is one piece,
// and so is each line break: a paragraph more or less leaves the others in place.
const PIECES = new RegExp("\\p{RGI_Emoji}|[\\p{L}\\p{M}\\p{N}]+['’]?|\\n|[^\\S\\n]+|.", 'gv');
export const pieces = (text: string): string[] => text.match(PIECES) ?? [];
/** Two spaces, or a straight and a curly apostrophe, aren't a difference worth showing. */
const key = (piece: string) => (/^[^\S\n]+$/.test(piece) ? ' ' : piece.replace(/’/g, "'"));

const isWord = (piece: string) => /[\p{L}\p{N}]/u.test(piece);
/** Two spellings of what's likely one word: "envoyer" and "envoyées", "ecole" and "école". Both without accents and capitals. */
function isAlike(a: string, b: string) {
  if (!a || a[0] !== b[0]) return false;
  let same = 1;
  while (same < a.length && a[same] === b[same]) same++;
  return same * 2 >= Math.max(a.length, b.length);
}

/** Pairs of pieces to compare at most, two bytes each. A text of 6000 letters and its new version have about 6 million. */
const MAX_PAIRS = 20_000_000;

/** The two versions side by side. Too long to compare, they're one change. Joining every `before` gives the first text back, every `after` the second. */
export function compareWords(before: string, after: string): Change[] {
  const a = pieces(before);
  const b = pieces(after);
  if (a.length * b.length > MAX_PAIRS) return [{ before, after, same: before === after }];
  const ka = a.map(key);
  const kb = b.map(key);
  const bare = (piece: string) => (isWord(piece) ? piece.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase() : '');
  const [wa, wb] = [a.map(bare), b.map(bare)];
  // What there is to gain by putting two pieces side by side: the same word first, then a space or a sign, then a word spelled
  // differently, so that a corrected word stands beside the wrong one and not beside its neighbour.
  const gain = (i: number, j: number) => (ka[i] === kb[j] ? (wa[i] ? 4 : 2) : isAlike(wa[i], wb[j]) ? 1 : 0);
  const width = b.length + 1;
  // best[i, j]: the most that a[i…] and b[j…] can gain, in order.
  const best = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      const together = gain(i, j);
      const apart = Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
      best[i * width + j] = together ? Math.max(apart, best[(i + 1) * width + j + 1] + together) : apart;
    }

  const changes: Change[] = [];
  const add = (was: string, now: string, same: boolean) => {
    const last = changes.at(-1);
    if (last?.same === same) {
      last.before += was;
      last.after += now;
    } else changes.push({ before: was, after: now, same });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const together = i < a.length && j < b.length ? gain(i, j) : 0;
    if (together && best[i * width + j] === best[(i + 1) * width + j + 1] + together) {
      add(a[i], b[j], ka[i] === kb[j]);
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && best[(i + 1) * width + j] >= best[i * width + j + 1])) add(a[i++], '', false);
    else add('', b[j++], false);
  }
  return changes;
}

/** The new version, with the author's own spaces and apostrophes wherever the words didn't change. */
export const mergeWords = (changes: Change[]) => changes.map((c) => (c.same ? c.before : c.after)).join('');

/** For the eye: two changed words with only a space between them read better as one change. */
export function joinNeighbours(changes: Change[]): Change[] {
  const joined: Change[] = [];
  for (let i = 0; i < changes.length; i++) {
    const last = joined.at(-1);
    const change = changes[i];
    const next = changes[i + 1];
    if (last && !last.same && change.same && next && /^[^\S\n]+$/.test(change.before)) {
      last.before += change.before + next.before;
      last.after += change.after + next.after;
      i++;
    } else joined.push({ ...change });
  }
  return joined;
}

/** How many letters to add, drop or replace to turn one word into the other. */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

const letters = (text: string) => text.normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
export const countWords = (text: string) => pieces(text).filter((p) => /[\p{L}\p{N}]/u.test(p)).length;

/** The same words better spelled ("sa va" → "ça va"), a small word added or dropped, or only accents, capitals and punctuation. */
export function isSlight({ before, after }: Change): boolean {
  const [a, b] = [letters(before), letters(after)];
  return editDistance(a, b) <= Math.max(2, Math.floor(Math.max(a.length, b.length) * 0.4));
}

/** A correction that put other words in the author's text, more than one or two of them. */
export function isRewrite(changes: Change[]): boolean {
  const words = (side: 'before' | 'after', only = changes) => only.reduce((sum, c) => sum + countWords(c[side]), 0);
  const replaced = changes.filter((c) => !c.same && !isSlight(c));
  return Math.max(words('before', replaced), words('after', replaced)) > Math.max(2, words('before') * 0.08);
}
