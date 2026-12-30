/**
 * The addresses in a stylesheet, and the stylesheet with them replaced. css-tree's tokenizer finds
 * them and everything else stays as it was written: a full parse would print the sheet again its
 * own way, and drop what it doesn't know.
 *
 * What is neither on the web nor in the sheet itself goes: from the disk, `file://server/a.png` and
 * `//server/a.png` would have Windows sign in to that server with the person's account.
 */
import { tokenize, tokenTypes as T } from 'css-tree/tokenizer';
import { ident, string, url } from 'css-tree/utils';
import type { CopyRef } from '../shared/siteCopy';

interface CssRef extends CopyRef {
  start: number;
  end: number;
  /** `url(a.png)` is one token, address and all; elsewhere the address is a string. */
  bare: boolean;
}

export interface Css {
  refs: CopyRef[];
  /** The sheet with each address as `local` gives it, or in full where it gives none. */
  write(local: (ref: CopyRef) => string | undefined): string;
}

export function readCss(css: string, base: string): Css {
  const found: CssRef[] = [];
  /** @font-face rules' fonts, by rule. */
  const faces: CssRef[][] = [];
  const calls: string[] = [];
  const changes: Array<[number, number, string]> = [];
  let at = '';
  let charset = -1;

  const add = (address: string, start: number, end: number, bare: boolean) => {
    // Inside @namespace an address is only a name, and #id is this document's own.
    if (at === 'namespace' || !address || address.startsWith('#')) return;
    const full = URL.parse(address, base);
    if (full?.protocol === 'data:') return;
    if (!full || !/^https?:$/.test(full.protocol)) return void changes.push([start, end, bare ? 'url(data:,)' : '"data:,"']);
    const ref: CssRef = { url: full.href, kind: at === 'import' ? 'style' : at === 'font-face' ? 'font' : 'image', start, end, bare };
    found.push(ref);
    if (at === 'font-face') faces.at(-1)!.push(ref);
  };

  tokenize(css, (type: number, start: number, end: number) => {
    const text = css.slice(start, end);
    if (type === T.AtKeyword) {
      at = ident.decode(text.slice(1)).toLowerCase();
      if (at === 'font-face') faces.push([]);
      if (at === 'charset') charset = start;
    } else if (type === T.Semicolon && at !== 'font-face') {
      // The copy is written in UTF-8, whatever the original was in.
      if (at === 'charset') changes.push([charset, end, '']);
      at = '';
    } else if (type === T.RightCurlyBracket) at = '';
    else if (type === T.LeftCurlyBracket && at !== 'font-face') at = '';
    else if (type === T.Function) {
      const name = ident.decode(text.slice(0, -1)).toLowerCase();
      calls.push(name);
      // `u\72l(` is url( to a browser, which then reads what follows another way than the tokenizer did.
      if (name === 'url' && text.includes('\\')) changes.push([start, end, 'none(']);
    } else if (type === T.LeftParenthesis) calls.push('');
    else if (type === T.RightParenthesis) calls.pop();
    else if (type === T.Url) add(url.decode(text), start, end, true);
    else if (type === T.String) {
      const call = calls.at(-1);
      if (call === 'url' || call === 'src' || call === 'image-set' || call === '-webkit-image-set' || (at === 'import' && call === undefined)) {
        add(string.decode(text), start, end, false);
      } else if (at !== 'namespace' && leaves(string.decode(text))) {
        // A variable can carry it to an image-set() elsewhere.
        changes.push([start, end, '""']);
      }
    }
  });

  // A font is offered in several formats, for old browsers: Flecha takes the woff2.
  const spare = new Set(faces.flatMap((face) => (face.some(isWoff2) ? face.filter((ref) => !isWoff2(ref)) : [])));
  return {
    refs: found.filter((ref) => !spare.has(ref)).map(({ url, kind }) => ({ url, kind })),
    write(local) {
      let out = '';
      let from = 0;
      const edits = [
        ...found.map((ref) => {
          const to = (spare.has(ref) ? undefined : local(ref)) ?? ref.url;
          return [ref.start, ref.end, ref.bare ? url.encode(to) : string.encode(to)] as const;
        }),
        ...changes,
      ].sort((a, b) => a[0] - b[0]);
      for (const [start, end, text] of edits) {
        // Inside something that went already.
        if (start < from) continue;
        out += css.slice(from, start) + text;
        from = end;
      }
      return out + css.slice(from);
    },
  };
}

/** Whether a string would lead to the disk or another machine if it were taken for an address. Browsers skip line ends and leading blanks in one. */
const leaves = (text: string) => /^[\0- ]*(file:|[\\/]{2}[^\\/\s])/i.test(text.replace(/[\t\r\n]/g, ''));

const isWoff2 = (ref: CopyRef) => /\.woff2$/i.test(new URL(ref.url).pathname);
