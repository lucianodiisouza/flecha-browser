// Builds the shell extension into chromium/shell/dist. `node build.mjs --watch` rebuilds on
// save; reload the extension (or the sidebar) to see the change. No Chromium build involved.
import { build, context } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { featureEntries, wrappedEntries, copyFeatureStatic } from './build-features.mjs';
import { buildAdblock } from './build-adblock.mjs';
import { fileURLToPath } from 'node:url';
import { licensesIn } from '../licenses.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = path.join(here, 'dist');
const ui = path.join(here, 'ui');

/**
 * Chromium keeps an extension's registered service worker, old script and all, while the
 * manifest's version stays the same (ServiceWorkerTaskQueue::ActivateExtension), so an app
 * update with a new background.js would go on running the old one. The version is Flecha's
 * (package.json) plus the build counter build-release.sh gives the app, so every build differs.
 */
function shellVersion() {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  let build = process.env.FLECHA_BUILD_NUMBER;
  try {
    build ??= execFileSync('git', ['-C', root, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return version;
  }
  return `${version}.${build}`;
}

function copyStatic() {
  fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
  manifest.version = shellVersion();
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const f of fs.readdirSync(ui)) if (/\.(css|svg)$/.test(f)) fs.copyFileSync(path.join(ui, f), path.join(out, f));
  fs.copyFileSync(
    path.join(root, 'node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2'),
    path.join(out, 'fonts/jetbrains-mono.woff2'),
  );
  // The sidebar page (ui/index.html), pointed at the shell's bundle, once per surface.
  const html = fs
    .readFileSync(path.join(ui, 'index.html'), 'utf8')
    .replace('src="app.js"', 'src="sidebar.js"')
    .replace('<link rel="stylesheet" href="onboarding.css" />', '$&\n    <link rel="stylesheet" href="shell.css" />\n    <link rel="stylesheet" href="glass.css" />');
  const pages = { window: 'window.html', panel: 'sidebar.html', newtab: 'newtab.html' };
  for (const [surface, page] of Object.entries(pages)) {
    let pageHtml = html.replace('<html>', `<html data-surface="${surface}">`);
    if (surface === 'window') pageHtml = pageHtml.replace('<title>', '<script src="kind.js"></script>\n    <title>');
    fs.writeFileSync(path.join(out, page), pageHtml);
  }
  fs.copyFileSync(path.join(here, 'shell.css'), path.join(out, 'shell.css'));
  // A Flechinha's frame page is window.html?kind=flechinha; this sends it on to the
  // Flechinha toolbar before the sidebar's code runs.
  fs.writeFileSync(
    path.join(out, 'kind.js'),
    "if (new URLSearchParams(location.search).get('kind') === 'flechinha') location.replace('flechinha.html' + location.search);\n",
  );
  fs.writeFileSync(path.join(out, 'flechinha.html'), fs.readFileSync(path.join(ui, 'flechinha.html'), 'utf8'));
  for (const f of ['settings.html', 'settings-shell.css']) fs.copyFileSync(path.join(here, f), path.join(out, f));
  copyFeatureStatic(out);
  // Every other page of the shell's gets Glass (glassPage.ts), whatever feature it belongs to.
  for (const f of fs.readdirSync(out)) {
    const page = path.join(out, f);
    const text = f.endsWith('.html') ? fs.readFileSync(page, 'utf8') : '';
    if (!text.includes('href="tokens.css"') || text.includes('href="glass.css"')) continue;
    fs.writeFileSync(page, text.replace('</head>', '  <link rel="stylesheet" href="glass.css" />\n    <script type="module" src="glassPage.js"></script>\n  </head>'));
  }
}

const options = {
  entryPoints: { background: path.join(here, 'background.ts'), sidebar: path.join(here, 'sidebar.ts'), settings: path.join(here, 'settings.ts'), flechinha: path.join(here, 'flechinha.ts'), glassPage: path.join(here, 'glassPage.ts'), ...featureEntries },
  bundle: true,
  format: 'esm',
  target: 'chrome140',
  outdir: out,
  logLevel: 'warning',
  metafile: true,
  plugins: [
    {
      name: 'static',
      setup: (b) =>
        b.onEnd(({ metafile }) => {
          copyStatic();
          if (metafile) fs.writeFileSync(path.join(out, 'licenses.txt'), `${licensesIn(metafile)}\n`);
        }),
    },
  ],
};

// A content script's stylesheet travels in its bundle (features/reader.ts).
const wrapped = { ...options, entryPoints: wrappedEntries, format: 'iife', loader: { '.css': 'text' }, plugins: [] };

await buildAdblock(out);

if (process.argv.includes('--watch')) {
  for (const each of [options, wrapped]) await (await context(each)).watch();
  console.log('shell: watching');
} else {
  await Promise.all([build(options), build(wrapped)]);
}
