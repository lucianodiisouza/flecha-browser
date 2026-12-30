/**
 * The AI window (ai.html). It reads the page it was opened on, or what's selected there, and
 * asks a model on this computer through Ollama. Nothing is stored but the chosen model and language.
 */
import './noPageMenu';
import {
  AI_TASKS, fitHistory, isRemote, languageName, maxText, modelName, orStop, plain, startMessages, trimText, whereItRuns,
  type AiMessage, type AiPage, type AiTask,
} from './lib/localAi';
import { checkTimes, videoId, videoMessages, type AiVideo } from './lib/aiVideo';
import { MAX_PAGES, readFocus } from './lib/aiCompare';
import { compareTabs } from './aiCompare';
import { NoCaptions, askVideo, drawAnswer, jumpTo, readVideo } from './aiVideo';
import type { AiTarget } from './features/localAi';
import { fillPicker, onPick } from './modelPicker';
import { NoModel, ask, keepOnionHere, listModels, modelFor, type Models } from './models';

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
/** The tabs to compare, when that's what the window was opened for. */
let compared: number[] = [];
let page: AiPage | undefined;
/** The video the page is about: what's said in it is asked about, not the page's text. */
let video: AiVideo | undefined;
/** The video whose description is to be read instead of its captions, once. */
let described: string | undefined;
let description = '';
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

/** `asking`: something was asked of the page, until stopped. Before that, a video's captions aren't touched. */
async function loadPage(max: number, asking?: AbortSignal) {
  page = video = undefined;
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
  asking?.throwIfAborted();
  if (peek !== undefined && !read) throw new Error('That Peek is closed. Open the page again, then try again.');
  // A Peek has no tab to reach the player through: there, what's written on the page is read.
  const id = read && peek === undefined && !read.selection ? videoId(read.url) : undefined;
  const instead = !!id && id === described;
  // For this request only: the captions may be there next time (an ad was playing).
  described = undefined;
  if (read && id && !instead) {
    page = { title: read.title.replace(/^\(\d+\) | - YouTube$/g, ''), url: read.url, text: '' };
    $('page-title').textContent = page.title;
    $('page-detail').textContent = 'YouTube · works from what is said in the video';
    if (!asking) return;
    const found = await readVideo(tabId!, id, languageSelect.value, max);
    asking.throwIfAborted();
    video = found.video;
    $('page-title').textContent = page.title = video.title;
    $('page-detail').textContent = `YouTube · ${found.detail}`;
    return;
  }
  const { text, cut } = trimText(instead ? description : (read?.text ?? ''), max);
  if (!read || !text) throw new Error('There’s no text to read on this page.');
  page = { title: read.title, url: read.url, text, selection: read.selection };
  $('page-title').textContent = read.title || read.url;
  $('page-detail').textContent = [read.selection ? 'Your selection' : instead ? 'The video’s description, not what is said in it' : new URL(read.url).host, cut && 'long page: only the beginning is read'].filter(Boolean).join(' · ');
}

// ---- asking -------------------------------------------------------------------------------

/** Puts an answer on screen; a video's has times to click. */
function show(answer: HTMLElement, text: string) {
  if (!video) return void (answer.textContent = plain(text));
  const { id, times } = video;
  drawAnswer(answer, checkTimes(plain(text), times), (at) => void jumpTo(target.tab!, id, at));
}

