/**
 * Makes edits (lib/richText.ts) in a copy of what a rich text editor shows, for the copy to be
 * pasted over it in one go: one step to undo, and everything around the changed words as it was.
 */
import type { Edit, Line } from '../lib/richText';

/** Placeholders some editors keep in empty lines. */
const INVISIBLE = /[\u200b\u2060\ufeff]/g;
/** Things in a text that aren't text. */
const OBJECTS = 'br, img, svg, video, hr, input, table, [contenteditable="false"]';
/** What's pasted in one of these stays in it, paragraphs too. */
const SPECIAL = 'h1, h2, h3, h4, h5, h6, ul, ol, li, dl, blockquote, pre, table, tr, td, th';
const CELLS = /^(?:TABLE|TBODY|THEAD|TR|TD|TH)$/;

/** Whether an element with this display starts a line of its own. */
export const startsLine = (display: string) => !/^(?:inline|contents|ruby)/.test(display);
const br = () => document.createElement('br');

function nodesIn(root: Node, keep: (node: Node) => boolean = () => true): Node[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const found: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (keep(node)) found.push(node);
  return found;
}

/**
 * The stretches of lines the browser can paste over one by one. What it pastes in a heading or a list
 * stays inside, paragraphs too, so those that come before the first paragraph go by themselves.
 */
export function stretches(lines: Line<Node>[], first: number, last: number): Array<[number, number]> {
  const range = rangeOf(lines.slice(first, last + 1));
  const common = range?.commonAncestorContainer;
  if (!common || first === last || !(common instanceof Element) || common.matches('ul, ol')) return [[first, last]];
  /** The outermost heading, list… of the stretch that a line is in. */
  const boxOf = ({ letters }: Line<Node>) => {
    let box: Element | undefined;
    for (let el = letters[0]?.node.parentElement; el && el !== common; el = el.parentElement) if (el.matches(SPECIAL)) box = el;
    return box;
  };
  const box = boxOf(lines[first]);
  if (!box) return [[first, last]];
  let end = first;
  for (let i = first; i <= last; i++) if (lines[i].letters.length && box.contains(lines[i].letters[0].node)) end = i;
  let next = end + 1;
  while (next <= last && !lines[next].letters.length) next++;
  return next > last || end === last ? [[first, last]] : [...stretches(lines, first, end), ...stretches(lines, next, last)];
}

/** Whether a line is in a paragraph of its own, where what's pasted becomes paragraphs too. */
export function isPlain(host: HTMLElement, { letters }: Line<Node>) {
  const special = letters[0]?.node.parentElement?.closest(SPECIAL);
  return !!letters.length && (!special || !host.contains(special) || special === host);
}

/** From the first letter of the lines to the last. */
export function rangeOf(lines: Line<Node>[]): Range | undefined {
  const letters = lines.flatMap((l) => l.letters);
  const [first, last] = [letters[0], letters.at(-1)];
  if (!first || !last) return undefined;
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}

