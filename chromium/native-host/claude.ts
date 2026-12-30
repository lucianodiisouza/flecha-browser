/**
 * Claude, for the AI features when the user picks it over a model on their own computer. It runs
 * in the native host so the API key stays here and in the keychain: the shell's pages, which show
 * text from the web, never see it.
 */
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { deleteSecret, hasSecret, canKeepSecrets, readSecret, saveSecret } from './keychain';
import type { ClaudeAsk } from './protocol';

const SECRET = 'Claude API key';
const API = 'https://api.anthropic.com';
/** A safeguard refusal goes on with another model in the same request, on the models that offer it. */
const FALLBACK = 'server-side-fallback-2026-07-01';
const HAS_FALLBACK = /^claude-(opus|sonnet)-5-6$/;

/** The key and the address are given outright: what the user's shell has set for other tools isn't Flecha's to use. */
const client = (apiKey: string, baseURL = API) => new Anthropic({ apiKey, authToken: null, baseURL, maxRetries: 2, timeout: 120_000 });

export async function claudeStatus() {
  return { available: canKeepSecrets, hasKey: await hasSecret(SECRET) };
}

/** Saves the key once Anthropic has accepted it. Listing models is free. */
export async function saveClaudeKey(key: string, baseURL?: string) {
  const trimmed = key.trim();
  if (!/^sk-ant-[\w-]{20,}$/.test(trimmed)) throw new Error('That doesn’t look like a Claude API key. It starts with sk-ant-.');
  try {
    await client(trimmed, baseURL).models.list({ limit: 1 });
  } catch (err) {
    throw new Error(explain(err));
  }
  await saveSecret(SECRET, trimmed);
}

export const forgetClaudeKey = () => deleteSecret(SECRET);

/** What went wrong, for the window to show. Never the error's own dump, which can quote the request. */
export function explain(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return 'Anthropic refused this API key. Check it in Settings › AI.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'This API key isn’t allowed to use this model.';
  if (err instanceof Anthropic.NotFoundError) return 'This Claude model isn’t available with your API key.';
  if (err instanceof Anthropic.RateLimitError) return 'Too many requests to Claude for now. Try again in a minute.';
  if (err instanceof Anthropic.APIConnectionError) return 'Couldn’t reach Anthropic. Check your connection, then try again.';
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(err.message)) return 'Your Claude account has no API credit left. Add some in the Claude Console.';
  if (err instanceof Anthropic.APIError) return err.status && err.status >= 500 ? 'Claude is busy or down for now. Try again in a moment.' : `Claude refused the request (${err.status ?? 'no status'}).`;
  return err instanceof Error ? err.message : String(err);
}

/** Puts the conversation to Claude and gives its answer as it comes. */
export async function* askClaude(ask: ClaudeAsk, signal: AbortSignal, key?: string, baseURL?: string): AsyncGenerator<string> {
  const apiKey = key ?? (await readSecret(SECRET));
  if (!apiKey) throw new Error('Add your Claude API key in Settings › AI first.');
  const fallback = HAS_FALLBACK.test(ask.model);
  const stream = client(apiKey, baseURL).beta.messages.stream(
    {
      model: ask.model,
      // Thinking counts too, so this is well over the length of the answer itself.
      max_tokens: 16_000,
      system: ask.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n') || undefined,
      messages: ask.messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
      // Reading and rewriting a page needs little thought, and the user is waiting.
      output_config: { effort: 'low', ...(ask.schema ? { format: jsonSchemaOutputFormat(closed(ask.schema) as never) } : {}) },
      ...(fallback ? { betas: [FALLBACK], fallbacks: 'default' as const } : {}),
    },
    { signal },
  );
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
  }
  const { stop_reason } = await stream.finalMessage();
  if (stop_reason === 'refusal') throw new Error('Claude declined to answer about this page.');
  if (stop_reason === 'max_tokens') throw new Error('Claude’s answer was too long and was cut off. Ask about a smaller part.');
  if (ask.schema && stop_reason !== 'end_turn') throw new Error('Claude’s answer didn’t have the expected shape. Try again.');
}

/** Structured answers need every object closed, which the schemas written for Ollama don't say. */
export function closed(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closed);
  if (!schema || typeof schema !== 'object') return schema;
  const out = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, closed(v)]));
  return out.type === 'object' ? { ...out, additionalProperties: false } : out;
}