const el = (tag: string, className: string, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

function setRunning(on: boolean) {
  for (const b of taskButtons) b.disabled = on;
  $<HTMLButtonElement>('send').hidden = on;
  $('stop').hidden = !on;
}

/** Does `task` with the page as it is now, or puts a question after what was already said. To compare, `asked` is what. */
async function run(task: AiTask | 'compare', asked = '') {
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
  const status = el('small', '');
  answers.append(el('div', 'question', task === 'ask' ? asked : task === 'compare' ? asked || 'What matters most' : TASK_LABELS[task]), answer, status);
  answers.scrollTop = answers.scrollHeight;
  let text = '';
  let tsv = '';
  try {
    if (!models) await loadModels();
    const model = modelFor(models!, task === 'compare' ? 'ask' : task, modelSelect.value);
    const signal = mine.signal;
    if (!followUp && task !== 'compare') await orStop(loadPage(maxText(model), signal), signal);
    signal.throwIfAborted();
    if (task === 'compare') keepOnionHere(model, (await Promise.all(compared.map((id) => chrome.tabs.get(id).catch(() => undefined)))).map((tab) => tab?.url ?? ''));
    else keepOnionHere(model, [page?.url ?? '']);
    const language = languageSelect.value;
    answer.textContent = `${modelName(model)} is starting…`;
    if (task === 'compare') {
      ({ markdown: text, tsv } = await compareTabs({
        tabs: compared,
        points: readFocus(asked),
        language,
        signal,
        max: maxText(model),
        remote: isRemote(model),
        // Facts need no liberty.
        ask: (what, schema, maxTokens) => ask(model, what, { signal, schema, maxTokens, ...(schema && { temperature: 0 }) }),
        progress: (message) => (answer.textContent = message),
        into: answer,
      }));
    } else if (followUp) messages = [...messages, { role: 'user', content: asked }];
    else messages = video ? videoMessages(task, video, languageName(language), asked) : startMessages(task, page!, language, asked);
    const pieces =
      task === 'compare' ? [] : video && (video.parts.length > 1 || task === 'translate')
        ? askVideo({
            video,
            task,
            question: asked,
            language,
            earlier: messages.slice(2, -1),
            byLine: !isRemote(model),
            ask: (what, maxTokens, schema) => ask(model, what, { signal, maxTokens, schema }),
            progress: (message) => ((text ? status : answer).textContent = message),
          })
        : ask(model, fitHistory(messages), { signal });
    for await (const piece of pieces) {
      const atEnd = answers.scrollHeight - answers.scrollTop - answers.clientHeight < 40;
      text += piece;
      answer.classList.remove('waiting');
      show(answer, text);
      if (atEnd) answers.scrollTop = answers.scrollHeight;
    }
    if (!text.trim()) throw new Error('The model gave no answer. Try again, or choose another model below.');
  } catch (err) {
    const stopped = mine.signal.aborted;
    // What was asked at the same time has nobody left to answer to.
    mine.abort();
    if (!stopped) {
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
      if (err instanceof NoCaptions && err.description) {
        const instead = el('button', 'button', 'Use Its Description') as HTMLButtonElement;
        instead.addEventListener('click', () => {
          described = videoId(page?.url ?? '');
          description = err.description;
          messages = [];
          void run(task, asked);
        });
        actions.append(instead);
      }
      answers.append(actions);
      if (err instanceof NoModel) models = undefined;
      text = '';
    } else if (!text) answer.textContent = 'Stopped.';
  }
  status.remove();
  // A newer request took over and has its own answer on screen.
  if (running !== mine) return;
  running = undefined;
  setRunning(false);
  if (text.trim()) {
    messages.push({ role: 'assistant', content: text });
    const checked = video ? checkTimes(plain(text), video.times) : plain(text);
    const actions = el('div', 'actions');
    for (const [label, copied] of tsv ? [['Copy as Markdown', text], ['Copy for a Spreadsheet', tsv]] : [['Copy', checked]]) {
      const copy = el('button', 'button', label) as HTMLButtonElement;
      copy.addEventListener('click', async () => {
        await navigator.clipboard.writeText(copied);
        copy.textContent = 'Copied';
      });
      actions.append(copy);
    }
    answers.append(actions);
  } else if (messages.at(-1)?.role === 'user') messages = followUp ? messages.slice(0, -1) : [];
}

for (const b of taskButtons) b.addEventListener('click', () => void run(b.dataset.task as AiTask));
$('stop').addEventListener('click', () => running?.abort());
$('ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const asked = question.value.trim();
  if (running) return;
  // What to compare stays in the field, to change it; empty means what matters most again.
  if (compared.length) return void run('compare', asked);
  if (!asked) return;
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
// Back from Settings, where a key may have been added or removed, or another model chosen.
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
  compared = (asked.get('tabs') ?? '').split(',').map(Number).filter(Boolean).slice(0, MAX_PAGES);
  messages = [];
  answers.replaceChildren();
  $('tasks').hidden = compared.length > 0;
  $('send').textContent = compared.length ? 'Compare' : 'Ask';
  question.placeholder = question.ariaLabel = compared.length ? 'What to compare, for example: price, delivery, warranty' : 'Ask about this page';
  if (compared.length) {
    page = video = undefined;
    question.value = '';
    $('page-title').textContent = `Comparing ${compared.length} tabs`;
    $('page-detail').textContent = 'What a page doesn’t say is left as “Not stated”';
    return void run('compare');
  }
  if (AI_TASKS.includes(task) && task !== 'ask') return void run(task);
  for (const b of taskButtons) b.classList.remove('on');
  question.focus();
  void loadModels()
    .then(() => loadPage(maxText(modelSelect.value)))
    .catch((err) => answers.replaceChildren(el('div', 'answer error', err.message)));
}
window.addEventListener('hashchange', start);
start();
