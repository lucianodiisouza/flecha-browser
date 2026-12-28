/**
 * Runs in the page, only when help with writing is asked for (writingPage.ts injects it): finds the
 * text field the cursor was in, reads it, and later puts the new text in as if it had been typed or
 * pasted, so the page's own code sees it and Undo works. It lives in the extension's isolated world,
 * where the page can't see it, and remembers the field between the two.
 */
import { holdsSentences, isPrivateField } from '../lib/fieldRules';
import { editsFor, type Letter, type Line } from '../lib/richText';
import { editFragment } from '../lib/slateFragment';
import type { Change } from '../lib/wordDiff';
import { isPlain, patchedHtml, rangeOf, startsLine, stretches } from './patchCopy';

export type FieldAnswer =
  /**
   * `frame`: the cursor is in a frame of this page, which answers for itself. `drawn`: the page paints its
   * text as a picture. `unselected`: a code editor, which only gives what's selected in it.
   */
  | { kind: 'none' | 'frame' | 'drawn' | 'unselected' | 'private' | 'locked' | 'empty' }
  | { kind: 'field'; text: string; multiline: boolean; room?: number; language: string };
/** `odd`: the page took the text but changed it on the way. */
export type ReplaceAnswer = 'done' | 'changed' | 'gone' | 'refused' | 'odd';

type ValueField = HTMLInputElement | HTMLTextAreaElement;
interface Remembered {
  el: HTMLElement;
  /** All the field held when it was read, and the part to replace. */
  whole: string;
  start: number;
  end: number;
  /** A code editor: its text comes and goes through Copy and Paste. */
  code?: boolean;
}

const isValueField = (el: Element): el is ValueField => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** How the page hears about what's typed or pasted. */
const ABOUT = { bubbles: true, cancelable: true, composed: true };
let remembered: Remembered | undefined;

// ---- finding the field --------------------------------------------------------------------

/** The command bar and the writing window took the keyboard, but the page still knows which element had it. */
function focused(): Element | null {
  let el = document.activeElement;
  for (;;) {
    const inside: Element | null | undefined = el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el)?.activeElement : undefined;
    if (!inside) break;
    el = inside;
  }
  if (el && (isValueField(el) || (el instanceof HTMLElement && el.isContentEditable) || el instanceof HTMLIFrameElement || el.closest(CODE_EDITORS))) return el;
  // Some editors drop the focus with the window but keep their selection.
  const at = getSelection()?.anchorNode;
  const holder = at instanceof Element ? at : at?.parentElement;
  return holder instanceof HTMLElement && holder.isContentEditable ? holder : null;
}

/** The whole editor around an element being edited. */
function editor(el: HTMLElement): HTMLElement {
  while (el.parentElement?.isContentEditable) el = el.parentElement;
  return el;
}

function isPrivate(el: HTMLElement) {
  const labels = isValueField(el) ? [...(el.labels ?? [])].map((l) => l.textContent ?? '') : [];
  const attributes = ['name', 'id', 'aria-label', 'placeholder', 'title'].map((a) => el.getAttribute(a) ?? '');
  return isPrivateField({
    type: el instanceof HTMLInputElement ? el.type : '',
    autocomplete: el.getAttribute('autocomplete') ?? '',
    hints: [...attributes, ...labels],
    masked: (getComputedStyle(el) as CSSStyleDeclaration & { webkitTextSecurity?: string }).webkitTextSecurity !== 'none',
  });
}

/** Fields nobody sees: traps for robots, and the tiny one some code editors type through. */
function isHidden(el: HTMLElement) {
  const { width, height } = el.getBoundingClientRect();
  return width < 8 || height < 8 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}

// ---- code editors -------------------------------------------------------------------------

/** Monaco, Ace and the two CodeMirrors. They show their own drawing of the text, or only the lines on screen. */
const CODE_EDITORS = '.monaco-editor, .ace_editor, .CodeMirror, .cm-editor';
/** Google's editors paint the text and type through a frame nobody sees. */
const PAINTED = '.docs-texteventtarget-iframe';

