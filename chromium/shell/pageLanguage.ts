/**
 * The language of a Flecha page. Imported before anything else on the page: it translates the
 * page's HTML and sets the language t() uses, so the code after it only ever knows one.
 *
 * The background says which language it is (language.ts). It is kept in localStorage, which can
 * be read right away, before the background answers; in another language, the page loads again.
 */
import { isLanguage, language, languageFor, setLanguage, t } from '../shared/i18n';
import { on } from './client';
import { pageTexts, type PageNode } from './lib/pageText';

const KEY = 'language';

function saved() {
  try {
    const value = localStorage.getItem(KEY);
    return isLanguage(value) ? value : undefined;
  } catch {
    // Private storage can be unavailable.
    return undefined;
  }
}

function translatePage() {
  document.documentElement.lang = language();
  if (language() === 'en') return;
  for (const { text, attribute, element, nodes } of pageTexts(document.documentElement as unknown as PageNode)) {
    const translated = t(text);
    if (translated === text) continue;
    if (attribute) {
      (element as unknown as Element).setAttribute(attribute, translated);
      continue;
    }
    const [first, last] = [nodes[0] as unknown as Text, nodes.at(-1) as unknown as Text];
    const elements = nodes.filter((node) => node.nodeType === Node.ELEMENT_NODE) as unknown as Element[];
    // The space between the words and an icon beside them stays.
    const [before] = /^\s*/.exec(first.data)!;
    const [after] = /\s*$/.exec(last.data)!;
    const parts = translated.split(/\{(\d+)\}/).map((part, i) => (i % 2 ? elements[Number(part)] : part));
    first.before(before, ...parts, after);
    for (const node of nodes as unknown as ChildNode[]) if (node.nodeType !== Node.ELEMENT_NODE) node.remove();
  }
}

setLanguage(languageFor(saved(), chrome.i18n.getUILanguage()));
translatePage();

let busy = () => false;
/** While `fn` says so (something isn't saved), the page keeps its language; it changes the next time it opens. */
export const keepLanguageWhile = (fn: () => boolean) => void (busy = fn);

on('language', (next: string) => {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // As above.
  }
  // Only once it is saved, or the page would come back the same and load again for ever.
  if (next !== language() && saved() === next && !busy()) location.reload();
});
