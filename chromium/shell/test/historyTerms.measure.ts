/**
 * How often "Search my history for…" finds the right page among the first three, from its title and
 * address alone. Not part of `npm test`, since a model has to give the words: one installed in
 * Ollama, or a file of answers saved from any ({"question": ["term", …]}). From the repository:
 *
 *   node --experimental-transform-types --no-warnings chromium/shell/test/historyTerms.measure.ts <model or answers.json>
 *
 * With a small hosted model, December 2026: French 11 of 12, French questions for English pages 7 of
 * 8, English 11 of 12, English ones for French pages 6 of 6; the 10 questions without an answer got
 * none. Among 7,576 titles on the same subjects, tried apart: 10, 7, 10 and 6, and 8 of 10.
 */
import fs from 'node:fs';
import { TERMS, findByTerms, readTerms, termMessages } from '../lib/historyTerms.ts';
import { NOTHING, measuredPages, questionsFor, report } from './measuredPages.ts';

const from = process.argv[2] ?? '';
if (!from) throw new Error('Name a model installed in Ollama, or a file of saved answers');

async function ask(model: string, question: string) {
  const body = { model, messages: termMessages(question, ['French', 'English']), stream: false, think: false, format: TERMS, options: { temperature: 0.2, num_predict: 400 } };
  const res = await fetch('http://127.0.0.1:11434/api/chat', { method: 'POST', body: JSON.stringify(body) });
  if (!res.ok) throw new Error(await res.text());
  return readTerms(((await res.json()) as { message: { content: string } }).message.content);
}

const pages = (await measuredPages()).map((page) => ({ ...page, visits: 0, lastVisit: 0 }));
const answers: Record<string, string[]> = from.endsWith('.json') ? JSON.parse(fs.readFileSync(from, 'utf8')) : {};
for (const text of [...questionsFor(pages).map((q) => q.text), ...NOTHING]) answers[text] ??= await ask(from, text);
report(from, pages, (text) => findByTerms(answers[text], pages, 3));