/** What Copy would take from a code editor: its selection. Empty when nothing is selected. `line`: Monaco's cursor line, then. */
function copied(el: HTMLElement, line = false): string {
  if (el.isContentEditable && getSelection()?.isCollapsed) return '';
  // The old CodeMirror keeps its selection in the field it types through, and would answer Copy with the whole line.
  if (el.closest('.CodeMirror') && isValueField(el)) return line ? '' : el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0);
  const data = new DataTransfer();
  el.dispatchEvent(new ClipboardEvent('copy', { ...ABOUT, clipboardData: data }));
  // So does Monaco, but it says so.
  if (data.getData('vscode-editor-data').includes('"isFromEmptySelection":true') !== line) return '';
  return data.getData('text/plain').replace(/\r\n?/g, '\n');
}

/** A code editor whose text isn't all in the page, or has a part selected: only Copy knows. */
const needsCopy = (el: HTMLElement) => !!el.closest(CODE_EDITORS) && (!el.isContentEditable || !!el.querySelector('.cm-gap') || !getSelection()?.isCollapsed);

// ---- rich text ----------------------------------------------------------------------------

/** In a reply, what others wrote and the signature: not what is being written. */
const QUOTED = 'blockquote[type="cite"], .gmail_quote, .gmail_signature, .gmail_signature_prefix, #appendonsend, #divRplyFwdMsg, .moz-cite-prefix';
/** What an empty editor shows in grey: nobody wrote it. */
const PROMPTS = '[data-slate-placeholder], .cm-placeholder';
/** Placeholders some editors keep in empty lines. */
const INVISIBLE = /[\u200b\u2060\ufeff]/;

interface RichText {
  lines: Line<Node>[];
  text: string;
  /** Where the quoted message or the signature starts, if there's one. */
  own: number;
}

/** What an editor shows, line by line, with the place of each letter. */
function readRich(host: HTMLElement): RichText {
  const lines: Line<Node>[] = [];
  let line: Line<Node> | undefined;
  let own = -1;
  /** The invisible letter an editor keeps in an empty line, where its own typing would go. */
  let held: Letter<Node> | undefined;
  const current = () => (line ??= lines[lines.push({ text: '', letters: [] }) - 1]);
  const length = () => lines.reduce((sum, l) => sum + l.text.length + 1, 0);
  const add = (letter: string, at: Letter<Node>) => {
    current().text += letter;
    line!.letters.push(at);
  };
  /** Ends the line at `mark`, or with its paragraph. */
  const endLine = (mark?: Letter<Node>, place = mark) => {
    const ended = current();
    if (!ended.letters.length) ended.empty = held ?? place;
    ended.end = mark;
    line = held = undefined;
  };
  const readText = (node: Text) => {
    const collapse = getComputedStyle(node.parentElement ?? host).getPropertyValue('white-space-collapse') === 'collapse';
    for (let offset = 0; offset < node.data.length; offset++) {
      const letter = node.data[offset];
      if (INVISIBLE.test(letter)) held ??= { node, offset };
      else if (!collapse && letter === '\n') {
        endLine({ node, offset });
        // The line after it exists even when nothing follows.
        if (offset < node.data.length - 1) current();
      } else if (!collapse || !/[ \t\n\r]/.test(letter)) add(letter, { node, offset });
      else if (line?.text && !line.text.endsWith(' ')) add(' ', { node, offset });
    }
  };
  const readChildren = (parent: Node) => {
    for (const child of parent.childNodes) {
      if (child instanceof Text) readText(child);
      if (!(child instanceof HTMLElement) || child.matches(PROMPTS)) continue;
      const display = getComputedStyle(child).display;
      if (display === 'none') continue;
      if (own < 0 && child.matches(QUOTED)) own = length();
      if (child instanceof HTMLBRElement) {
        // It ends the line it's on. The last one of a block adds none after it, as on screen.
        endLine({ node: child, offset: 0 });
        continue;
      }
      const block = startsLine(display);
      if (block) line = held = undefined;
      const before = lines.length;
      readChildren(child);
      if (block) {
        // An empty paragraph is an empty line.
        if (lines.length === before && !child.childElementCount) endLine(undefined, { node: child, offset: 0 });
        line = held = undefined;
      }
    }
  };
  readChildren(host);
  const text = lines.map((l) => l.text).join('\n');
  return { lines, text, own: own < 0 ? text.length : Math.min(own, text.length) };
}

