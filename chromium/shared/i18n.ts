/**
 * Flecha's interface in other languages than English. The English text is the key: t('Copy Link')
 * gives it in the current language, or as it is while nobody has translated it. A language is one
 * file (fr.ts). A page speaks one language from start to end (shell/pageLanguage.ts); the
 * background changes when Settings does (shell/language.ts).
 *
 * Only Flecha's own words go through here, never a tab's title or a name somebody typed.
 */
import { fr, frMessages } from './fr.ts';

type Texts = Readonly<Record<string, string>>;
type Values = Record<string, string | number>;

const TRANSLATIONS = {
  fr: { texts: fr as Texts, messages: frMessages as Texts },
};

export type Language = 'en' | keyof typeof TRANSLATIONS;

let current: Language = 'en';
export const language = () => current;

/** Changes the language of this page or background. Returns whether it was another one. */
export function setLanguage(language: Language) {
  // It may come from a state file: what isn't a language would stop every t() and Intl.
  const next = isLanguage(language) ? language : 'en';
  const changed = next !== current;
  current = next;
  return changed;
}

export const isLanguage = (value: unknown): value is Language => value === 'en' || (typeof value === 'string' && Object.hasOwn(TRANSLATIONS, value));

/** The language to show: the one chosen in Settings, else the system's ("fr-CH"), else English. */
export function languageFor(chosen: Language | undefined, system: string): Language {
  const own = system.toLowerCase().split(/[-_]/)[0];
  if (isLanguage(chosen)) return chosen;
  return isLanguage(own) ? own : 'en';
}

/** For dates and numbers: the system's own variant of the current language ("fr-CH"), if it is one. */
export function locale(): string {
  const system = globalThis.navigator?.language ?? '';
  return system.toLowerCase().split('-')[0] === current ? system : current;
}

function lookup(text: string, kind: 'texts' | 'messages' = 'texts', to = current): string | undefined {
  // Not one this version has, say from the state file of a later one: English.
  const texts = to !== 'en' && isLanguage(to) ? TRANSLATIONS[to][kind] : undefined;
  // hasOwn: a word like "constructor" isn't Object.prototype's.
  return texts && Object.hasOwn(texts, text) ? texts[text] : undefined;
}

const fill = (text: string, values: Values) => text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : whole));

/** `text` in the current language (or in `to`), with `{name}` replaced by `values.name`. */
export function t(text: string, values: Values = {}, to = current): string {
  return fill(lookup(text, 'texts', to) ?? text, values);
}

const isOne = (n: number, of: Language) => new Intl.PluralRules(of).select(n) === 'one';

/** A count in words: tn('{n} tab', '{n} tabs', 3). French says "0 onglet" where English says "0 tabs", so give both `{n}`. */
export function tn(one: string, many: string, n: number, values: Values = {}): string {
  const text = lookup(isOne(n, current) ? one : many) ?? (isOne(n, 'en') ? one : many);
  return fill(text, { n: n.toLocaleString(locale()), ...values });
}

const patterns = new Map<string, RegExp>();
function patternOf(text: string) {
  let pattern = patterns.get(text);
  if (!pattern) {
    const parts = text.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    patterns.set(text, (pattern = new RegExp(`^${parts.join('(.+?)')}$`, 's')));
  }
  return pattern;
}

/**
 * A whole sentence made elsewhere, in English with its names already in it: the native host's
 * warnings, what a coding agent is doing, "Delete “Work”?". Matched against the language's `messages`.
 */
export const tMessage = (message: string): string => lookup(message) ?? sentence(message);

function sentence(message: string): string {
  const same = lookup(message, 'messages');
  if (same !== undefined || current === 'en') return same ?? message;
  for (const [text, translated] of Object.entries(TRANSLATIONS[current].messages)) {
    const found = text.includes('{') && patternOf(text).exec(message);
    if (!found) continue;
    const names = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    // A part can be a message too: "Couldn’t read {what}: {message}". Between quotes, it is a name.
    return fill(translated, Object.fromEntries(names.map((name, i) => [name, text.includes(`“{${name}}”`) ? found[i + 1] : sentence(found[i + 1])])));
  }
  return message;
}

/** A command of the command bar in the current language. Its English words still find it, and so do words without their accents. */
export function translateCommand<T extends { label: string; keywords: string }>(command: T): T {
  const label = t(command.label);
  const words = `${command.label} ${command.keywords} ${label} ${t(command.keywords)}`.replaceAll('’', "'");
  // "l'archive" is found by "archive" too.
  const keywords = [words, words.replaceAll("'", ' ')].flatMap((w) => [w, fold(w)]).join(' ');
  return { ...command, label, keywords };
}

/** For searching: "Réglages" is found by "reglages". */
export const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