/** The part of `host` in `range`, with the edits made, as HTML. Undefined when they can't be made safely. */
export function patchedHtml(host: HTMLElement, range: Range, lines: Line<Node>[], edits: Edit<Node>[]): string | undefined {
  const common = range.commonAncestorContainer;
  let top = common instanceof HTMLElement ? common : common.parentElement!;
  const copy = document.createElement('div');
  copy.append(range.cloneContents());

  // Each node of the page and its twin in the copy.
  const twins = new Map<Node, Node>();
  const blocks = new Set<Node>();
  const isBlock = (el: Element) => startsLine(getComputedStyle(el).display);
  const live = nodesIn(top, (node) => range.intersectsNode(node));
  const copied = nodesIn(copy);
  if (live.length !== copied.length || live.some((node, i) => node.nodeName !== copied[i].nodeName)) return undefined;
  for (const [i, node] of live.entries()) {
    twins.set(node, copied[i]);
    if (node instanceof Element && isBlock(node)) blocks.add(copied[i]);
  }

  /** Puts the copy in copies of the elements around it, up to this one. */
  const wrapIn = (outer: HTMLElement) => {
    for (; outer !== host && outer.contains(top); top = top.parentElement!) {
      const around = top.cloneNode(false) as HTMLElement;
      around.append(...copy.childNodes);
      copy.append(around);
      if (isBlock(top)) blocks.add(around);
    }
  };
  // A new line in a paragraph makes a second paragraph: the copy needs the paragraph itself, not only what's in it.
  if (edits.some((edit) => 'insert' in edit && edit.insert.includes('\n'))) {
    let paragraph = top;
    while (paragraph !== host && !isBlock(paragraph)) paragraph = paragraph.parentElement!;
    wrapIn(paragraph);
  }
  // Nor do items go without their list.
  if (top.matches('ul, ol')) wrapIn(top);

  /** Where each line starts in the copy. */
  const heads = lines.map(({ letters, empty }) => twins.get((letters[0] ?? empty)?.node));
  const placeOf = ({ node, offset }: { node: Node; offset: number }) => offset - (node === range.startContainer ? range.startOffset : 0);
  const blockOf = (node: Node | null | undefined) => {
    while (node && node !== copy && !blocks.has(node)) node = node.parentNode;
    return node as Element | null | undefined;
  };
  /** Lines of the same element are parted by line breaks, others are elements of their own. */
  const isShared = (block: Element) => block === copy || CELLS.test(block.nodeName) || heads.filter((head) => blockOf(head) === block).length > 1;
  const isHollow = (el: Element) => !el.textContent!.replace(INVISIBLE, '').trim() && !el.querySelector(OBJECTS) && !nodesIn(el).some((node) => blocks.has(node));
  const dropHollow = (el: Element) => {
    while (el !== copy && isHollow(el)) {
      const parent = el.parentElement!;
      el.remove();
      el = parent;
    }
  };
  const paragraphLike = (block: Element, text: string) => {
    const el = block.cloneNode(false) as Element;
    el.removeAttribute('id');
    el.append(text || br());
    blocks.add(el);
    return el;
  };

  /** Takes `from` and what follows it out of its paragraph, into one of the same kind after it. */
  const splitAt = (from: Node, block: Element) => {
    for (let at = from; ; ) {
      const parent = at.parentElement!;
      const rest = parent.cloneNode(false) as Element;
      rest.removeAttribute('id');
      const moved: Node[] = [];
      for (let node: Node | null = at; node; node = node.nextSibling) moved.push(node);
      rest.append(...moved);
      parent.after(rest);
      at = rest;
      if (parent !== block) continue;
      blocks.add(rest);
      for (const el of [block, rest]) if (isHollow(el)) el.append(br());
      return rest;
    }
  };

  const write = (text: Text, offset: number, remove: number, insert: string) => {
    const parts = insert.split('\n');
    const last = parts.pop()!;
    if (!parts.length) return text.replaceData(offset, remove, insert);
    const tail = text.splitText(offset + remove);
    text.replaceData(offset, remove, parts.shift()!);
    tail.insertData(0, last);
    const block = blockOf(text)!;
    if (isShared(block)) tail.before(br(), ...parts.flatMap((part) => [part, br()]));
    else splitAt(tail, block).before(...parts.map((part) => paragraphLike(block, part)));
  };

  /** Puts text in an empty line, which holds a line break or nothing. */
  const fill = (place: Element, insert: string) => {
    const [first, ...rest] = insert.split('\n');
    const block = blockOf(place)!;
    const shared = isShared(block);
    if (shared) return place.before(first, ...rest.flatMap((part) => [br(), part]));
    if (place === block) place.append(first || br());
    else if (first) {
      const text = document.createTextNode(first);
      place.replaceWith(text);
      heads[heads.indexOf(place)] = text;
    }
    block.after(...rest.map((part) => paragraphLike(block, part)));
  };

  /** Brings the next line up to the end of this one. */
  const join = (line: number) => {
    const { letters, empty, end } = lines[line];
    const [here, head] = [blockOf(twins.get((letters.at(-1) ?? empty)?.node as Node)), heads[line + 1]];
    const there = blockOf(head);
    if (!here || !there || !head || (here !== there && (CELLS.test(here.nodeName) || CELLS.test(there.nodeName)))) return false;
    const mark = end && twins.get(end.node);
    if (mark instanceof Text) mark.deleteData(placeOf(end!), 1);
    else (mark as Element | undefined)?.remove();
    if (here !== there) {
      const around = here.contains(there);
      if (here !== copy && !around && isHollow(here)) dropHollow(here);
      else {
        const childOf = (parent: Node, node: Node) => {
          while (node.parentNode !== parent) node = node.parentNode!;
          return node;
        };
        const before = around ? childOf(here, there) : null;
        for (let node: Node | null = head === there ? there.firstChild : childOf(there, head); node && !blocks.has(node); ) {
          const next: Node | null = node.nextSibling;
          here.insertBefore(node, before);
          node = next;
        }
        dropHollow(there);
      }
    }
    if (!copy.contains(heads[line]!)) heads[line] = head;
    return true;
  };

  const touched: Text[] = [];
  for (const edit of edits) {
    if ('join' in edit) {
      if (!join(edit.line)) return undefined;
      continue;
    }
    const twin = twins.get(edit.node);
    if (twin instanceof Text) {
      write(twin, placeOf(edit), edit.remove, edit.insert);
      touched.push(twin);
    } else if (twin instanceof Element) fill(twin, edit.insert);
    else return undefined;
  }
  // A line left empty stays a line: without a break in it, it would have no height.
  for (const text of touched) {
    const block = blockOf(text);
    if (block && block !== copy && isHollow(block)) block.append(br());
  }
  return copy.innerHTML;
}
