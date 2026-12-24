// What build.mjs adds for the developer features (features.ts): their pages and content
// scripts as entry points, and their static files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const featureEntries = {
  boostsPage: path.join(here, 'boostsPage.ts'),
  consoleHook: path.join(here, 'features/consoleHook.ts'),
  consoleBridge: path.join(here, 'features/consoleBridge.ts'),
  webstoreBanner: path.join(here, 'features/webstoreBanner.ts'),
  subtitlesPage: path.join(here, 'features/subtitlesPage.ts'),
  subtitlesOffscreen: path.join(here, 'features/subtitlesOffscreen.ts'),
};

export function copyFeatureStatic(out) {
  for (const f of ['boosts.html', 'boosts.css']) fs.copyFileSync(path.join(here, f), path.join(out, f));
  // The page nobody sees that listens to a tab for its subtitles.
  fs.writeFileSync(path.join(out, 'subtitlesOffscreen.html'), '<!doctype html>\n<meta charset="utf-8" />\n<script type="module" src="subtitlesOffscreen.js"></script>\n');
}
