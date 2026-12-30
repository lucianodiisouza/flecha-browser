/**
 * Comparing tabs in the AI window (aiPage.ts): each page's facts are read on their own,
 * then lined up in one table, then summed up. What a page doesn't say stays "Not stated".
 */
import { languageName, orStop, trimText, type AiMessage } from './lib/localAi';
import {
  FACTS_FORMAT, MIN_PAGES, checkSummary, doEach, factsMessages, fillCells, namesOf, pointsFormat, pointsMessages, readFacts, readOffer, readPoints, readRows, rowsFormat, rowsMessages, sortRows,
  summaryMessages, tableText, toMarkdown, toTsv,
  type ComparedPage, type Row,
} from './lib/aiCompare';

export interface CompareRequest {
  tabs: number[];
  /** What the user wants compared; empty: what matters for that kind of thing. */
  points: string[];
  /** The answer's language, by its code. */
  language: string;
  signal: AbortSignal;
  /** How much of a page the model can read, in characters. */
  max: number;
  /** The model runs elsewhere: it's asked about every page at the same time. One on this computer takes them one after the other anyway. */
  remote: boolean;
  /** Puts messages to the model; `format` is the shape its answer must have, `most` how many tokens it may be. */
  ask(messages: AiMessage[], format: object | undefined, most: number): AsyncIterable<string>;
  progress(message: string): void;
  /** Where the table and its summary are drawn. */
  into: HTMLElement;
}

interface OpenPage extends ComparedPage {
  tab: number;
  /** The offer its cells are about, on a page that has several. */
  offer?: string;
  cut: boolean;
}

