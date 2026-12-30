/**
 * Claude from the shell's own pages, through the native host, which has the API key and does the
 * talking (native-host/claude.ts). Each use opens its own connection: closing it stops the answer,
 * and nothing keeps running in between.
 */
import { HOST_NAME, type ClaudeAsk, type HostMethods, type ToHost, type ToShell } from '../native-host/protocol';

const NO_HOST = 'Flecha’s helper isn’t running. Quit and reopen Flecha, then try again.';
/** An older helper ignores what it doesn't know, so silence means it can't. */
const PATIENCE = 20_000;

type ClaudeMethod = 'claudeStatus' | 'saveClaudeKey' | 'forgetClaudeKey';

function call<K extends ClaudeMethod>(method: K, ...params: Parameters<HostMethods[K]>): Promise<ReturnType<HostMethods[K]>> {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(HOST_NAME);
    const end = (fn: () => void) => {
      clearTimeout(timer);
      fn();
      port.disconnect();
    };
    const timer = setTimeout(() => end(() => reject(new Error(NO_HOST))), PATIENCE);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      clearTimeout(timer);
      reject(new Error(NO_HOST));
    });
    port.onMessage.addListener((m: ToShell) => {
      if (m.type === 'reply' && m.id === 1) end(() => (m.error ? reject(new Error(m.error)) : resolve(m.value as ReturnType<HostMethods[K]>)));
    });
    port.postMessage({ type: 'call', id: 1, method, params } satisfies ToHost);
  });
}

/** Not in incognito: what's read there shouldn't leave the computer. */
export async function claudeStatus(): Promise<{ available: boolean; hasKey: boolean }> {
  if (chrome.extension.inIncognitoContext) return { available: false, hasKey: false };
  return call('claudeStatus').catch(() => ({ available: false, hasKey: false }));
}
export const saveClaudeKey = (key: string) => call('saveClaudeKey', key);
export const forgetClaudeKey = () => call('forgetClaudeKey');

export async function* askClaude(ask: ClaudeAsk, signal: AbortSignal): AsyncGenerator<string> {
  signal.throwIfAborted();
  const port = chrome.runtime.connectNative(HOST_NAME);
  const came: string[] = [];
  let done = false;
  let error: Error | undefined;
  let wake = () => {};
  const finish = (err?: Error) => {
    done = true;
    error ??= err;
    wake();
  };
  const stop = () => finish(new DOMException('Stopped', 'AbortError'));
  signal.addEventListener('abort', stop);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    finish(new Error(NO_HOST));
  });
  port.onMessage.addListener((m: ToShell) => {
    if (m.type === 'claudeText') came.push(m.text);
    else if (m.type === 'claudeDone') finish(m.error ? new Error(m.error) : undefined);
    wake();
  });
  try {
    port.postMessage({ type: 'claude', id: 1, ask } satisfies ToHost);
    while (true) {
      if (came.length) yield came.splice(0).join('');
      else if (done) break;
      else await new Promise<void>((resolve) => (wake = resolve));
    }
    if (error) throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    port.disconnect();
  }
}
