/**
 * The one way from Flecha's AI features to a model on this computer, through Ollama. A page that
 * uses it needs `connect-src http://127.0.0.1:11434` in its Content-Security-Policy.
 */
import { WINDOW_HOST } from '../shared/connection';
import { CONTEXT, MAX_TEXT, OLLAMA, canChat, fitPage, pickModel, readAnswer, type AiMessage, type AiModel, type AiTask } from './lib/localAi';

/** There is no model to ask, with what to do about it. */
export class NoModel extends Error {}

/** The model chosen in one of the AI windows, for every AI feature; none is Flecha's own pick. */
export const chosenModel = () => localStorage.getItem('ai:model') || undefined;
export const chooseModel = (model: string) => localStorage.setItem('ai:model', model);

export interface Models {
  local: AiModel[];
}

/**
 * Ollama turns away requests that name an extension as their origin (403), to keep unknown ones
 * out. This drops that header from this extension's own requests to it, and from no others.
 */
export async function allowOllama() {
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

async function localModels(): Promise<{ models: AiModel[]; running: boolean }> {
  try {
    await allowOllama();
    const res = await fetch(`${OLLAMA}/api/tags`);
    if (!res.ok) throw new Error(String(res.status));
    return { models: (((await res.json()) as { models?: AiModel[] }).models ?? []).filter(canChat), running: true };
  } catch {
    return { models: [], running: false };
  }
}

/** Whether this is a private window's own Flecha, where nothing on this computer can be reached (native-host/privateWindow.ts). */
async function outOfReach() {
  const { value } = await chrome.proxy.settings.get({ incognito: chrome.extension.inIncognitoContext });
  return !!value?.rules?.bypassList?.includes(WINDOW_HOST);
}

/** What can be used now. Throws NoModel when there's nothing. */
export async function listModels(): Promise<Models> {
  const local = await localModels();
  if (local.models.length) return { local: local.models };
  if (await outOfReach()) throw new NoModel('A private window can’t reach the models on this computer. Use this in a normal window.');
  throw new NoModel(local.running ? 'Ollama has no model that can write yet. In Terminal, run: ollama pull llama3.1' : 'Ollama isn’t running. Open it (or install it from ollama.com), then try again.');
}

/** The model for a task: the chosen one if it can be used, else Flecha's pick. */
export function modelFor(models: Models, task: AiTask, chosen = chosenModel()): string {
  const local = pickModel(models.local, task, chosen);
  if (!local) throw new NoModel('No model on this computer can do this.');
  return local;
}

export interface AskOptions {
  signal: AbortSignal;
  /** A JSON schema the answer has to follow. */
  schema?: object;
  /** How freely to write, and the longest answer in tokens. */
  temperature?: number;
  maxTokens?: number;
}

/** Puts a conversation to a model and gives its answer as it comes. */
export async function* ask(model: string, messages: AiMessage[], { signal, schema, temperature = 0.2, maxTokens }: AskOptions): AsyncGenerator<string> {
  await allowOllama();
  const post = (extra: object) =>
    fetch(`${OLLAMA}/api/chat`, {
      method: 'POST',
      body: JSON.stringify({
        model,
        messages: fitPage(messages, MAX_TEXT),
        stream: true,
        ...(schema && { format: schema }),
        options: { num_ctx: CONTEXT, temperature, ...(maxTokens && { num_predict: maxTokens }) },
        ...extra,
      }),
      signal,
    });
  // Models that think first would leave the window empty for a while; the others may refuse the option.
  let res = await post({ think: false });
  if (res.status === 400) res = await post({});
  if (!res.ok || !res.body) {
    const why = await res.json().catch(() => undefined);
    throw new Error(why?.error ?? `Ollama answered ${res.status}`);
  }
  yield* readAnswer(res.body as unknown as AsyncIterable<Uint8Array>);
}