/** Runs in the page: all of it that's readable. Not only an article, which on a shop's page can be a review. */
function readWhole() {
  const main = [...document.querySelectorAll<HTMLElement>('main, [role="main"]')].map((el) => el.innerText).sort((a, b) => b.length - a.length)[0] ?? '';
  return { title: document.title, url: location.href, language: document.documentElement.lang, text: main.length > 500 ? main : (document.body?.innerText ?? '') };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A tab's page, once it has loaded and stopped growing; undefined if it can't be read. */
async function readTab(tab: number, signal: AbortSignal, max: number): Promise<OpenPage | undefined> {
  // Chromium drops the pages of tabs that have been in the background for long.
  if ((await chrome.tabs.get(tab).catch(() => undefined))?.discarded) await chrome.tabs.reload(tab);
  let read: ReturnType<typeof readWhole> | undefined;
  const until = Date.now() + 30_000;
  for (let same = 0; Date.now() < until; await wait(500)) {
    signal.throwIfAborted();
    const loading = (await chrome.tabs.get(tab).catch(() => undefined))?.status === 'loading';
    const before = read?.text.length;
    const reading = chrome.scripting.executeScript({ target: { tabId: tab }, func: readWhole }).then(([now]) => now?.result as typeof read, () => undefined);
    // A page that's busy answers late; one that hangs, never.
    read = await Promise.race([reading, wait(until - Date.now()).then(() => undefined)]);
    same = read && read.text.length === before ? same + 1 : 0;
    // Its text can be there long before the last picture or tracker.
    if (loading ? same >= 4 && read!.text.length > 200 : !read || same >= (read.text.length > 200 ? 1 : 7)) break;
  }
  if (!read?.text.trim()) return undefined;
  return { tab, title: read.title.trim() || new URL(read.url).host, url: read.url, language: read.language, ...trimText(read.text, max) };
}

const el = (tag: string, className: string, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

function drawTable(pages: OpenPage[], rows: Row[]) {
  const head = document.createElement('tr');
  head.append(
    document.createElement('td'),
    ...pages.map((page) => {
      const cell = document.createElement('th');
      const open = el('button', 'page', page.title) as HTMLButtonElement;
      open.title = `Go to ${page.title}`;
      open.addEventListener('click', () => void chrome.tabs.update(page.tab, { active: true }));
      cell.append(open, el('small', '', [new URL(page.url).host, page.offer].filter(Boolean).join(' · ')));
      return cell;
    }),
  );
  const table = document.createElement('table');
  table.append(
    head,
    ...rows.map((row) => {
      const line = document.createElement('tr');
      line.append(
        el('th', '', row.label),
        ...row.cells.map((cell) => {
          const td = el('td', cell ? '' : 'none', cell?.value ?? 'Not stated');
          if (cell) td.title = `On the page: “${cell.quote}”`;
          return td;
        }),
      );
      return line;
    }),
  );
  const frame = el('div', 'table');
  frame.append(table);
  return frame;
}

/** Compares the pages and draws the result; gives it as Markdown and as lines for a spreadsheet. */
export async function compareTabs({ tabs, points, language, signal, max, remote, ask, progress, into }: CompareRequest): Promise<{ markdown: string; tsv: string }> {
  const l = languageName(language);
  const answer = async (messages: AiMessage[], format: object) => {
    let text = '';
    for await (const piece of ask(messages, format, 2500)) text += piece;
    return text;
  };

  progress('Opening the pages…');
  const read = await orStop(Promise.all(tabs.map((tab) => readTab(tab, signal, max))), signal);
  const pages = read.filter((p) => p !== undefined);
  if (pages.length < MIN_PAGES) throw new Error('Flecha can’t read enough of these pages to compare them. Open at least two web pages, then try again.');
  const short = (page: OpenPage) => (page.title.length > 50 ? `${page.title.slice(0, 49)}…` : page.title);

  const each = <T>(doing: string, work: (page: OpenPage, i: number) => Promise<T>): Promise<T[]> => {
    let done = 0;
    const tell = (i: number) => progress(remote ? `${doing} the pages, ${done} of ${pages.length} done…` : `${doing} page ${i + 1} of ${pages.length}: ${short(pages[i])}`);
    return doEach(pages, remote, async (page, i) => {
      tell(i);
      const out = await work(page, i);
      done++;
      if (remote) tell(i);
      return out;
    });
  };

  let labels = points;
  let found: Array<ReturnType<typeof readFacts>> = [];
  if (!labels.length) {
    found = await each('Reading', async (page) => readFacts(await answer(factsMessages(page, l), FACTS_FORMAT), page.text));
    progress('Choosing what to compare…');
    if (found.some((f) => f.facts.length)) labels = readRows(await answer(rowsMessages(pages.map((p, i) => ({ title: p.title, ...found[i] }))), rowsFormat(found)));
  }
  // Every page is asked about every row: what only one of them was first found to say may be on the others too.
  const columns = await each(points.length ? 'Reading' : 'Looking again at', async (page, i): Promise<Row['cells']> => {
    const ask = (about: string[]) => answer(pointsMessages(page, about, l), pointsFormat(about));
    const said = labels.length ? await ask(labels) : '';
    page.offer = readOffer(said, page);
    const cells = readPoints(said, labels, page, language, found[i]?.facts);
    // Asked about many things at once, a small model misses some that are there; for the others, what's empty isn't on the page.
    const missing = remote ? [] : labels.filter((_, row) => !cells[row]);
    return missing.length ? fillCells(cells, labels, readPoints(await ask(missing), missing, page, language)) : cells;
  });
  let rows: Row[] = labels.map((label, i) => ({ label, cells: columns.map((c) => c[i]) }));
  // The rows someone asked for all stay, in their order.
  if (!points.length) rows = sortRows(rows);
  if (!rows.some((r) => r.cells.some(Boolean))) throw new Error('The model found nothing on these pages to compare. Say below what matters to you, or choose another model.');

  const summary = el('div', 'summary waiting', 'Writing the summary…');
  const notes = [
    ...pages.filter((p) => p.cut).map((p) => `“${short(p)}” is long: only its beginning was read.`),
    ...(pages.length < tabs.length ? [`${tabs.length - pages.length} of the ${tabs.length} tabs couldn’t be read.`] : []),
    ...(pages.some((p) => p.offer) ? ['A page with several offers can have the figures of one mixed with another’s: check them there.'] : []),
    'Point at a value to see the page’s own words.',
  ];
  into.replaceChildren(drawTable(pages, rows), summary, el('small', '', notes.join(' ')));
  into.classList.remove('waiting');

  // The table stands without its summary: stopping now, or losing the model, leaves it there.
  const names = namesOf(pages);
  const source = tableText(names, rows);
  let said = '';
  try {
    for await (const piece of ask(summaryMessages(names, rows, l), undefined, 300)) {
      said += piece;
      const checked = checkSummary(said, source, false);
      if (checked) {
        summary.className = 'summary';
        summary.textContent = checked;
      }
    }
    said = checkSummary(said, source);
  } catch {
    said = checkSummary(said, source, false);
  }
  summary.className = 'summary';
  summary.textContent = said;
  const named = pages.map((p) => ({ title: p.offer ? `${p.title} (${p.offer})` : p.title, url: p.url }));
  return { markdown: toMarkdown(named, rows, said), tsv: toTsv(named, rows) };
}
