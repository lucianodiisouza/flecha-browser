/**
 * Text in any script: names cut without breaking an emoji or an accent, searches that don't mind
 * accents, and addresses shown in the letters people read ("пример.рф", not "xn--e1afmkfd.xn--p1ai").
 */
import { IDN_DOMAINS } from './idnDomains.ts';

// ---- names -----------------------------------------------------------------------

const segmenter = new Intl.Segmenter();
/** What a reader counts as characters: 👩‍💻, 🇨🇭 and é are one each, whatever they are made of. */
const graphemes = (text: string) => Array.from(segmenter.segment(text), (s) => s.segment);

export const firstGrapheme = (text: string | undefined) => graphemes(text?.trim() ?? '')[0] as string | undefined;
export const lastGrapheme = (text: string | undefined) => graphemes(text?.trim() ?? '').at(-1);

/** At most `max` UTF-16 units, as `slice` counts them, ending on a whole character. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (const { index, segment } of segmenter.segment(text)) {
    if (index + segment.length > max) break;
    end = index + segment.length;
  }
  return text.slice(0, end);
}

/** The letter that stands for a name with no icon: "É" for "école", "🎬" for "🎬 Films", "中" for "中文.com". */
export function initial(name: string, { letters = false } = {}): string {
  const first = firstGrapheme(letters ? name.replace(/^[^\p{L}\p{N}]+/u, '') : name);
  if (!first) return '•';
  const capital = first.toUpperCase();
  // "ß" has no capital of its own: "SS" is two letters.
  return graphemes(capital).length > 1 ? first : capital;
}

// ---- search ----------------------------------------------------------------------

/** Letters that no accent can be taken off: they are letters of their own. */
const PLAIN: Record<string, string> = { ß: 'ss', œ: 'oe', æ: 'ae', ø: 'o', ł: 'l', đ: 'd', ð: 'd', ħ: 'h', ŧ: 't', þ: 'th', ı: 'i' };

/** The text as a search compares it: no capitals, accents or full-width forms. */
export const fold = (text: string) =>
  /^[\x20-\x7e]*$/.test(text)
    ? text.toLowerCase()
    : text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/(?![\x20-\x7eー])\p{Diacritic}/gu, '')
        .replace(/[ßœæøłđðħŧþı]/g, (letter) => PLAIN[letter]);

/** Whether any of the texts has what is searched for; an address also matches as it reads. */
export function finder(query: string): (...texts: Array<string | undefined>) => boolean {
  const asked = query.trim();
  const wanted = fold(asked);
  if (!asked) return () => true;
  // Only accents: nothing is left to compare without them.
  if (!wanted) return (...texts) => texts.some((text) => text?.includes(asked));
  return (...texts) => texts.some((text) => text && (fold(text).includes(wanted) || (ENCODED.test(text) && fold(readableUrl(text)).includes(wanted))));
}

// ---- addresses -------------------------------------------------------------------

const ENCODED = /%[89a-f]|xn--/i;

/** The letters a label after `xn--` stands for (RFC 3492). */
function fromPunycode(label: string): string {
  const dash = label.lastIndexOf('-');
  const out = Array.from(dash > 0 ? label.slice(0, dash) : '', (c) => c.codePointAt(0)!);
  let code = 128;
  let at = 0;
  let bias = 72;
  for (let next = dash > 0 ? dash + 1 : 0; next < label.length; ) {
    const before = at;
    for (let weight = 1, k = 36; ; k += 36) {
      const digit = parseInt(label[next++] ?? '', 36);
      if (Number.isNaN(digit)) throw new RangeError('Not punycode');
      // Punycode counts a to z, then 0 to 9; base 36 the other way round.
      const value = digit < 10 ? digit + 26 : digit - 10;
      at += value * weight;
      const threshold = Math.min(Math.max(k - bias, 1), 26);
      if (value < threshold) break;
      weight *= 36 - threshold;
    }
    const length = out.length + 1;
    let delta = Math.floor((at - before) / (before === 0 ? 700 : 2));
    delta += Math.floor(delta / length);
    let k = 0;
    for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
    bias = k + Math.floor((36 * delta) / (delta + 38));
    code += Math.floor(at / length);
    at %= length;
    out.splice(at++, 0, code);
  }
  return String.fromCodePoint(...out);
}

