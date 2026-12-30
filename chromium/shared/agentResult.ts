import type { AgentResult } from './agentTools';

/**
 * What an agent's tool answers, written. Apart from agentTools.ts, whose schemas bring all of
 * zod (some 750 KB) into whatever imports more than a type from it: the shell's background, here.
 */
export const text = (value: unknown): AgentResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});
export const fail = (message: string): AgentResult => ({ content: [{ type: 'text', text: message }], isError: true });
