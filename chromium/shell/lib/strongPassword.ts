/**
 * A strong password for a new account, as Safari suggests them: three groups of six letters and
 * digits, or whatever the field asks for (`minlength`, `maxlength`, and Apple's `passwordrules`).
 * Chromium only suggests its own to someone signed in to Google, which Flecha has no part in.
 */
export interface PasswordRules {
  minLength?: number;
  maxLength?: number;
  /** The field's `passwordrules`: "minlength: 8; required: upper; required: digit; allowed: [-_]". */
  rules?: string;
}

// Without the ones that look alike (0 O o, 1 l I), for the day it has to be typed from a phone.
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGIT = '23456789';
const SPECIAL = '-~!@#$%^&*_+=|(){}[:;<>,.?]';
const CLASSES: Record<string, string> = { lower: LOWER, upper: UPPER, digit: DIGIT, special: SPECIAL, 'ascii-printable': LOWER + UPPER + DIGIT + SPECIAL, unicode: LOWER + UPPER + DIGIT + SPECIAL };
const LENGTH = 20;
/** The field's limits and rules are the page's to write: beyond these, they would keep the shell busy or fill its memory. */
const MAX_LENGTH = 128;
export const MAX_RULES = 500;

/** A random whole number below `n`, every one as likely. */
export type Random = (n: number) => number;
const secure: Random = (n) => {
  const box = new Uint32Array(1);
  const limit = Math.floor(2 ** 32 / n) * n;
  do crypto.getRandomValues(box);
  while (box[0] >= limit);
  return box[0] % n;
};

/** One `required:` or `allowed:`: class names and [characters], as one set of characters. */
function characters(value: string): string {
  const custom = [...value.matchAll(/\[(.*?)\](?=\s*(?:,|$))/g)].map((m) => m[1].replace(/[^\x21-\x7e]/g, ''));
  const names = value.replace(/\[.*?\](?=\s*(?:,|$))/g, '').split(',').map((name) => CLASSES[name.trim().toLowerCase()] ?? '');
  return [...new Set([...names, ...custom].join(''))].join('');
}

function parse(rules: string) {
  const required: string[] = [];
  let allowed = '';
  const numbers: Record<string, number> = {};
  // A ";" inside [ ] is one of the characters.
  for (const [, name, value] of rules.matchAll(/([a-z-]+)\s*:\s*((?:\[.*?\](?=\s*(?:,|;|$))|[^;[])*)/gi)) {
    const key = name.toLowerCase();
    if (key === 'required' || key === 'allowed') {
      const set = characters(value.trim());
      if (key === 'required' && set) required.push(set);
      else allowed += set;
    } else if (/^\d+$/.test(value.trim())) numbers[key] = Number(value);
  }
  return { required, allowed, numbers };
}

export function strongPassword(field: PasswordRules = {}, random: Random = secure): string {
  const { required, allowed, numbers } = parse((field.rules ?? '').slice(0, MAX_RULES));
  const positive = (n: number | undefined) => (n && n > 0 ? n : undefined);
  const max = Math.min(positive(field.maxLength) ?? MAX_LENGTH, positive(numbers.maxlength) ?? MAX_LENGTH, MAX_LENGTH);
  const min = Math.min(max, Math.max(positive(field.minLength) ?? 0, positive(numbers.minlength) ?? 0));
  const pick = (set: string) => set[random(set.length)];
  const shuffle = (list: string[]) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  };

  if (!required.length && !allowed && max >= LENGTH && min <= LENGTH) {
    const letters = shuffle([pick(LOWER), pick(UPPER), pick(DIGIT), ...Array.from({ length: 15 }, () => pick(LOWER + UPPER + DIGIT))]).join('');
    return `${letters.slice(0, 6)}-${letters.slice(6, 12)}-${letters.slice(12)}`;
  }
  // The rules name every character that may be used; without rules (a short field), letters and digits.
  const sets = required.length || allowed ? required : [LOWER, UPPER, DIGIT];
  const all = [...new Set(sets.join('') + allowed)].join('');
  const length = Math.max(min, Math.min(max, LENGTH));
  const run = positive(numbers['max-consecutive']) ?? 2;
  for (let tries = 0; ; tries++) {
    const list = shuffle([...sets.slice(0, length).map(pick), ...Array.from({ length: Math.max(0, length - sets.length) }, () => pick(all))]);
    const tooLong = list.some((c, i) => i >= run && list.slice(i - run, i).every((d) => d === c));
    if (!tooLong || tries > 50) return list.join('');
  }
}