/** The scripts Unicode recommends for names (UAX #31). A name in any other keeps its encoded form: too few people could tell its letters apart. */
const SCRIPTS = (
  'Latin Cyrillic Greek Armenian Georgian Hebrew Arabic Thaana Devanagari Bengali Gurmukhi Gujarati Oriya Tamil Telugu Kannada Malayalam ' +
  'Sinhala Thai Lao Tibetan Myanmar Khmer Ethiopic Han Hiragana Katakana Bopomofo Hangul'
)
  .split(' ')
  .map((name) => ({ name, letter: new RegExp(`\\p{Script=${name}}`, 'u') }));
const scriptOf = (char: string) => (char === 'ー' ? 'Katakana' : SCRIPTS.find(({ letter }) => letter.test(char))?.name);

/** Scripts that one name may mix. */
const TOGETHER = [
  ['Latin', 'Han', 'Hiragana', 'Katakana'],
  ['Latin', 'Han', 'Bopomofo'],
  ['Latin', 'Han', 'Hangul'],
];
/** Next to Latin letters, these pass for punctuation or for one of them. */
const LIKE_LATIN_IN_CJK = /[一丨丶丿乙亅工口卜ノソゾンーへヘトロニエ二三十]/;
/** The Latin letters European and Vietnamese names use, without those that pass for another: ı, ĸ, ſ, þ, ð. */
const LATIN = /^[a-z0-9ß-ïñ-öø-ýÿāăąćĉċčďđēĕėęěĝğġģĥħĩīĭįĵķĺļľłńņňōŏőŕŗřśŝşšţťŧũūŭůűųŵŷźżžơưșțạ-ỹ-]+$/;
/** Whole words can be made of these that read as Latin ones: "сасао" is all Cyrillic. */
const LIKE_LATIN = /^[0-9\-аысԁеԍһіюјкӏорԗԛѕԝхуъьҽпгѵѡαικνρυωηοτγεσςχագզէլհյոսւօցქიოყძხჽჿሀሁሠሰስበተነከዐዕጠፐทนบพรเแดลปฟม]+$/;
/** Names worth an imitation with an accent: "paypál" keeps its encoded form. */
const IMITATED = new Set(
  (
    'adobe airbnb aliexpress alibaba amazon ameli americanexpress apple barclays binance bing bitwarden blockchain bnpparibas booking cloudflare coinbase ' +
    'creditagricole credit-agricole dhl discord docusign dropbox ebay epicgames etsy facebook fedex figma github gitlab gmail godaddy google hotmail hsbc icloud ' +
    'impots instagram kraken laposte labanquepostale ledger linkedin mastercard messenger metamask microsoft mozilla namecheap netflix nintendo notion office ' +
    'office365 openai orange outlook paypal pinterest playstation postfinance proton protonmail raiffeisen reddit revolut roblox samsung santander shopify signal ' +
    'skype slack snapchat societegenerale spotify steam steamcommunity steampowered stripe swisscom telegram temu tiktok trezor twint twitch twitter ubs ups usps ' +
    'visa walmart wechat wellsfargo whatsapp wikipedia wise wordpress yahoo youtube zoom'
  ).split(' '),
);

/** Whether a site's name can be shown in its own letters without passing for another site's. */
function safeLabel(label: string, domain: string): boolean {
  if (/^[a-z0-9-]*$/.test(label)) return true;
  const scripts = new Set<string | undefined>();
  for (const char of label) if (!/[0-9-]/.test(char)) scripts.add(scriptOf(char));
  if (scripts.has(undefined)) return false;
  const used = [...scripts] as string[];
  if (used.length > 1 && !TOGETHER.some((set) => used.every((script) => set.includes(script)))) return false;
  if (used.length > 1 && scripts.has('Latin')) return /^[^\u0080-\u024f\u1e00-\u1eff]+$/.test(label) && !LIKE_LATIN_IN_CJK.test(label);
  if (scripts.has('Latin')) return LATIN.test(label) && ![label, ...label.split('-')].some((word) => /[^a-z0-9-]/.test(word) && IMITATED.has(fold(word)));
  // Under a domain of the same kind of letters, nobody expects Latin ones.
  return IDN_DOMAINS.has(domain) || !LIKE_LATIN.test(label);
}

