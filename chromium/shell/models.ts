/**
 * The one way from Flecha's AI features to a model, on this computer (Ollama) or Claude. A page
 * that uses it needs `connect-src http://127.0.0.1:11434` in its Content-Security-Policy.
 */
import { askClaude, claudeStatus } from './claudeHost';
import { isOnion, WINDOW_HOST } from '../shared/connection';
import { CONTEXT, MAX_TEXT, OLLAMA, canChat, fitPage, isClaude, isRemote, pickModel, readAnswer, type AiMessage, type AiModel, type AiTask } from './lib/localAi';

/** There is no model to ask, with what to do about it. */
export class NoModel extends Error {}

/** The model chosen in the AI window or in Settings, for every AI feature; none is Flecha's own pick among the local ones. */
export const chosenModel = () => localStorage.getItem('ai:model') || undefined;
export const chooseModel = (model: string) => localStorage.setItem('ai:model', model);

export interface Models {
  local: AiModel[];
  claude: boolean;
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
  const [local, claude] = await Promise.all([localModels(), claudeStatus()]);
  if (local.models.length || claude.hasKey) return { local: local.models, claude: claude.hasKey };
  if (await outOfReach()) throw new NoModel('A private window can’t reach the models on this computer. Use this in a normal window.');
  throw new NoModel(
    (local.running ? 'Ollama has no model that can write yet. In Terminal, run: ollama pull llama3.1' : 'Ollama isn’t running. Open it (or install it from ollama.com), then try again.') +
      (claude.available ? ' Or add a Claude API key in Settings › AI.' : ''),
  );
}

/** The model for a task: the chosen one if it can be used, else a local one. Claude is never picked unasked, since that sends text out. */
export function modelFor(models: Models, task: AiTask, chosen = chosenModel()): string {
  if (isClaude(chosen) && models.claude) return chosen;
  const local = pickModel(models.local, task, chosen);
  if (!local) throw new NoModel('No model on this computer can do this. Choose Claude below, or open Ollama.');
  return local;
}

/**
 * What comes from onion sites stays on this computer: Claude is asked directly, past Tor, by an
 * account with your name on it. Throws when `model` is Claude and one of `addresses` is such a site's.
 */
export function keepOnionHere(model: string, addresses: string[]) {
  if (isRemote(model) && addresses.some(isOnion)) throw new Error('Flecha doesn’t send onion sites to Claude. Choose a model on this computer.');
}

export interface AskOptions {
  signal: AbortSignal;
  /** A JSON schema the answer has to follow. */
  schema?: object;
  /** For local models: how freely to write, and the longest answer in tokens. */
  temperature?: number;
  maxTokens?: number;
}

/** Puts a conversation to a model and gives its answer as it comes. */
export async function* ask(model: string, messages: AiMessage[], { signal, schema, temperature = 0.2, maxTokens }: AskOptions): AsyncGenerator<string> {
  if (isClaude(model)) return yield* askClaude({ model, messages, schema }, signal);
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
