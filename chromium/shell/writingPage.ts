/**
 * The writing window (writing.html): reads the text field the cursor was in, asks a model
 * (models.ts) for a better version, shows both with the changes marked, and puts the new text in the
 * page only when Replace is chosen. Nothing is stored but the chosen model and language.
 */
import './noPageMenu';
import type { FieldAnswer, ReplaceAnswer } from './features/writingField';
import { languageName, modelName, whereItRuns } from './lib/localAi';
import { compareWords, isRewrite, joinNeighbours, mergeWords, type Change } from './lib/wordDiff';
import { fillPicker, onPick } from './modelPicker';
import { ask, keepOnionHere, listModels, modelFor, type Models } from './models';
import { WRITING_TASKS, cleanAnswer, keepNumbers, longestAnswer, pickWriter, splitParts, warnings, writingMessages, type Language, type WritingTask } from './lib/writing';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const before = $('before');
const after = $('after');
/** Takes the place of `before` when the page can't be read: a text pasted there goes the same way, without Replace. */
const pasted = $<HTMLTextAreaElement>('pasted');
const afterTitle = $('after-title');
const notes = $('notes');
const modelSelect = $<HTMLSelectElement>('model');
const languageSelect = $<HTMLSelectElement>('language');
const taskButtons = [...document.querySelectorAll<HTMLButtonElement>('.task')];
const [replaceButton, copyButton, againButton, stopButton] = ['replace', 'copy', 'again', 'stop'].map((id) => $<HTMLButtonElement>(id));

/** Offered to translate into, after this computer's own. */
const LANGUAGES = ['en', 'fr', 'de', 'it', 'es', 'pt', 'ar', 'sq'];
const remember = (key: string, value: string) => localStorage.setItem(`writing:${key}`, value);
const remembered = (key: string) => localStorage.getItem(`writing:${key}`) ?? '';

type Field = Extract<FieldAnswer, { kind: 'field' }>;
/** What the injected script (writingField.ts) leaves in the page's isolated world. */
type InPage = { flechaWriting?: { read(again: boolean): FieldAnswer; replace(changes: Change[]): Promise<ReplaceAnswer> } };

let models: Models | undefined;
let task: WritingTask = 'fix';
let tabId: number | undefined;
/** The document the field is in, so that another page loaded in the same tab is never written to. */
let documentId: string | undefined;
let field: Field | undefined;
let result = '';
/** What turns the field's text into the result. */
let changes: Change[] = [];
let tries = 0;
let running: AbortController | undefined;

// ---- the page -----------------------------------------------------------------------------

const WHY_NOT: Record<Exclude<FieldAnswer['kind'], 'field'>, string> = {
  none: 'Click in the text you’re writing on the page, then choose this again. Or paste a text on the left.',
  frame: 'Flecha can’t reach the text field you’re in. Copy your text there and paste it on the left, then copy the new one back.',
  drawn: 'This page paints its text as a picture, so Flecha can’t read or replace it. Copy your text there and paste it on the left, then copy the new one back.',
  unselected: 'Select the text to work on in this editor (⌘A for all of it), then choose this again. Or paste it on the left.',
  private: 'Flecha doesn’t read fields for passwords, cards or codes.',
  locked: 'This field can’t be changed. You can still copy its text and paste it on the left.',
  empty: 'There’s no text in this field yet.',
};

/** The page has no text to give, with what to do about it. */
class NoField extends Error {
  /** `canPaste`: a text can be pasted in the window instead. */
  constructor(message: string, readonly canPaste = true) {
    super(message);
  }
}

