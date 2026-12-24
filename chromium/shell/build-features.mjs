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
  heldPage: path.join(here, 'heldPage.ts'),
  checkPage: path.join(here, 'checkPage.ts'),
  noWebrtc: path.join(here, 'features/noWebrtc.ts'),
  onionLinks: path.join(here, 'features/onionLinks.ts'),
  gpcPage: path.join(here, 'features/gpcPage.ts'),
  referrerPage: path.join(here, 'features/referrerPage.ts'),
};

export function copyFeatureStatic(out) {
  for (const f of ['boosts.html', 'boosts.css', 'held.html', 'held.css', 'check.html']) fs.copyFileSync(path.join(here, f), path.join(out, f));
}