/** The lines between two places of the text, cut to them. */
function linesBetween({ lines }: RichText, start: number, end: number): Line<Node>[] {
  const found: Line<Node>[] = [];
  let at = 0;
  for (const line of lines) {
    const { text, letters } = line;
    const [from, to] = [Math.max(0, start - at), Math.min(text.length, end - at)];
    if (at <= end && at + text.length >= start) found.push({ ...line, text: text.slice(from, to), letters: letters.slice(from, to) });
    at += text.length + 1;
  }
  return found;
}

const selectionIn = (host: HTMLElement) => {
  const root = host.getRootNode() as Document | (ShadowRoot & { getSelection?(): Selection | null });
  return root.getSelection?.() ?? getSelection();
};

/** The selection's place in the editor's text, or undefined when nothing is selected there. */
function selectedPart(host: HTMLElement, rich: RichText): [number, number] | undefined {
  const selection = selectionIn(host);
  if (!selection?.rangeCount || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.commonAncestorContainer)) return undefined;
  let [start, end, at] = [-1, -1, 0];
  for (const { text, letters } of rich.lines) {
    for (const [i, { node, offset }] of letters.entries()) {
      if (range.comparePoint(node, offset) < 0 || range.comparePoint(node, offset + 1) > 0) continue;
      if (start < 0) start = at + i;
      end = at + i + 1;
    }
    at += text.length + 1;
  }
  return start < 0 ? undefined : [start, end];
}

// ---- reading ------------------------------------------------------------------------------

/** What the field holds, or why it can't be helped with. `again` reads the field remembered from before. */
function read(again: boolean): FieldAnswer {
  const found = again && remembered?.el.isConnected ? remembered.el : focused();
  remembered = undefined;
  if (!found) return { kind: 'none' };
  if (found instanceof HTMLIFrameElement) return { kind: found.matches(PAINTED) ? 'drawn' : 'frame' };
  const el = isValueField(found) ? found : editor(found as HTMLElement);
  if (isPrivate(el)) return { kind: 'private' };
  if (needsCopy(el)) return readCode(el);
  if (isHidden(el) || (el instanceof HTMLInputElement && !holdsSentences(el.type))) return { kind: 'none' };
  if (isValueField(el) && (el.readOnly || el.disabled)) return { kind: 'locked' };

  let whole: string;
  let part: [number, number] | undefined;
  let rich: RichText | undefined;
  if (isValueField(el)) {
    whole = el.value;
    if (el.selectionStart !== null && el.selectionEnd! > el.selectionStart) part = [el.selectionStart, el.selectionEnd!];
  } else {
    rich = readRich(el);
    whole = rich.text;
    part = selectedPart(el, rich);
  }
  if (!part || !whole.slice(...part).trim()) part = [0, rich ? rich.own : whole.length];
  const answer = keep(el, whole, part);
  if (answer.kind !== 'field' || !isValueField(el)) return answer;
  return {
    ...answer,
    multiline: !(el instanceof HTMLInputElement),
    room: el.maxLength >= 0 ? el.maxLength - (whole.length - answer.text.length) : undefined,
  };
}

function readCode(el: HTMLElement): FieldAnswer {
  if (isValueField(el) && (el.readOnly || el.disabled)) return { kind: 'locked' };
  const text = copied(el);
  return text ? keep(el, text, [0, text.length], true) : { kind: 'unselected' };
}

/** Remembers the part to replace, without the blank space around it, which stays as it is. */
function keep(el: HTMLElement, whole: string, [from, to]: [number, number], code = false): FieldAnswer {
  const text = whole.slice(from, to);
  const start = from + (text.length - text.trimStart().length);
  const end = Math.max(start, to - (text.length - text.trimEnd().length));
  if (!/\p{L}/u.test(whole.slice(start, end))) return { kind: 'empty' };
  remembered = { el, whole, start, end, code };
  return { kind: 'field', text: whole.slice(start, end), multiline: true, language: document.documentElement.lang };
}

