/**
 * Content script in every frame: tells the background whether the page has fields that sign you
 * in or take a new password or a one-time code (lib/signInForms.ts), for the key in the address
 * bar, and puts the cursor in one when asked. It never sends what is typed in them.
 */
import { codeFields, maySignIn, signInFields, type FieldInfo, type SignInFields } from '../lib/signInForms';
import { MAX_RULES } from '../lib/strongPassword';

/** The page, and the shadow trees whose fields have had the cursor: a page has no list of those. */
const roots = new Set<Document | ShadowRoot>([document]);

const typed = new Set(['password', 'text', 'email', 'tel', 'url', 'search', 'number']);
const visible = (el: HTMLInputElement) =>
  el.isConnected && !el.disabled && !el.readOnly && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.offsetWidth > 1 && el.offsetHeight > 1;

/** The fields' labels, found in one pass: a field looks through the whole page for its own (`labels`), which adds up on a page with many. */
function labelTexts() {
  const texts = new Map<Element, string>();
  for (const label of [...roots].flatMap((root) => [...root.querySelectorAll('label')])) {
    if (label.control && !texts.has(label.control)) texts.set(label.control, label.textContent ?? '');
  }
  return texts;
}

function read(): { inputs: HTMLInputElement[]; found?: SignInFields; codes: number[] } {
  const inputs = [...roots].flatMap((root) => [...root.querySelectorAll('input')]).filter((el) => typed.has(el.type));
  if (!inputs.length) return { inputs, codes: [] };
  const forms: Array<HTMLFormElement | null> = [];
  const labels = labelTexts();
  const described = inputs.map((el) => {
    if (!forms.includes(el.form)) forms.push(el.form);
    const words = [el.name, el.id, el.getAttribute('aria-label'), el.placeholder, labels.get(el)].join(' ').slice(0, 300);
    const info: FieldInfo = { type: el.type, autocomplete: el.autocomplete, words, form: forms.indexOf(el.form), maxLength: el.maxLength };
    return { el, info };
  });
  // Which fields show takes laying the page out: not for a page whose fields can't be any of these.
  if (!described.some(({ info }) => maySignIn(info))) return { inputs: [], codes: [] };
  const shown = described.filter(({ el }) => visible(el));
  const fields = shown.map(({ info }) => info);
  return { inputs: shown.map(({ el }) => el), found: signInFields(fields), codes: codeFields(fields) };
}

const NONE = JSON.stringify({ fill: false, newPassword: false, code: false });
/** What the background knows of this page: a page with none, as most, says nothing. */
let told = NONE;
let lookedAt = 0;
function tell() {
  lookedAt = Date.now();
  const { found, codes } = read();
  const has = { fill: found?.fill !== undefined, newPassword: !!found?.newPassword.length, code: !!codes.length };
  // With its address, which a Peek is known by, and which a page can change without loading.
  const now = JSON.stringify(has) === NONE ? NONE : JSON.stringify(has) + location.href;
  if (now === told) return;
  told = now;
  chrome.runtime.sendMessage({ flecha: 'sign-in-fields', framed: window !== top, ...has }).catch(() => undefined);
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Once per burst of changes, less often on a page that keeps changing, and only where there are fields. */
function soon() {
  if (timer !== undefined || (told === NONE && roots.size === 1 && !document.querySelector('input'))) return;
  timer = setTimeout(
    () => {
      timer = undefined;
      tell();
    },
    Date.now() - lookedAt < 3000 ? 1000 : 250,
  );
}

tell();
new MutationObserver(soon).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'hidden', 'class', 'style'] });
window.navigation.addEventListener('currententrychange', soon);
document.addEventListener(
  'focusin',
  (e) => {
    const field = e.composedPath()[0];
    const root = field instanceof HTMLInputElement ? field.getRootNode() : undefined;
    if (root instanceof ShadowRoot) roots.add(root);
    soon();
  },
  true,
);

const filled = (el: HTMLInputElement) => !!el.value || el.matches(':autofill');

/** The middle of a field in the page, unless something covers it or it is in a frame, whose place in the page isn't known. */
function middle(el: HTMLInputElement) {
  const r = el.getBoundingClientRect();
  const point = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  return window === top && (el.getRootNode() as Document | ShadowRoot).elementFromPoint(point.x, point.y) === el ? point : undefined;
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  // A Peek became a tab, which knows nothing of what its page had said.
  if (message?.flecha === 'sign-in-again') {
    told = NONE;
    tell();
    const { inputs, found } = read();
    if (found) reply({ typed: inputs.some((input) => input.value !== input.defaultValue) });
    return;
  }
  if (message?.flecha !== 'sign-in-focus') return;
  const { inputs, found, codes } = read();
  const password = inputs.findIndex((input, i) => input.type === 'password' && !found?.newPassword.includes(i) && !codes.includes(i));
  // macOS may fill one field at a time: the next one to fill is the one still empty.
  if (message.next && found?.fill !== undefined && password >= 0 && filled(inputs[found.fill]) && !filled(inputs[password])) found.fill = password;
  let indexes = message.field === 'code' ? codes : message.field === 'new' ? (found?.newPassword ?? []) : found?.fill !== undefined ? [found.fill] : [];
  // A form this doesn't recognise: the password field the cursor is in is the one meant.
  const active = [...roots].map((root) => root.activeElement).find((el): el is HTMLInputElement => el instanceof HTMLInputElement);
  if (!indexes.length && message.field !== 'code' && active?.type === 'password') indexes = [inputs.indexOf(active)].filter((i) => i >= 0);
  const el = inputs[indexes[message.index ?? 0]];
  if (el) {
    el.scrollIntoView({ block: 'nearest' });
    el.focus();
    // What is typed next replaces what is there.
    if (message.field !== 'fill') el.select();
  }
  reply({
    ok: !!el && el.matches(':focus'),
    count: indexes.length,
    point: el && middle(el),
    // Chromium fills a whole sign-in form as it loads, when it has an account for it.
    empty: window === top && inputs.some((input) => input.type === 'password') && !inputs.some((input) => input.matches(':autofill')),
    rules: el && { minLength: el.minLength, maxLength: el.maxLength, rules: (el.getAttribute('passwordrules') ?? '').slice(0, MAX_RULES) },
  });
});
