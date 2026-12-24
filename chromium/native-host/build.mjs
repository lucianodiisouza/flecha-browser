// Bundles the native messaging host into one file, chromium/native-host/dist/flecha-host.cjs,
// which install-native-host.sh points Chromium at. Needs Node 22.5+ to run (node:sqlite).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fvad = path.join(here, '../../node_modules/@echogarden/fvad-wasm');

await build({
  entryPoints: [path.join(here, 'host.ts')],
  outfile: path.join(here, 'dist/flecha-host.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // The voice detector for subtitles goes in whole. Its loader wants an address of its own, which
  // a single CommonJS file has none of; its license asks to come along.
  loader: { '.wasm': 'binary' },
  define: { 'import.meta.url': '"data:"' },
  footer: { js: `/*! @echogarden/fvad-wasm\n${fs.readFileSync(path.join(fvad, 'LICENSE'), 'utf8').trim()}\n*/` },
  logLevel: 'warning',
});