/** Finds the field in the page or one of its frames. `again` goes back to the one already found. */
async function readField(again: boolean): Promise<Field> {
  let found: FieldAnswer | undefined;
  try {
    if (tabId === undefined) throw new Error('no tab');
    const target = again && documentId ? { tabId, documentIds: [documentId] } : { tabId, allFrames: true };
    await chrome.scripting.executeScript({ target, files: ['writingField.js'] });
    const answers = await chrome.scripting.executeScript({ target, func: (a: boolean) => (globalThis as InPage).flechaWriting?.read(a), args: [again] });
    const inFrames = answers.filter((a) => a.frameId !== 0 && a.result && a.result.kind !== 'none' && a.result.kind !== 'frame');
    const top = answers.find((a) => a.frameId === 0);
    // The page says when the cursor is in a frame, but not which one; with two candidates, better none than the wrong one.
    const chosen = top?.result?.kind === 'frame' ? (inFrames.length === 1 ? inFrames[0] : top) : (top ?? answers[0]);
    documentId = chosen?.documentId;
    found = chosen?.result as FieldAnswer | undefined;
  } catch {
    // Another page may have taken its place: the next try looks for a field afresh.
    documentId = undefined;
    throw new NoField('Flecha can’t read this page. Copy your text there and paste it on the left, then copy the new one back.');
  }
  if (found?.kind !== 'field') {
    documentId = undefined;
    throw new NoField(WHY_NOT[found?.kind ?? 'none'], found?.kind !== 'private' && found?.kind !== 'empty');
  }
  return found;
}

/** Shows the page's text, or a place to paste one. */
function offerPaste(offer: boolean) {
  pasted.hidden = !offer;
  before.hidden = offer;
}

const language = (code: string): Language => ({ code: code.split('-')[0].toLowerCase(), name: languageName(code) });

/** The languages this person is likely to write: a text full of mistakes can pass for Gaelic or Corsican. */
const likely = (page: string) => new Set([...LANGUAGES, page, ...navigator.languages].map((code) => language(code || 'en').code));

/** The language of a text. When it can't be told for sure, the page's own is the best guess. */
async function languageOf(text: string, page: string): Promise<Language> {
  const { isReliable, languages } = await chrome.i18n.detectLanguage(text);
  const found = languages.map((l) => language(l.language)).find((l) => likely(page).has(l.code));
  return found && (isReliable || !page) ? found : language(page || found?.code || navigator.language);
}

// ---- showing ------------------------------------------------------------------------------

/** Marks what changed on one side. The text comes from the page and the model, so it only ever goes in as text. */
function show(pane: HTMLElement, changes: Change[], side: 'before' | 'after') {
  pane.className = 'text';
  pane.replaceChildren(
    ...changes.filter((c) => c[side]).map((c) => {
      if (c.same) return document.createTextNode(c[side]);
      return Object.assign(document.createElement(side === 'before' ? 'del' : 'ins'), { textContent: c[side] });
    }),
  );
}

function say(pane: HTMLElement, text: string, look: '' | 'waiting' | 'error' = '') {
  pane.className = `text ${look}`;
  pane.textContent = text;
}

const setNotes = (lines: string[]) => notes.replaceChildren(...lines.map((line) => Object.assign(document.createElement('li'), { textContent: line })));

function setButtons() {
  replaceButton.disabled = !result || !field || !documentId || result === field.text;
  copyButton.disabled = !result;
  againButton.hidden = !!running;
  stopButton.hidden = !running;
  copyButton.textContent = 'Copy';
}

// ---- writing ------------------------------------------------------------------------------

const showWhere = () => ($('where').textContent = `${whereItRuns(modelSelect.value, 'Your text isn’t sent anywhere.')} The page only changes when you choose Replace.`);

async function loadModels() {
  if (models) return;
  models = await listModels();
  fillPicker(modelSelect, models);
  showWhere();
}

/** One part of the text rewritten, as what changed in it. `show` gets the answer as it comes. */
async function rewrite(text: string, messages: ReturnType<typeof writingMessages>, model: string, signal: AbortSignal, show: (text: string) => void): Promise<Change[]> {
  // The same answer would come back if it were asked the same way again.
  const temperature = Math.min(0.8, (task === 'fix' || task === 'translate' ? 0 : 0.2) + tries * 0.2);
  let raw = '';
  for await (const piece of ask(model, messages, { signal, temperature, maxTokens: 300 + text.length })) {
    raw += piece;
    const now = cleanAnswer(raw, text);
    if (now.length > longestAnswer(task, text)) throw new Error('The model wrote far more than your text, so it was stopped. Try again, or choose another model below.');
    show(now);
  }
  signal.throwIfAborted();
  let clean = cleanAnswer(raw, text);
  if (!clean) throw new Error('The model gave no answer. Try again, or choose another model below.');
  if (!field!.multiline) clean = clean.replace(/\s*\n\s*/g, ' ');
  const found = compareWords(text, clean);
  // A translation comes as it is; elsewhere the author's own spaces and apostrophes stay wherever the words did.
  if (task === 'translate') return found.map((c) => ({ ...c, same: c.before === c.after }));
  return (task === 'fix' ? keepNumbers(found) : found).map((c) => (c.same ? { ...c, after: c.before } : c));
}