const shownHosts = new Map<string, string>();

/**
 * A host in the letters it was registered in. It stays in its encoded form where it could pass for
 * another site: mixed scripts, letters that look Latin, a well-known name with an accent.
 */
export function readableHost(host: string): string {
  if (!host.includes('xn--')) return host;
  const known = shownHosts.get(host);
  if (known !== undefined) return known;
  const [, name, port] = /^(.*?)(:\d+)?$/s.exec(host)!;
  let shown = host;
  try {
    const labels = name.split('.').map((label) => (label.startsWith('xn--') ? fromPunycode(label.slice(4)) : label));
    const domain = labels.at(-1) || labels.at(-2)!;
    const read = labels.join('.');
    if (labels.every((label) => safeLabel(label, domain)) && new URL(`http://${read}`).hostname === name) shown = read + (port ?? '');
  } catch {
    // Not an encoding of anything.
  }
  if (shownHosts.size > 2000) shownHosts.clear();
  shownHosts.set(host, shown);
  return shown;
}

/** Characters that can't be seen, or that pass for the parts of an address or the browser's padlock. */
const HIDDEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800⁄∕╱⧸⫻／？＃🔏🔐🔒🔓]/u;

/** An encoded path in letters. What isn't UTF-8, or couldn't be seen, stays encoded. */
function readText(text: string): string {
  return text.replace(/(?:%[89a-f][0-9a-f])+/gi, (run) => {
    try {
      return Array.from(decodeURIComponent(run), (char) => (HIDDEN.test(char) ? encodeURIComponent(char) : char)).join('');
    } catch {
      return run;
    }
  });
}

const RIGHT_TO_LEFT = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Thaana}]/u;
const sameCase = (url: string) => url.replace(/%[0-9a-f]{2}/gi, (code) => code.toUpperCase());

/** An address as people read it. Loading it opens the same page as the encoded one. */
export function readableUrl(url: string): string {
  if (!ENCODED.test(url)) return url;
  const [, start, host, rest] = /^((?:https?|ftp|file):\/\/(?:[^/?#]*@)?)([^/?#]*)(.*)$/is.exec(url) ?? [];
  if (rest === undefined) return url;
  const site = readableHost(host);
  // The path would run into a host written right to left.
  const read = start + site + (RIGHT_TO_LEFT.test(site) ? rest : readText(rest));
  try {
    return sameCase(new URL(read).href) === sameCase(new URL(url).href) ? read : url;
  } catch {
    return url;
  }
}

/** A host as addresses carry it: "München.de" → "xn--mnchen-3ya.de". */
export function plainHost(host: string): string {
  if (/^[\x00-\x7f]*$/.test(host)) return host.toLowerCase();
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return host.toLowerCase();
  }
}

/** A path to compare with another, however either was written: "/wiki/%C3%89conomie" and "/wiki/économie". */
export const plainPath = (path: string) => readText(path).normalize('NFC').toLowerCase();

/** Whether what was typed starts with a site's name whose domain isn't in plain letters: "пример.рф", "例え。コム/a". */
export function endsInIdnDomain(typed: string): boolean {
  const name = /^[^/?#:@\s]+/.exec(typed)?.[0] ?? '';
  if (!/[^\x00-\x7f]|xn--/i.test(name)) return false;
  const host = plainHost(name).replace(/\.$/, '');
  const domain = host.slice(host.lastIndexOf('.') + 1);
  if (domain === host || !domain || host.startsWith('.')) return false;
  // The full stop of Chinese and Japanese keyboards ends sentences too, so only before the usual domains.
  if (/^[a-z]+$/.test(domain)) return /[。．｡](com|net|org|cn|jp|tw|hk|kr)\.?$/i.test(name);
  try {
    return domain.startsWith('xn--') && IDN_DOMAINS.has(fromPunycode(domain.slice(4)));
  } catch {
    return false;
  }
}
