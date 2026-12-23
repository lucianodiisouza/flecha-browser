/**
 * The AI window (ai.html). It reads the page it was opened on, or what's selected there, and
 * asks a model on this computer through Ollama. Nothing is stored but the chosen model and language.
 */
import './noPageMenu';
import {
  AI_TASKS, fitHistory, languageName, maxText, modelName, plain, startMessages, trimText, whereItRuns,
  type AiMessage, type AiPage, type AiTask,
} from './lib/localAi';
import type { AiTarget } from './features/localAi';
import { fillPicker, onPick } from './modelPicker';
import { NoModel, ask, listModels, modelFor, type Models } from './models';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const answers = $('answers');
const question = $<HTMLTextAreaElement>('question');
const modelSelect = $<HTMLSelectElement>('model');
const languageSelect = $<HTMLSelectElement>('language');
const taskButtons = [...document.querySelectorAll<HTMLButtonElement>('.task')];

const TASK_LABELS: Record<Exclude<AiTask, 'ask'>, string> = { summarize: 'Summary', explain: 'Explanation', todos: 'To-dos', translate: 'Translation' };
/** Two choices to remember, so localStorage does. */
const remember = (key: string, value: string) => localStorage.setItem(`ai:${key}`, value);
const remembered = (key: string) => localStorage.getItem(`ai:${key}`) ?? undefined;

let models: Models | undefined;
/** The page it was opened on (features/localAi.ts). */
let target: AiTarget = {};
let page: AiPage | undefined;
/** The conversation so far, starting with the page. */
let messages: AiMessage[] = [];
let running: AbortController | undefined;

// ---- the models ---------------------------------------------------------------------------

async function loadModels() {
  models = await listModels();
  fillPicker(modelSelect, models);
  showWhere();
}

const showWhere = () => ($('where').textContent = whereItRuns(modelSelect.value));

// ---- the page -----------------------------------------------------------------------------

/** Runs in the page: the selection if it's at least `shortest` long, else the article, else everything readable. */
function readPage(shortest: number) {
  const selected = String(getSelection() ?? '').trim();
  const longest = [...document.querySelectorAll<HTMLElement>('article, main, [role="main"]')].map((el) => el.innerText).sort((a, b) => b.length - a.length)[0] ?? '';
  const all = document.body?.innerText ?? '';
  return { title: document.title, url: location.href, selection: selected.length >= shortest, text: selected.length >= shortest ? selected : longest.length > 500 ? longest : all };
}

type PageRead = ReturnType<typeof readPage>;

/** The page in a window's Peek, if it has one. It isn't a tab, so chrome.scripting can't reach it; the DevTools protocol can. */
async function readPeek(windowId: number, shortest: number): Promise<PageRead | undefined> {
  const peek = await chrome.flechaPrivate.getPeek(windowId);
  if (!peek) return undefined;
  const found = (await chrome.debugger.getTargets()).find((t) => t.tabId === undefined && t.url === peek.url);
  const debuggee = { targetId: found!.id };
  await chrome.debugger.attach(debuggee, '1.3');
  try {
    const answer = (await chrome.debugger.sendCommand(debuggee, 'Runtime.evaluate', { expression: `(${readPage})(${shortest})`, returnByValue: true })) as { result: { value?: PageRead } };
    return answer.result.value;
  } finally {
    void chrome.debugger.detach(debuggee).catch(() => undefined);
  }
}

async function loadPage(max: number) {
  page = undefined;
  let read: PageRead | undefined;
  const { tab: tabId, peek, frame, whole } = target;
  // A few selected characters are usually left over from a click, unless they were picked on purpose.
  const shortest = whole ? Number.MAX_SAFE_INTEGER : frame === undefined ? 21 : 1;
  try {
    if (peek !== undefined) read = await readPeek(peek, shortest);
    else if (tabId === undefined) throw new Error('no tab');
    else read = (await chrome.scripting.executeScript({ target: { tabId, ...(frame !== undefined && { frameIds: [frame] }) }, func: readPage, args: [shortest] }))[0]?.result as typeof read;
  } catch {
    throw new Error('Flecha can’t read this page. Open a web page, then try again.');
  }
  if (peek !== undefined && !read) throw new Error('That Peek is closed. Open the page again, then try again.');
  const { text, cut } = trimText(read?.text ?? '', max);
  if (!read || !text) throw new Error('There’s no text to read on this page.');
  page = { title: read.title, url: read.url, text, selection: read.selection };
  $('page-title').textContent = read.title || read.url;
  $('page-detail').textContent = [read.selection ? 'Your selection' : new URL(read.url).host, cut && 'long page: only the beginning is read'].filter(Boolean).join(' · ');
}

// ---- asking -------------------------------------------------------------------------------

