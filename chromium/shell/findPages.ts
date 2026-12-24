/**
 * "Search my history for…" in the command bar: a page described in words that aren't in its title.
 * The model chosen for the AI features gets the description, and nothing of the history, and gives
 * words to look for; the search itself happens here (lib/historyTerms.ts has the rules).
 */
import type { FoundPages, HistoryEntry } from '../shared/types';
import { ask, listModels, modelFor } from './models';
import { TERMS, findByTerms, readTerms, termMessages } from './lib/historyTerms';
import { languageName, modelName } from './lib/localAi';

/** The history keeps three months; this is far more than most have, and still quick to go through. */
const MAX_ENTRIES = 50_000;

/** Titles are in the languages someone reads, and in English. */
const languages = () => [...new Set([...navigator.languages, 'en'].map(languageName))].slice(0, 3);

export async function findInHistory(description: string, signal: AbortSignal): Promise<FoundPages> {
  const model = modelFor(await listModels(), 'ask');
  signal.throwIfAborted();
  let answer = '';
  for await (const piece of ask(model, termMessages(description, languages()), { signal, schema: TERMS, maxTokens: 400 })) answer += piece;
  const terms = readTerms(answer);
  const history = await chrome.history.search({ text: '', startTime: 0, maxResults: MAX_ENTRIES });
  const entries = history
    .filter(({ url, title }) => title && /^https?:/.test(url ?? ''))
    .map(({ url = '', title = '', visitCount = 0, lastVisitTime = 0 }): HistoryEntry => ({ url, title, visits: visitCount, lastVisit: lastVisitTime }));
  signal.throwIfAborted();
  return { pages: findByTerms(terms, entries), terms, model: modelName(model) };
}
