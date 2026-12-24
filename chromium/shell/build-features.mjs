// What build.mjs adds for the developer features (features.ts): their pages and content
// scripts as entry points, and their static files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const featureEntries = {
  boostsPage: path.join(here, 'boostsPage.ts'),
  watchPage: path.join(here, 'watchPage.ts'),
  consoleHook: path.join(here, 'features/consoleHook.ts'),
  consoleBridge: path.join(here, 'features/consoleBridge.ts'),
  webstoreBanner: path.join(here, 'features/webstoreBanner.ts'),
};

/** Libraries bundled into the Watch page; their licenses go along with the code. */
const WATCH_LIBRARIES = ['media-chrome', 'media-captions'];

export function copyFeatureStatic(out) {
  for (const f of ['boosts.html', 'boosts.css', 'watch.html', 'watch.css']) fs.copyFileSync(path.join(here, f), path.join(out, f));
  fs.mkdirSync(path.join(out, 'licenses'), { recursive: true });
  for (const name of WATCH_LIBRARIES) fs.copyFileSync(path.join(here, '../../node_modules', name, 'LICENSE'), path.join(out, `licenses/${name}.txt`));
}
