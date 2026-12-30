/**
 * The Tidy Tabs window (tidy.html). It asks a model (models.ts) to group a Space's Today
 * tabs and shows the folders it would make, to rename, thin out, apply or drop. No tab moves
 * before Apply, and Undo puts them back: here, or later from the command bar (features/tidyTabs.ts).
 */
import './noPageMenu';
import { invoke } from './client';
import { languageName, modelName, whereItRuns } from './lib/localAi';
import { ANSWER_SCHEMA, MIN_TABS, batches, joinGroups, readGroups, realGroups, tabsRead, tidyMessages, type TidyGroup, type TidyTab } from './lib/tidyTabs';
import { ask, keepOnionHere, listModels, modelFor } from './models';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const proposal = $('proposal');
const status = $('status');
const BUTTONS = ['cancel', 'undo', 'apply', 'again', 'done'] as const;

let spaceId = '';
let running: AbortController | undefined;
/** The folders as they stand in the window, names and ticks included. */
let chosen: () => TidyGroup[] = () => [];

const el = <K extends 'input' | 'label' | 'section' | 'span' | 'small' | 'h2'>(tag: K, props: Partial<HTMLElementTagNameMap[K]>, ...children: Node[]): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
};
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

let settling: ReturnType<typeof setTimeout> | undefined;

function show(text: string, ...buttons: Array<(typeof BUTTONS)[number]>) {
  status.textContent = text;
  for (const id of BUTTONS) $(id).hidden = !buttons.includes(id);
  // Buttons take each other's place: the second click of a double one on Apply mustn't land on Done.
  const footer = $('buttons');
  footer.inert = true;
  clearTimeout(settling);
  settling = setTimeout(() => (footer.inert = false), 500);
}

/** The folders the model finds for `tabs`, asked about in parts when there are many. */
async function findGroups(tabs: TidyTab[], signal: AbortSignal): Promise<TidyGroup[]> {
  // The model and the language chosen in the AI window are for here too.
  const model = modelFor(await listModels(), 'ask');
  keepOnionHere(model, tabs.map((tab) => `https://${tab.host}/`));
  signal.throwIfAborted();
  $('note').textContent = whereItRuns(model, 'The model only sees the titles and sites of your Today tabs.', 'The titles and sites of your Today tabs are');
  const language = languageName(localStorage.getItem('ai:language') ?? navigator.language);
  show(`${modelName(model)} is starting…`, 'cancel');
  let groups: TidyGroup[] = [];
  let before = 0;
  for (const part of batches(tabs)) {
    let answer = '';
    for await (const piece of ask(model, tidyMessages(part, language, groups.map((g) => g.name)), { signal, schema: ANSWER_SCHEMA })) {
      answer += piece;
      status.textContent = `Sorting ${before + Math.min(tabsRead(answer), part.length)} of ${tabs.length} tabs…`;
    }
    const found = readGroups(answer, part);
    if (!found) throw new Error('The model’s answer couldn’t be read. Try again, or choose another model in the AI window.');
    groups = joinGroups([...groups, ...found]);
    before += part.length;
  }
  return realGroups(groups);
}

const tabRow = (tab: TidyTab, ...before: Node[]) =>
  el('label', { className: 'tab', title: tab.title }, ...before, el('span', { textContent: tab.title }), el('small', { textContent: tab.host }));

function render(groups: TidyGroup[], tabs: TidyTab[]) {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const cards = groups.map((group) => {
    const name = el('input', { type: 'text', value: group.name, maxLength: 80, ariaLabel: 'Folder name', spellcheck: false });
    const rows = group.tabs.map((id) => ({ id, box: el('input', { type: 'checkbox', checked: true }) }));
    const card = el('section', { className: 'group' }, name, ...rows.map(({ id, box }) => tabRow(byId.get(id)!, box)), el('small', { className: 'hint', textContent: 'A folder needs at least two tabs, so these stay in Today.' }));
    const read = () => ({ name: name.value, tabs: rows.filter((r) => r.box.checked).map((r) => r.id) });
    return { card, read };
  });
  const grouped = new Set(groups.flatMap((g) => g.tabs));
  const rest = tabs.filter((t) => !grouped.has(t.id));
  proposal.replaceChildren(...cards.map((c) => c.card));
  if (rest.length) proposal.append(el('section', { className: 'rest' }, el('h2', { textContent: 'Staying in Today' }), ...rest.map((t) => tabRow(t))));
  chosen = () => realGroups(cards.map((c) => c.read()));
  proposal.onchange = () => {
    for (const { card, read } of cards) card.classList.toggle('off', read().tabs.length < 2);
    $<HTMLButtonElement>('apply').disabled = !chosen().length;
  };
  proposal.onchange(new Event('change'));
}

async function start() {
  running?.abort();
  const mine = (running = new AbortController());
  proposal.inert = false;
  proposal.replaceChildren();
  spaceId = new URLSearchParams(location.hash.slice(1)).get('space') ?? '';
  show('Reading your tabs…', 'cancel');
  try {
    const tabs = (await invoke<TidyTab[] | undefined>('tidy:tabs', spaceId)) ?? [];
    if (tabs.length < MIN_TABS) return show(`Today has ${count(tabs.length, 'tab')}: too few to tidy.`, 'done');
    const groups = await findGroups(tabs, mine.signal);
    if (!groups.length) return show('The model found no tabs that go together.', 'cancel', 'again');
    render(groups, tabs);
    show('Nothing has moved yet. Change what you like, then apply.', 'cancel', 'apply');
  } catch (err) {
    // A newer request took over.
    if (mine.signal.aborted) return;
    show(err instanceof TypeError ? 'Lost the connection to Ollama. Check that it’s running, then try again.' : String(err instanceof Error ? err.message : err), 'cancel', 'again');
  }
}

const closeWindow = async () => {
  running?.abort();
  const { id } = await chrome.windows.getCurrent();
  if (id !== undefined) await chrome.windows.remove(id);
};
$('cancel').onclick = () => void closeWindow();
$('done').onclick = () => void closeWindow();
$('again').onclick = () => void start();
// While the tabs move there is nothing to press: a second Apply would find them gone, and lose the way back.
$('apply').onclick = async () => {
  show('Moving your tabs…');
  try {
    const made = await invoke<number>('tidy:apply', spaceId, chosen());
    if (!made) return show('Those tabs aren’t in Today any more.', 'cancel', 'again');
    proposal.inert = true;
    show(`Done: ${count(made, 'new folder')} in your pinned tabs. Later, Undo Tidy Tabs in the command bar puts them back.`, 'undo', 'done');
  } catch {
    show('Flecha didn’t answer. Look at your sidebar before you try again.', 'cancel', 'again');
  }
};
$('undo').onclick = async () => {
  show('Moving your tabs back…');
  try {
    const back = await invoke<boolean>('tidy:undo', spaceId);
    proposal.inert = false;
    show(back ? 'Undone: your tabs are back in Today.' : 'Those tabs aren’t in the folders any more, so there is nothing to undo.', 'cancel', back ? 'apply' : 'again');
  } catch {
    show('Flecha didn’t answer. Try Undo again.', 'undo', 'done');
  }
};
window.addEventListener('hashchange', () => void start());
void start();