const el = (tag: string, className: string, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

function setRunning(on: boolean) {
  for (const b of taskButtons) b.disabled = on;
  $<HTMLButtonElement>('send').hidden = on;
  $('stop').hidden = !on;
}

/** Does `task` with the page as it is now, or puts a question after what was already said. */
async function run(task: AiTask, asked = '') {
  running?.abort();
  const mine = (running = new AbortController());
  setRunning(true);
  const followUp = task === 'ask' && messages.length > 0;
  if (!followUp) {
    answers.replaceChildren();
    messages = [];
  }
  for (const b of taskButtons) b.classList.toggle('on', b.dataset.task === task);
  const answer = el('div', 'answer waiting', 'Reading the page…');
  answers.append(el('div', 'question', task === 'ask' ? asked : TASK_LABELS[task]), answer);
  answers.scrollTop = answers.scrollHeight;
  let text = '';
  try {
    if (!models) await loadModels();
    const model = modelFor(models!, task, modelSelect.value);
    if (!followUp) await loadPage(maxText(model));
    if (mine.signal.aborted) return;
    messages = followUp ? [...messages, { role: 'user', content: asked }] : startMessages(task, page!, languageSelect.value, asked);
    answer.textContent = `${modelName(model)} is starting…`;
    for await (const piece of ask(model, fitHistory(messages), { signal: mine.signal })) {
      const atEnd = answers.scrollHeight - answers.scrollTop - answers.clientHeight < 40;
      text += piece;
      answer.classList.remove('waiting');
      answer.textContent = plain(text);
      if (atEnd) answers.scrollTop = answers.scrollHeight;
    }
    if (!text.trim()) throw new Error('The model gave no answer. Try again, or choose another model below.');
  } catch (err) {
    if (!mine.signal.aborted) {
      answer.className = 'answer error';
      answer.textContent = err instanceof TypeError ? 'Lost the connection to Ollama. Check that it’s running, then try again.' : String(err instanceof Error ? err.message : err);
      const again = el('button', 'button', 'Try Again') as HTMLButtonElement;
      again.addEventListener('click', () => {
        if (followUp) messages = messages.slice(0, -1);
        else messages = [];
        void run(task, asked);
      });
      const actions = el('div', 'actions');
      actions.append(again);
      answers.append(actions);
      if (err instanceof NoModel) models = undefined;
      text = '';
    } else if (!text) answer.textContent = 'Stopped.';
  }
  // A newer request took over and has its own answer on screen.
  if (running !== mine) return;
  running = undefined;
  setRunning(false);
  if (text.trim()) {
    messages.push({ role: 'assistant', content: text });
    const copy = el('button', 'button', 'Copy') as HTMLButtonElement;
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(plain(text));
      copy.textContent = 'Copied';
    });
    const actions = el('div', 'actions');
    actions.append(copy);
    answers.append(actions);
  } else if (messages.at(-1)?.role === 'user') messages = followUp ? messages.slice(0, -1) : [];
}

for (const b of taskButtons) b.addEventListener('click', () => void run(b.dataset.task as AiTask));
$('stop').addEventListener('click', () => running?.abort());
$('ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const asked = question.value.trim();
  if (!asked || running) return;
  question.value = '';
  void run('ask', asked);
});
question.addEventListener('keydown', (e) => {
  // Enter also confirms a word being composed (accents, Japanese…); that one isn't for sending.
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  $<HTMLFormElement>('ask').requestSubmit();
});
onPick(modelSelect, showWhere);
// Back in front: models may have been added, or another one chosen in another window.
window.addEventListener('focus', () => void (!running && loadModels().catch(() => undefined)));
languageSelect.addEventListener('change', () => remember('language', languageSelect.value));

const mine = navigator.language.split('-')[0];
languageSelect.replaceChildren(...[...new Set([mine, 'en', 'fr', 'de', 'it', 'es', 'pt', 'ar', 'sq'])].map((code) => new Option(`Answer in ${languageName(code)}`, code)));
languageSelect.value = remembered('language') ?? mine;
if (!languageSelect.value) languageSelect.value = mine;

/** Opened, or asked again from the command bar: the address says what to do and on which tab. */
function start() {
  const asked = new URLSearchParams(location.hash.slice(1));
  const task = asked.get('do') as AiTask;
  running?.abort();
  const id = (key: string) => (asked.has(key) ? Number(asked.get(key)) : undefined);
  target = { tab: id('tab'), peek: id('peek'), frame: id('frame'), whole: asked.has('whole') };
  messages = [];
  answers.replaceChildren();
  if (AI_TASKS.includes(task) && task !== 'ask') return void run(task);
  for (const b of taskButtons) b.classList.remove('on');
  question.focus();
  void loadModels()
    .then(() => loadPage(maxText(modelSelect.value)))
    .catch((err) => answers.replaceChildren(el('div', 'answer error', err.message)));
}
window.addEventListener('hashchange', start);
start();
