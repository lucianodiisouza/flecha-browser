/**
 * How often the search by meaning finds the right page, with a model installed in Ollama. Not part
 * of `npm test`, since it needs Ollama, and the network the first time. From the repository:
 *
 *   node --experimental-transform-types --no-warnings chromium/shell/test/pageSearch.measure.ts [model]
 *
 * nomic-embed-text, December 2026, right page among those shown: English 10 of 12, French 0 of 12,
 * French questions for English pages 0 of 8, English ones for French pages 2 of 6. No question got
 * only wrong pages, and 9 of the 10 without an answer got none. With a lower floor (2.5) it's 12, 2,
 * 0 and 2, but 5 questions get only wrong pages, and half of those without an answer get some.
 */
import { floorFor, pack, pageText, pickEmbedder, rank } from '../lib/pageSearch.ts';
import { NOTHING, measuredPages, questionsFor, report } from './measuredPages.ts';

const wanted = process.argv[2] ?? 'nomic-embed-text';
const model = pickEmbedder([{ name: wanted, size: 0 }]);
if (!model) throw new Error(`lib/pageSearch.ts doesn't know how to ask ${wanted}`);

async function embed(input: string[]) {
  const vectors: Int8Array[] = [];
  for (let i = 0; i < input.length; i += 16) {
    const res = await fetch('http://127.0.0.1:11434/api/embed', { method: 'POST', body: JSON.stringify({ model: wanted, input: input.slice(i, i + 16), truncate: true, keep_alive: '30s' }) });
    if (!res.ok) throw new Error(await res.text());
    vectors.push(...((await res.json()) as { embeddings: number[][] }).embeddings.map(pack));
  }
  return vectors;
}

const pages = await measuredPages();
const vectors = await embed(pages.map((page) => pageText(model, page)));
pages.forEach((page, i) => (page.vector = vectors[i]));
const texts = [...questionsFor(pages).map((q) => q.text), ...NOTHING];
const asked = new Map((await embed(texts.map((text) => model.query(text)))).map((vector, i) => [texts[i], vector]));

for (const [label, floor] of [['no floor', () => -Infinity], ['floor 2.5', () => 2.5], ['as in Flecha', floorFor]] as const) {
  report(`${wanted}, ${label}`, pages, (text) => rank(asked.get(text)!, pages, 3, floor));
}