/** Reads the field and asks for a new version of it. `again` stays on the field already found. */
async function run(again: boolean) {
  running?.abort();
  const mine = (running = new AbortController());
  const { signal } = mine;
  tries = again ? tries + 1 : 0;
  result = '';
  changes = [];
  setNotes([]);
  setButtons();
  languageSelect.hidden = task !== 'translate';
  for (const b of taskButtons) b.classList.toggle('on', b.dataset.task === task);
  say(after, 'Reading your text…', 'waiting');
  // At once, so that a model can be chosen even when there's no text yet.
  const ready = loadModels();
  ready.catch(() => undefined);
  try {
    if (again && !pasted.hidden && pasted.value.trim()) field = { kind: 'field', text: pasted.value, multiline: true, language: '' };
    else {
      field = undefined;
      field = await readField(again);
      offerPaste(false);
      say(before, field.text);
    }
    const { text } = field;
    await ready;
    const from = await languageOf(text, field.language);
    const to = language(languageSelect.value);
    signal.throwIfAborted();
    if (task === 'translate' && from.code === to.code) throw new Error(`Your text is already in ${to.name}. Choose another language above.`);
    const own = !modelSelect.value && task !== 'translate' ? pickWriter(models!.local) : undefined;
    const model = own ?? modelFor(models!, task === 'translate' ? 'translate' : 'summarize', modelSelect.value);
    if (tabId !== undefined) keepOnionHere(model, [(await chrome.tabs.get(tabId).catch(() => undefined))?.url ?? '']);
    const parts = splitParts(text);
    let done = 0;
    let cut = '';
    try {
      for (const part of parts) {
        const number = done + 1;
        afterTitle.textContent = parts.length > 1 ? `New text · part ${number} of ${parts.length}` : 'New text';
        const showPart = (now: string) => say(after, result + now || `${modelName(model)} is ${number > 1 ? 'writing' : 'starting'}…`, 'waiting');
        showPart('');
        const found = await rewrite(part, writingMessages(task, part, from, to, model, { whole: text, number, of: parts.length }), model, signal, showPart);
        signal.throwIfAborted();
        changes.push(...found);
        result = mergeWords(changes);
        done = number;
      }
    } catch (err) {
      if (!done || running !== mine) throw err;
      // What's done is worth keeping: the rest stays as it was written.
      const rest = parts.slice(done).join('');
      changes.push({ before: rest, after: rest, same: true });
      cut = `${signal.aborted ? 'Stopped.' : reason(err)} Parts done: ${done} of ${parts.length}. The rest is still as you wrote it.`;
    }
    result = mergeWords(changes);
    // A translation has nothing in common with its text: marking it all would only make it harder to read.
    if (task === 'translate') say(after, result);
    else {
      const marked = joinNeighbours(changes);
      show(before, marked, 'before');
      show(after, marked, 'after');
    }
    const found = await notesFor(text, from, changes);
    if (running !== mine) return;
    setNotes(cut ? [cut, ...found] : found);
  } catch (err) {
    if (running !== mine) return;
    result = '';
    if (err instanceof NoField) offerPaste(err.canPaste);
    if (signal.aborted) say(after, 'Stopped.', 'waiting');
    else say(after, reason(err), err instanceof NoField ? '' : 'error');
  }
  afterTitle.textContent = 'New text';
  running = undefined;
  setButtons();
}

const reason = (err: unknown) => (err instanceof TypeError ? 'Lost the connection to Ollama. Check that it’s running, then try again.' : err instanceof Error ? err.message : String(err));

