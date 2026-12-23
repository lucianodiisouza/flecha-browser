/**
 * Slate copies and pastes its text as a tree of its own. Changing words in that tree, rather than on
 * screen, keeps its bold, links and kinds of paragraph, and Undo takes it back in one step.
 */
import type { editsFor, Line } from './richText';
import type { Change } from './wordDiff';

/** A run of text with its marks (`bold: true`…). */
interface Leaf {
  text: string;
}
/** A paragraph, a list, or a link inside a line. */
interface Block {
  children: SlateNode[];
  id?: unknown;
}
export type SlateNode = Leaf | Block;

const isLeaf = (node: SlateNode): node is Leaf => 'text' in node;
const leavesOf = (node: SlateNode): Leaf[] => (isLeaf(node) ? [node] : node.children.flatMap(leavesOf));
/** Paragraphs and lists with nothing left in them. */
const prune = (nodes: SlateNode[]): SlateNode[] =>
  nodes.filter((node) => {
    if (isLeaf(node)) return true;
    node.children = prune(node.children);
    return node.children.length > 0;
  });

/**
 * The tree with the changes made. Undefined when it doesn't hold the text that was read, or when a
 * line would have to be cut inside a link.
 */
export function editFragment(tree: SlateNode[], text: string, changes: Change[], edits: typeof editsFor): SlateNode[] | undefined {
  const lines: Line<Leaf>[] = [];
  /** The paragraph each line is in, and the list of nodes that one is in. */
  const places: Array<{ block: Block; among: SlateNode[] }> = [];
  const read = (among: SlateNode[]) => {
    for (const block of among) {
      if (isLeaf(block)) continue;
      // A line of text always starts with a run of it, if only an empty one.
      if (!block.children[0] || !isLeaf(block.children[0])) {
        read(block.children);
        continue;
      }
      const start = () => {
        places.push({ block, among });
        return lines[lines.push({ text: '', letters: [] }) - 1];
      };
      let line = start();
      for (const leaf of leavesOf(block)) {
        line.empty ??= { node: leaf, offset: 0 };
        for (let offset = 0; offset < leaf.text.length; offset++) {
          if (leaf.text[offset] === '\n') {
            line.end = { node: leaf, offset };
            line = start();
            line.empty = { node: leaf, offset: offset + 1 };
          } else {
            line.text += leaf.text[offset];
            line.letters.push({ node: leaf, offset });
          }
        }
      }
    }
  };
  read(tree);
  if (lines.map((l) => l.text).join('\n') !== text) return undefined;

  const drop = ({ block, among }: { block: Block; among: SlateNode[] }) => among.splice(among.indexOf(block), 1);
  for (const edit of edits(lines, changes) ?? [undefined]) {
    if (!edit) return undefined;
    const place = places[edit.line];
    if ('join' in edit) {
      const { end } = lines[edit.line];
      const next = places[edit.line + 1];
      if (end) end.node.text = end.node.text.slice(0, end.offset) + end.node.text.slice(end.offset + 1);
      else if (leavesOf(place.block).every((leaf) => !leaf.text)) {
        // An empty line goes, and the next one stays what it is.
        drop(place);
        places[edit.line] = next;
      } else {
        place.block.children.push(...next.block.children);
        drop(next);
      }
      continue;
    }
    const { node: leaf, offset, remove } = edit;
    const [first, ...rest] = edit.insert.split('\n');
    const after = leaf.text.slice(offset + remove);
    leaf.text = leaf.text.slice(0, offset) + first;
    if (!rest.length) {
      leaf.text += after;
      continue;
    }
    const { block, among } = place;
    const at = block.children.indexOf(leaf);
    if (at < 0) return undefined;
    const { id: _, ...kind } = block;
    const last = { ...kind, children: [{ ...leaf, text: rest.pop()! + after }, ...block.children.splice(at + 1)] };
    among.splice(among.indexOf(block) + 1, 0, ...rest.map((line) => ({ ...kind, children: [{ text: line }] })), last);
  }
  return prune(tree);
}
