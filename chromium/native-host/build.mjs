// Bundles the native messaging host into one file, chromium/native-host/dist/flecha-host.cjs,
// which install-native-host.sh points Chromium at, and beside it what shows iOS simulators, in a
// folder of its own. Needs Node 22.5+ to run (node:sqlite).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { licensesIn } from '../licenses.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const modules = path.join(here, '../../node_modules');

const bundle = async (entry, name) => {
  const outfile = path.join(here, 'dist', name);
  const { metafile } = await build({
    entryPoints: [path.join(here, entry)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    // The voice detector for subtitles goes in whole.
    loader: { '.wasm': 'binary' },
    // A single CommonJS file has no import.meta.url: some libraries want one, and so does the host to find its folder.
    banner: { js: "const hostUrl = require('node:url').pathToFileURL(__filename).href;" },
    define: { 'import.meta.url': 'hostUrl' },
    logLevel: 'warning',
    metafile: true,
  });
  // In the file itself, so they go wherever it goes.
  fs.appendFileSync(outfile, `\n/*!\n${licensesIn(metafile).replaceAll('*/', '* /')}\n*/\n`);
};
await Promise.all([bundle('main.ts', 'flecha-host.cjs'), bundle('simulatorHost.ts', 'simulator/flecha-simulator.cjs')]);

// serve-sim's native part, which shows iOS simulators, is looked for beside what loads it. It only
// runs on a Mac.
const native = path.join(here, 'dist/simulator/native');
fs.mkdirSync(native, { recursive: true });
fs.copyFileSync(path.join(modules, 'serve-sim/dist/native/serve-sim-native.node'), path.join(native, 'serve-sim-native.node'));
