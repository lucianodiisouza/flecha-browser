// What build.mjs adds for the developer features (features.ts): their pages and content
// scripts as entry points, and their static files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const featureEntries = {
  aiPage: path.join(here, 'aiPage.ts'),
  boostsPage: path.join(here, 'boostsPage.ts'),
  consoleHook: path.join(here, 'features/consoleHook.ts'),
  consoleBridge: path.join(here, 'features/consoleBridge.ts'),
  tidyPage: path.join(here, 'tidyPage.ts'),
  writingPage: path.join(here, 'writingPage.ts'),
  webstoreBanner: path.join(here, 'features/webstoreBanner.ts'),
};

// Scripts that keep something in a page. They share one global scope there, where a plain
// `close` or `status` is the window's own, so each is wrapped in a function of its own.
export const wrappedEntries = {
  writingField: path.join(here, 'features/writingField.ts'),
};

export function copyFeatureStatic(out) {
  for (const f of ['ai.html', 'ai.css', 'boosts.html', 'boosts.css', 'tidy.html', 'tidy.css', 'writing.html', 'writing.css']) fs.copyFileSync(path.join(here, f), path.join(out, f));
}
