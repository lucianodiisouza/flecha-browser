/**
 * The local AI window (ai.html). It reads the page it was opened on, or what's selected there, and
 * asks a model on this computer through Ollama. Nothing is stored but the chosen model and language.
 */
import './noPageMenu';
import {
  AI_TASKS, CONTEXT, OLLAMA, canChat, fitHistory, languageName, pickModel, plain, readAnswer, startMessages, trimText,
  type AiMessage, type AiModel, type AiPage, type AiTask,
} from './lib/localAi';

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

let models: AiModel[] = [];
let tabId: number | undefined;
let page: AiPage | undefined;
/** The conversation so far, starting with the page. */
let messages: AiMessage[] = [];
let running: AbortController | undefined;

// ---- Ollama -------------------------------------------------------------------------------

/**
 * Ollama turns away requests that name an extension as their origin (403), to keep unknown ones
 * out. This drops that header from this extension's own requests to it, and from no others.
 */
async function allowOllama() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [
      {
        id: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
        condition: { urlFilter: `|${OLLAMA}/`, initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] },
      } as chrome.declarativeNetRequest.Rule,
    ],
  });
}

class NoModel extends Error {}

async function loadModels() {
  let found: AiModel[];
  try {
    const res = await fetch(`${OLLAMA}/api/tags`);
    if (!res.ok) throw new Error(String(res.status));
    found = ((await res.json()) as { models?: AiModel[] }).models ?? [];
  } catch {
    throw new NoModel('Ollama isn’t running. Open it (or install it from ollama.com), then try again.');
  }
  models = found.filter(canChat);
  modelSelect.replaceChildren(new Option('Automatic model', ''), ...models.map((m) => new Option(`${m.name} · ${(m.size / 1e9).toFixed(1)} GB`, m.name)));
  const chosen = remembered('model');
  modelSelect.value = chosen && models.some((m) => m.name === chosen) ? chosen : '';
  if (!models.length) throw new NoModel('Ollama has no model that can write yet. In Terminal, run: ollama pull llama3.1');
}

async function* chat(model: string, signal: AbortSignal) {
  const body = (extra: object) => JSON.stringify({ model, messages: fitHistory(messages), stream: true, options: { num_ctx: CONTEXT, temperature: 0.2 }, ...extra });
  const post = (extra: object) => fetch(`${OLLAMA}/api/chat`, { method: 'POST', body: body(extra), signal });
  // Models that think first would leave the window empty for a while; the others may refuse the option.
  let res = await post({ think: false });
  if (res.status === 400) res = await post({});
  if (!res.ok || !res.body) {
    const why = await res.json().catch(() => undefined);
    throw new Error(why?.error ?? `Ollama answered ${res.status}`);
  }
  yield* readAnswer(res.body as unknown as AsyncIterable<Uint8Array>);
}

// ---- the page -----------------------------------------------------------------------------

/** Runs in the page: the selection, else the article, else everything readable. */
function readPage() {
  const selected = String(getSelection() ?? '').trim();
  const longest = [...document.querySelectorAll<HTMLElement>('article, main, [role="main"]')].map((el) => el.innerText).sort((a, b) => b.length - a.length)[0] ?? '';
  const all = document.body?.innerText ?? '';
  return { title: document.title, url: location.href, selection: selected.length > 20, text: selected.length > 20 ? selected : longest.length > 500 ? longest : all };
}

async function loadPage() {
  page = undefined;
  let read: ReturnType<typeof readPage> | undefined;
  try {
    if (tabId === undefined) throw new Error('no tab');
    read = (await chrome.scripting.executeScript({ target: { tabId }, func: readPage }))[0]?.result as typeof read;
  } catch {
    throw new Error('Flecha can’t read this page. Open a web page, then try again.');
  }
  const { text, cut } = trimText(read?.text ?? '');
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
    if (!models.length) await loadModels();
    if (!followUp) await loadPage();
    if (mine.signal.aborted) return;
    const model = pickModel(models, task, modelSelect.value)!;
    messages = followUp ? [...messages, { role: 'user', content: asked }] : startMessages(task, page!, languageSelect.value, asked);
    answer.textContent = `${model} is starting…`;
    for await (const piece of chat(model, mine.signal)) {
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
      if (err instanceof NoModel) models = [];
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
modelSelect.addEventListener('change', () => remember('model', modelSelect.value));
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
  tabId = Number(asked.get('tab')) || undefined;
  messages = [];
  answers.replaceChildren();
  if (AI_TASKS.includes(task) && task !== 'ask') return void run(task);
  for (const b of taskButtons) b.classList.remove('on');
  question.focus();
  void Promise.all([loadPage(), loadModels()]).catch((err) => answers.replaceChildren(el('div', 'answer error', err.message)));
}
window.addEventListener('hashchange', start);
void allowOllama().then(start);