async function notesFor(text: string, from: Language, changes: Change[]): Promise<string[]> {
  if (result === text) return [task === 'fix' ? 'Nothing to correct.' : 'The model left your text as it was.'];
  const found = warnings(task, text, result, from);
  if (task === 'fix' && isRewrite(changes)) found.unshift('This changed more than spelling and grammar. Read it before you replace.');
  if (task !== 'translate') {
    const now = await chrome.i18n.detectLanguage(result);
    const code = now.languages[0]?.language.split('-')[0];
    if (now.isReliable && code && code !== from.code && likely(field!.language).has(code)) found.unshift(`The new text is in ${languageName(code)}.`);
  }
  if (field!.room !== undefined && result.length > field!.room) found.push(`This field only takes ${field!.room} characters, and the new text has ${result.length}.`);
  return found;
}

// ---- the buttons --------------------------------------------------------------------------

const NOT_REPLACED: Record<Exclude<ReplaceAnswer, 'done'>, string> = {
  changed: 'The text in the page has changed since, so nothing was replaced. Copy the new text, or try again with the text as it is now.',
  gone: 'The field is no longer there, so nothing was replaced. You can still copy the new text.',
  refused: 'The page didn’t take the new text, so nothing was replaced. Copy it, then paste it yourself.',
  odd: 'The page took the new text but changed it. Check it there; ⌘Z undoes it.',
};

async function replaceInPage() {
  if (!result || !field || tabId === undefined || !documentId) return;
  if (field.room !== undefined && result.length > field.room) return setNotes([`This field only takes ${field.room} characters. Copy the new text, or shorten it.`]);
  replaceButton.disabled = true;
  let answer: ReplaceAnswer = 'gone';
  try {
    // The page comes to the front with the keyboard in it, as it would be to type, and ⌘Z goes to it.
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab!.windowId, { focused: true });
    await chrome.flechaPrivate.focus('page', tab!.windowId).catch(() => undefined);
    const [done] = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [documentId] },
      func: (made: Change[]) => (globalThis as InPage).flechaWriting?.replace(made) ?? ('gone' as const),
      args: [changes],
    });
    answer = (await done?.result) ?? 'gone';
  } catch {
    // The tab was closed or went to another page.
  }
  if (answer === 'done') return window.close();
  const self = await chrome.windows.getCurrent();
  await chrome.windows.update(self.id!, { focused: true });
  setNotes([NOT_REPLACED[answer]]);
  // Nothing more to put in that field; reading it again (Try Again) allows it once more.
  field = undefined;
  setButtons();
}

for (const b of taskButtons)
  b.addEventListener('click', () => {
    task = b.dataset.task as WritingTask;
    tries = -1;
    void run(true);
  });
replaceButton.addEventListener('click', () => void replaceInPage());
copyButton.addEventListener('click', async () => {
  await navigator.clipboard.writeText(result);
  copyButton.textContent = 'Copied';
});
againButton.addEventListener('click', () => void run(true));
stopButton.addEventListener('click', () => running?.abort());
// Once it's in the box.
pasted.addEventListener('paste', () => setTimeout(() => void run(true)));
$('cancel').addEventListener('click', () => window.close());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.close();
  if (e.key === 'Enter' && e.metaKey && !replaceButton.disabled) void replaceInPage();
});
onPick(modelSelect, () => {
  showWhere();
  tries = -1;
  void run(true);
});
languageSelect.addEventListener('change', () => {
  remember('language', languageSelect.value);
  tries = -1;
  void run(true);
});

const own = navigator.language.split('-')[0];
languageSelect.replaceChildren(...[...new Set(['en', own, ...LANGUAGES])].map((code) => new Option(`Into ${languageName(code)}`, code)));
languageSelect.value = remembered('language') || 'en';
if (!languageSelect.value) languageSelect.value = 'en';

/** Opened, or asked again from the command bar: the address says what to do and on which tab. */
function start() {
  const asked = new URLSearchParams(location.hash.slice(1));
  const wanted = asked.get('do') as WritingTask;
  task = WRITING_TASKS.includes(wanted) ? wanted : 'fix';
  tabId = Number(asked.get('tab')) || undefined;
  documentId = undefined;
  field = undefined;
  offerPaste(false);
  pasted.value = '';
  say(before, '');
  void run(false);
}
window.addEventListener('hashchange', start);
start();
