/**
 * The one-time code in what you copied: the code alone ("123 456"), or the message it came in
 * ("Your code is 123456."). Digits only, four to eight of them: whatever else you may have
 * copied, a password above all, must not land in a page.
 */
// Not part of a longer number, a word, a date, a price or a phone or card number.
const CODE =
  /(?<![\p{L}\d]|\d[.,:/ -]|[€$£] ?)(?:\d{4,8}(?!\p{L}|[.,:/-]?\d| \d{3})|(?:\d{3}[ -]\d{3}|\d{4}[ -]\d{4})(?!\p{L}|[.,:/ -]?\d))/gu;
/** What a message calls it, in the languages closest to hand; German glues words before it. */
const WORD = /(?:code|codice|código)\b|\b(?:pin|otp)\b/giu;
/** Longer than this is no message with a code, and a word further than that is about something else. */
const MESSAGE = 1000;
const NEAR = 80;

export function codeIn(copied: string): string | undefined {
  const text = copied.trim();
  if (text.length > MESSAGE) return undefined;
  const codes = [...text.matchAll(CODE)].map((m) => ({ digits: m[0].replace(/\D/g, ''), start: m.index, end: m.index + m[0].length }));
  // On its own, or as Google writes it: "G-123456".
  if (codes.length === 1 && /^(?:[A-Z]-)?[\d -]+$/.test(text)) return codes[0].digits;
  const words = [...text.matchAll(WORD)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const far = (code: (typeof codes)[number]) => Math.min(...words.map((word) => Math.max(word.start - code.end, code.start - word.end)));
  const nearest = codes.sort((a, b) => far(a) - far(b))[0];
  return nearest && far(nearest) <= NEAR ? nearest.digits : undefined;
}