// ---- replacing ----------------------------------------------------------------------------

const currentText = (el: HTMLElement) => (isValueField(el) ? el.value : readRich(el).text);
/** Editors turn some spaces into non-breaking ones, and a blank end of line may go. */
const loose = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ').replace(/ +$/gm, '').trim();

/** `changes` covers the text that was read, from its first letter to its last. */
async function replace(changes: Change[]): Promise<ReplaceAnswer> {
  if (!remembered) return 'gone';
  const { el, whole, start, end, code } = remembered;
  const text = changes.map((c) => c.after).join('');
  if (!el.isConnected) return 'gone';
  if (code) return replaceCode(el, whole, whole.slice(0, start) + text + whole.slice(end));
  const field = isValueField(el);
  if (isHidden(el) || (field ? el.readOnly || el.disabled : !el.isContentEditable)) return 'gone';
  if (currentText(el) !== whole) return 'changed';
  el.focus({ preventScroll: true });
  if (field) {
    el.setSelectionRange(start, end);
    // Not `el.value = …`: the page's code (React…) and Undo would both miss it.
    document.execCommand('insertText', false, text);
  } else {
    const lines = linesBetween(readRich(el), start, end);
    const slate = el.matches('[data-slate-editor]');
    const [first, last] = slate ? [0, lines.length - 1] : changedLines(el, lines, changes);
    const range = rangeOf(lines.slice(first, last + 1));
    const selection = selectionIn(el);
    if (!range || !selection) return 'gone';
    selection.removeAllRanges();
    selection.addRange(range);
    // Editors that keep their own copy of the text learn about the selection a moment later.
    await wait(120);
    if (currentText(el) !== whole) return 'changed';
    const now = text.split('\n');
    const region = now.slice(first, now.length - (lines.length - 1 - last)).join('\n');
    const taken = slate
      ? replaceInSlate(range.startContainer.parentElement ?? el, whole.slice(start, end), changes)
      : insertRich(el, linesBetween(readRich(el), start, end), [first, last], changes, region);
    if (!taken) return 'refused';
  }
  const wanted = loose(whole.slice(0, start) + text + whole.slice(end));
  // The page may take the text in its own time.
  for (let tries = 0; tries < 12; tries++) {
    await wait(50);
    if (!el.isConnected) return 'odd';
    if (loose(currentText(el)) === wanted) {
      remembered = undefined;
      return 'done';
    }
  }
  return currentText(el) === whole ? 'refused' : 'odd';
}

/** Pastes over the selection of a code editor, if it's still the text that was read. */
async function replaceCode(el: HTMLElement, whole: string, text: string): Promise<ReplaceAnswer> {
  el.focus({ preventScroll: true });
  await wait(80);
  if (copied(el) !== whole) return 'changed';
  const data = new DataTransfer();
  data.setData('text/plain', text);
  // Monaco looks for links in the paste, and without a list of them in the real clipboard, which takes the person's
  // permission. This list only has a comment.
  data.setData('text/uri-list', '#');
  const taken = !el.dispatchEvent(new ClipboardEvent('paste', { ...ABOUT, clipboardData: data }));
  // The old CodeMirror doesn't always empty its field. A locked one says so (read).
  const done = () => !!el.closest('.CodeMirror') || copied(el) !== whole;
  for (let tries = 0; taken && tries < 20; tries++) {
    await wait(50);
    if (!done()) continue;
    remembered = undefined;
    // The cursor is now at the end of what went in.
    const line = copied(el, true);
    return !line || line.includes(text.slice(text.lastIndexOf('\n') + 1).trim()) ? 'done' : 'odd';
  }
  // Monaco, locked, takes the paste and does nothing with it: the selection is still there.
  return 'refused';
}

