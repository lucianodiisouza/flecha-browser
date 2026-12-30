// What build.mjs adds for the developer features (features.ts): their pages and content
// scripts as entry points, and their static files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const featureEntries = {
  aiPage: path.join(here, 'aiPage.ts'),
  watchPage: path.join(here, 'watchPage.ts'),
  boostsPage: path.join(here, 'boostsPage.ts'),
  unsafePage: path.join(here, 'unsafePage.ts'),
  consoleHook: path.join(here, 'features/consoleHook.ts'),
  consoleBridge: path.join(here, 'features/consoleBridge.ts'),
  magnetLinks: path.join(here, 'features/magnetLinks.ts'),
  typedFields: path.join(here, 'features/typedFields.ts'),
  tidyPage: path.join(here, 'tidyPage.ts'),
  writingPage: path.join(here, 'writingPage.ts'),
  webstoreBanner: path.join(here, 'features/webstoreBanner.ts'),
  heldPage: path.join(here, 'heldPage.ts'),
  checkPage: path.join(here, 'checkPage.ts'),
  noWebrtc: path.join(here, 'features/noWebrtc.ts'),
  onionLinks: path.join(here, 'features/onionLinks.ts'),
  gpcPage: path.join(here, 'features/gpcPage.ts'),
  referrerPage: path.join(here, 'features/referrerPage.ts'),
  subtitlesPage: path.join(here, 'features/subtitlesPage.ts'),
  subtitlesOffscreen: path.join(here, 'features/subtitlesOffscreen.ts'),
};

// Scripts that keep something in a page. They share one global scope there, where a plain
// `close` or `status` is the window's own, so each is wrapped in a function of its own.
export const wrappedEntries = {
  cookieBanner: path.join(here, 'features/cookieBanner.ts'),
  reader: path.join(here, 'features/reader.ts'),
  darkMode: path.join(here, 'features/darkMode.ts'),
  flechaIsDark: path.join(here, 'features/flechaIsDark.ts'),
  writingField: path.join(here, 'features/writingField.ts'),
  signInFields: path.join(here, 'features/signInFields.ts'),
};

/** Libraries bundled into the Watch page; their licenses go along with the code. */
const WATCH_LIBRARIES = ['media-chrome', 'media-captions'];

export function copyFeatureStatic(out) {
  for (const f of ['ai.html', 'ai.css', 'boosts.html', 'boosts.css', 'check.html', 'held.html', 'held.css', 'tidy.html', 'tidy.css', 'unsafe.html', 'unsafe.css', 'writing.html', 'writing.css']) fs.copyFileSync(path.join(here, f), path.join(out, f));
  fs.copyFileSync(path.join(here, 'features/darkMode.css'), path.join(out, 'darkMode.css'));
  // The page nobody sees that listens to a tab for its subtitles.
  fs.writeFileSync(path.join(out, 'subtitlesOffscreen.html'), '<!doctype html>\n<meta charset="utf-8" />\n<script type="module" src="subtitlesOffscreen.js"></script>\n');
  for (const f of ['watch.html', 'watch.css']) fs.copyFileSync(path.join(here, f), path.join(out, f));
  fs.mkdirSync(path.join(out, 'licenses'), { recursive: true });
  for (const name of WATCH_LIBRARIES) fs.copyFileSync(path.join(here, '../../node_modules', name, 'LICENSE'), path.join(out, `licenses/${name}.txt`));
}
