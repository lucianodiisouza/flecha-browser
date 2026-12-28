/**
 * Which fields of a page sign you in, and which take a new password: what the key in the address
 * bar goes by (features/signInFields.ts reads the page, this decides). A site's own hints
 * (`autocomplete`) come first; without them, the number of password fields and their names.
 */
import type { SignInKind } from '../../shared/types';

export interface FieldInfo {
  /** The input's type: "password", "text", "email", "tel"… */
  type: string;
  autocomplete: string;
  /** Its name, id, label and placeholder, together. */
  words: string;
  /** Which form it is in; fields of no form share one number. */
  form: number;
  maxLength?: number;
}

export interface SignInFields {
  /** Where Chromium lists the site's accounts: the username's field, else the password's. */
  fill?: number;
  /** The fields that take the new password, both of them when it's asked for twice. */
  newPassword: number[];
}

const has = (field: FieldInfo, token: string) => field.autocomplete.toLowerCase().split(/\s+/).includes(token);
const NEW = /\b(new|create|choose|confirm|repeat|again|retype|verify|nouveau|nouvelle|confirme\w*|répéte\w*)\b/;
const CURRENT = /\b(current|old|existing|actuel|ancien)\b/;
const USERNAME = /\b(user|username|userid|login|account|identifier|identifiant|utilisateur)\b/;
const EMAIL = /\be-?mail\b/;
/** "newPassword2", "user_name" and "new-password" as words. */
const wordsOf = (field: FieldInfo) => field.words.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.[\]\d]+/g, ' ').toLowerCase();

/** Whether a field may be one of those below, by itself: a page without any has nothing to find. */
export const maySignIn = (f: FieldInfo) =>
  f.type === 'password' || has(f, 'username') || has(f, 'webauthn') || has(f, 'one-time-code') || USERNAME.test(wordsOf(f));

/** The fields of one page or frame, in page order; undefined when nothing on it signs you in. */
export function signInFields(fields: FieldInfo[]): SignInFields | undefined {
  // "webauthn" also marks a username field: the browser lists passkeys there.
  const username = (f: FieldInfo) => f.type !== 'password' && (has(f, 'username') || has(f, 'webauthn'));
  const passwords = fields.flatMap((f, i) => (f.type === 'password' && !has(f, 'one-time-code') && !has(f, 'cc-csc') ? [i] : []));

  const newPassword = passwords.filter((i) => {
    const field = fields[i];
    if (has(field, 'new-password')) return true;
    if (has(field, 'current-password')) return false;
    const words = wordsOf(field);
    if (CURRENT.test(words)) return false;
    if (NEW.test(words)) return true;
    // Two password fields and no hint: the same new one twice. Three: the current one first.
    const same = passwords.filter((j) => fields[j].form === field.form);
    return same.length === 2 ? !same.some((j) => has(fields[j], 'current-password') || CURRENT.test(wordsOf(fields[j]))) : same.length === 3 && i !== same[0];
  });

  const current = passwords.find((i) => !newPassword.includes(i));
  if (current !== undefined) {
    // Its username is the text field just above it in the same form.
    const above = fields.slice(0, current).findLastIndex((f) => f.form === fields[current].form && f.type !== 'password');
    return { fill: above >= 0 && !newPassword.length ? above : current, newPassword };
  }
  if (newPassword.length) return { newPassword };

  // The first of two pages asks for the username alone. A lone email field is as often a newsletter's.
  const alone = fields.findIndex((f) => username(f) || (USERNAME.test(wordsOf(f)) && !EMAIL.test(wordsOf(f)) && f.type !== 'search' && !has(f, 'one-time-code')));
  return alone >= 0 ? { fill: alone, newPassword } : undefined;
}

/** Where a one-time code goes: a field, or a box per digit. Only where the site says so (`one-time-code`). */
export function codeFields(fields: FieldInfo[]): number[] {
  const first = fields.findIndex((f) => has(f, 'one-time-code'));
  if (first < 0) return [];
  if (fields[first].maxLength !== 1) return [first];
  const end = fields.findIndex((f, i) => i > first && (f.maxLength !== 1 || f.form !== fields[first].form));
  return fields.slice(first, end < 0 ? undefined : end).map((_, i) => first + i);
}

/** The key's tooltip, in the sidebar and in a Flechinha's toolbar. */
export const KEY_TIPS: Record<SignInKind, string> = { fill: 'Fill password', new: 'Suggest a strong password', code: 'Paste the code you copied' };

/**
 * Whether a frame is the page's own: the page itself, or a frame of the same origin. Both
 * addresses are the browser's word, never the page's. A sandboxed frame's origin is "null".
 */
export function ownFrame(frameId: number | undefined, origin: string | undefined, pageUrl: string | undefined): boolean {
  if (frameId === 0) return true;
  if (!origin || origin === 'null') return false;
  try {
    return new URL(pageUrl ?? '').origin === origin;
  } catch {
    return false;
  }
}

/** The name Chromium's password manager lists a page's site under; undefined off the web. */
export function passwordSite(url: string | undefined): string | undefined {
  try {
    const { protocol, hostname } = new URL(url ?? '');
    return protocol === 'https:' || protocol === 'http:' ? hostname.replace(/^www\./, '') || undefined : undefined;
  } catch {
    return undefined;
  }
}
