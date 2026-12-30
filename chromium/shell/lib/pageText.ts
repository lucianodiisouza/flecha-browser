/**
 * The English in a page's HTML, for pageLanguage.ts to translate in place: settings.html and the
 * others are written in plain English and know nothing of languages.
 *
 * A sentence with elements in it is one text, `Click {0} to open it`, so a language can put them
 * where it needs them. The elements themselves stay the same nodes. Needs only the bits of the
 * DOM below, which the tests make themselves.
 */
export interface PageNode {
  nodeType: number;
  nodeName: string;
  childNodes: ArrayLike<PageNode>;
  /** Of a text node. */
  data?: string;
  getAttribute?(name: string): string | null;
}

export interface PageText {
  /** On one line, with `{0}`, `{1}`… for the elements in it. */
  text: string;
  /** The attribute it is in, if it isn't the element's content. */
  attribute?: string;
  element: PageNode;
  /** The nodes that make up the text, first to last. */
  nodes: PageNode[];
}

const ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'data-tip'];
const SKIPPED = new Set(['SCRIPT', 'STYLE']);
const TEXT = 3;
const ELEMENT = 1;

const written = (node: PageNode) => node.nodeType === TEXT && /\S/.test(node.data ?? '');

export function pageTexts(element: PageNode): PageText[] {
  const found: PageText[] = [];
  if (SKIPPED.has(element.nodeName.toUpperCase())) return found;
  for (const attribute of ATTRIBUTES) {
    const text = element.getAttribute?.(attribute);
    if (text) found.push({ text, attribute, element, nodes: [] });
  }
  const children = Array.from(element.childNodes);
  const first = children.findIndex(written);
  if (first >= 0) {
    // Icons and keys before or after the words aren't part of them.
    const nodes = children.slice(first, children.findLastIndex(written) + 1);
    let elements = 0;
    const text = nodes.map((node) => (node.nodeType === TEXT ? node.data : node.nodeType === ELEMENT ? `{${elements++}}` : '')).join('');
    found.push({ text: text.replace(/\s+/g, ' ').trim(), element, nodes });
  }
  for (const child of children) if (child.nodeType === ELEMENT) found.push(...pageTexts(child));
  return found;
}