/** The first and last lines that change: what's around them isn't touched at all. Both have letters, for a selection to hold on to. */
function changedLines(host: HTMLElement, lines: Line<Node>[], changes: Change[]): [number, number] {
  const kept = (change: Change | undefined) => (change?.same ? change.before.split('\n').length - 1 : 0);
  let first = kept(changes[0]);
  let last = Math.max(first, lines.length - 1 - kept(changes.at(-1)));
  // Lines come or go: from a plain paragraph on, what's left doesn't end up in the list or the heading that went.
  if (changes.some((c) => c.before.split('\n').length !== c.after.split('\n').length)) {
    let plain = first;
    while (plain >= 0 && !isPlain(host, lines[plain])) plain--;
    if (plain >= 0) first = plain;
  }
  while (first > 0 && !lines[first].letters.length) first--;
  while (last < lines.length - 1 && !lines[last].letters.length) last++;
  return [first, last];
}

/** Puts `text` in place of the lines from `first` to `last`. False, with nothing done, when that would cost them their formatting. */
function insertRich(host: HTMLElement, lines: Line<Node>[], [first, last]: [number, number], changes: Change[], text: string): boolean {
  const range = rangeOf(lines.slice(first, last + 1))!;
  const edits = editsFor(lines, changes);
  // Inside one run of text there's no formatting to keep.
  const oneRun = range.startContainer === range.endContainer && !text.includes('\n');
  const plain = host.contentEditable === 'plaintext-only' || !!host.closest(CODE_EDITORS);
  const html = oneRun || plain ? undefined : edits && patchedHtml(host, range, lines, edits);
  if (!html && !oneRun && !plain) return false;
  const data = new DataTransfer();
  data.setData('text/plain', text);
  if (html) data.setData('text/html', html);
  // An editor with its own idea of the text takes the paste (ProseMirror, Lexical, Quill): were the page changed behind
  // its back, it would go on with the old text.
  if (!paste(range.startContainer.parentElement ?? host, data)) return true;
  // Nobody did: a plain field, which the browser fills, with its own Undo.
  if (!html) return document.execCommand(text ? 'insertText' : 'delete', false, text);
  const parts = stretches(lines, first, last).map(([from, to]) => ({
    range: rangeOf(lines.slice(from, to + 1))!,
    // A line of one stretch that goes on into the next can't be done apart.
    edits: edits!.filter((edit) => edit.line >= from && edit.line <= to && !('join' in edit && edit.line === to)),
  }));
  if (parts.reduce((sum, part) => sum + part.edits.length, 0) !== edits!.length) return false;
  const pastes = parts.filter((part) => part.edits.length).map((part) => ({ part: part.range, html: patchedHtml(host, part.range, lines, part.edits) }));
  if (pastes.some((paste) => paste.html === undefined)) return false;
  // The last one first, which leaves the others where they are.
  for (const { part, html } of pastes.reverse()) {
    const selection = selectionIn(host)!;
    selection.removeAllRanges();
    selection.addRange(part);
    document.execCommand('insertHTML', false, html);
  }
  return true;
}

const SLATE = 'application/x-slate-fragment';
/** Slate gives its own tree of the text on Copy, and takes it back, changed, on Paste. False, with nothing done, when it can't be. */
function replaceInSlate(target: Element, text: string, changes: Change[]): boolean {
  const data = new DataTransfer();
  target.dispatchEvent(new ClipboardEvent('copy', { ...ABOUT, clipboardData: data }));
  const copy = data.getData(SLATE);
  const tree = copy && editFragment(JSON.parse(decodeURIComponent(atob(copy))), text, changes, editsFor);
  if (!tree) return false;
  const pasted = new DataTransfer();
  pasted.setData(SLATE, btoa(encodeURIComponent(JSON.stringify(tree))));
  return !paste(target, pasted);
}

/** What a paste goes through, in the page's eyes. False when an editor took it at the first step or the second. */
const paste = (target: Element, data: DataTransfer) =>
  target.dispatchEvent(new ClipboardEvent('paste', { ...ABOUT, clipboardData: data })) &&
  target.dispatchEvent(new InputEvent('beforeinput', { ...ABOUT, inputType: 'insertFromPaste', dataTransfer: data }));

(globalThis as { flechaWriting?: unknown }).flechaWriting ??= { read, replace };
