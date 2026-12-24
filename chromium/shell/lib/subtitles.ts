/**
 * Subtitle files as they are found: SRT, WebVTT or ASS, in whatever encoding. media-captions
 * reads the formats; here is what comes before it (bytes to text) and the language names.
 */
import { parseText } from 'media-captions';

/** Encodings of subtitles that aren't Unicode, by language (ISO 639-1); Western European otherwise. */
const ENCODINGS: Record<string, string> = {
  ru: 'windows-1251', uk: 'windows-1251', bg: 'windows-1251', sr: 'windows-1251', mk: 'windows-1251', be: 'windows-1251',
  pl: 'windows-1250', cs: 'windows-1250', sk: 'windows-1250', hu: 'windows-1250', ro: 'windows-1250', hr: 'windows-1250', sl: 'windows-1250', bs: 'windows-1250', sq: 'windows-1250',
  el: 'windows-1253', tr: 'windows-1254', he: 'windows-1255', ar: 'windows-1256', fa: 'windows-1256', lt: 'windows-1257', lv: 'windows-1257', et: 'windows-1257', vi: 'windows-1258', th: 'windows-874',
  zh: 'gb18030', ja: 'shift_jis', ko: 'euc-kr',
};

/** ISO 639-2's bibliographic codes and OpenSubtitles' own, which Intl doesn't know. */
const OTHER_CODES: Record<string, string> = {
  alb: 'sq', arm: 'hy', baq: 'eu', bur: 'my', chi: 'zh', cze: 'cs', dut: 'nl', fre: 'fr', geo: 'ka', ger: 'de', gre: 'el', ice: 'is', mac: 'mk', may: 'ms', per: 'fa', rum: 'ro', slo: 'sk', tib: 'bo', wel: 'cy',
  pob: 'pt-BR', pb: 'pt-BR', zht: 'zh-Hant', zhe: 'zh', scc: 'sr', scr: 'hr',
};

/** "eng", "fre" or "pt-br" as a language tag; undefined when it is no language code. */
export function languageTag(lang: string): string | undefined {
  const code = lang.trim().toLowerCase().replace('_', '-');
  if (OTHER_CODES[code]) return OTHER_CODES[code];
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(code)) return undefined;
  try {
    return Intl.getCanonicalLocales(code)[0];
  } catch {
    return undefined;
  }
}

/** A language's name for a menu, in the interface's language; whatever the add-on said if it is no code. */
export function languageName(lang: string, locale: string): string {
  const tag = languageTag(lang);
  if (!tag) return lang;
  const name = new Intl.DisplayNames([locale], { type: 'language' }).of(tag) ?? lang;
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

/** The text of a subtitle file: Unicode if it is, else what its language was usually written in. */
export function decodeSubtitles(bytes: Uint8Array<ArrayBuffer>, lang: string): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder(ENCODINGS[languageTag(lang)?.split('-')[0] ?? ''] ?? 'windows-1252').decode(bytes);
  }
}

export interface Line {
  start: number;
  end: number;
  text: string;
}

const formatOf = (text: string) => (/^\s*WEBVTT/.test(text) ? 'vtt' : /^\s*\[Script Info\]/i.test(text) || /^Dialogue:/m.test(text) ? 'ass' : 'srt');

/** The lines of a subtitle file, with nothing but <i>, <b> and <u> left of their styling. */
export async function parseSubtitleFile(file: string): Promise<Line[]> {
  const text = file.replace(/\r\n?/g, '\n');
  const { cues } = await parseText(text, { type: formatOf(text) });
  return cues.flatMap((cue) => {
    const line = cue.text
      // ASS overrides, which some SRT files carry too.
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N/gi, '\n')
      .replace(/<(?!\/?[ibu]>)[^>]*>/gi, '')
      // What is left is WebVTT for the browser, where a lone < or & would swallow words.
      .replace(/&(?!(?:amp|lt|gt|nbsp|lrm|rlm);)/g, '&amp;')
      .replace(/<(?!\/?[ibu]>)/gi, '&lt;')
      .trim();
    return line && cue.endTime > cue.startTime ? [{ start: cue.startTime, end: cue.endTime, text: line }] : [];
  });
}
