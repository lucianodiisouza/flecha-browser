/**
 * The lines of a rich text editor, and what to change in them so that bold, links and mentions stay
 * on the words that didn't change. Works on plain records, so the tests can run it.
 */
import type { Change } from './wordDiff';

/** One letter on screen: the text node it's in and where. */
export interface Letter<Node> {
  node: Node;
  offset: number;
}
export interface Line<Node> {
  text: string;
  letters: Letter<Node>[];
  /** Where text would go in a line that has none. */
  empty?: Letter<Node>;
  /** The line break that ends it, when it isn't the end of a paragraph. */
  end?: Letter<Node>;
}

/** In a line: replace `remove` letters of `node` at `offset` with `insert`, which may hold line breaks; or, with `join`, bring the next line up to its end. */
export type Edit<Node> = { line: number; node: Node; offset: number; remove: number; insert: string } | { line: number; join: true };

/**
 * The edits that make the changes in the lines, last one first so that each leaves the places of the
 * next ones alone. Undefined when there's no telling where some text would go.
 */
export function editsFor<Node>(lines: Line<Node>[], changes: Change[]): Edit<Node>[] | undefined {
  const edits: Edit<Node>[] = [];
  let line = 0;
  let at = 0;
  const letters = (from: number, count: number, insert: string) => replaceLetters(lines[line], from, count, insert).map((edit) => ({ line, ...edit }));
  for (const { before, after, same } of changes) {
    const removed = before.split('\n');
    if (same) {
      if (removed.length > 1) at = 0;
      line += removed.length - 1;
      at += removed.at(-1)!.length;
      continue;
    }
    const added = after.split('\n');
    for (; removed.length > 1; line++, at = 0) {
      const gone = removed.shift()!;
      if (added.length > 1) edits.push(...letters(at, gone.length, added.shift()!));
      // Nothing is left of this line: it's emptied first, so that the next one keeps its own look (a heading, a list).
      else if (at === 0 && gone.length === lines[line].text.length) edits.push({ line, join: true }, ...letters(0, gone.length, ''));
      else edits.push(...letters(at, gone.length, added.splice(0, 1, '')[0]), { line, join: true });
    }
    edits.push(...letters(at, removed[0].length, added.join('\n')));
    at += removed[0].length;
  }
  return edits.some((edit) => 'node' in edit && !edit.node) ? undefined : edits.reverse();
}

function replaceLetters<Node>({ letters, empty }: Line<Node>, from: number, count: number, insert: string) {
  if (!count) {
    if (!insert) return [];
    const before = letters[from - 1];
    const place = before ? { node: before.node, offset: before.offset + 1 } : (letters[0] ?? empty);
    return [{ node: place?.node as Node, offset: place?.offset ?? 0, remove: 0, insert }];
  }
  const edits: Array<Letter<Node> & { remove: number; insert: string }> = [];
  for (const { node, offset } of letters.slice(from, from + count)) {
    const last = edits.at(-1);
    if (last?.node === node && last.offset + last.remove === offset) last.remove++;
    else edits.push({ node, offset, remove: 1, insert: '' });
  }
  // Several lines go in after what they replace, so that what follows moves down with them.
  const first = edits[0];
  const rest = insert.indexOf('\n');
  if (rest < 0 || edits.length === 1) first.insert = insert;
  else {
    first.insert = insert.slice(0, rest);
    edits.at(-1)!.insert = insert.slice(rest);
  }
  return edits;
}
