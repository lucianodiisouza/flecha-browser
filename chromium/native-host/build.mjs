// Bundles the native messaging host into one file, chromium/native-host/dist/flecha-host.cjs,
// which install-native-host.sh points Chromium at. Needs Node 22.5+ to run (node:sqlite).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { licensesIn } from '../licenses.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const outfile = path.join(here, 'dist/flecha-host.cjs');

const { metafile } = await build({
  entryPoints: [path.join(here, 'host.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  logLevel: 'warning',
  metafile: true,
});
// In the file itself: it is the only one that is installed.
fs.appendFileSync(outfile, `\n/*!\n${licensesIn(metafile).replaceAll('*/', '* /')}\n*/\n`);
