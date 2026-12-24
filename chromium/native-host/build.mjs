// Bundles the native messaging host into one file, chromium/native-host/dist/flecha-host.cjs,
// which install-native-host.sh points Chromium at, and what shows iOS simulators into dist/simulator. Needs Node 22.5+ to run (node:sqlite).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const bundle = async (entry, outfile) => {
  const { metafile } = await build({
    entryPoints: [path.join(here, entry)],
    outfile: path.join(here, 'dist', outfile),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    banner: { js: "const hostUrl = require('node:url').pathToFileURL(__filename).href;" },
    define: { 'import.meta.url': 'hostUrl' },
    logLevel: 'warning',
    metafile: true,
  });
  return Object.keys(metafile.inputs);
};
const inputs = [...(await bundle('host.ts', 'flecha-host.cjs')), ...(await bundle('simulatorHost.ts', 'simulator/flecha-simulator.cjs'))];

// serve-sim's native part, which shows iOS simulators, is looked for beside what loads it. It only
// runs on a Mac.
const native = path.join(here, 'dist/simulator/native');
fs.mkdirSync(native, { recursive: true });
fs.copyFileSync(path.join(here, '../../node_modules/serve-sim/dist/native/serve-sim-native.node'), path.join(native, 'serve-sim-native.node'));

// The licences of what is in the bundles go along with them.
const modules = path.join(here, '../../node_modules');
const names = inputs.flatMap((file) => /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1] ?? []);
const notices = [...new Set(names)].sort().map((name) => {
  const { version, license, repository } = JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8'));
  const file = fs.readdirSync(path.join(modules, name)).find((f) => /^licen[cs]e/i.test(f));
  const text = file ? fs.readFileSync(path.join(modules, name, file), 'utf8').trim() : `${license} license: https://spdx.org/licenses/${license}.html`;
  return `${name} ${version} (${license}) ${repository?.url ?? repository ?? ''}\n\n${text}\n`;
});
fs.writeFileSync(path.join(here, 'dist/THIRD-PARTY-LICENSES.txt'), notices.join(`\n${'-'.repeat(80)}\n\n`));
