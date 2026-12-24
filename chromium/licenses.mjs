// The licenses of the libraries in a bundle: MIT, BSD and Apache-2.0 ask for theirs to go along with the code.
import fs from 'node:fs';
import path from 'node:path';

/** `metafile` is esbuild's list of what went into the bundle. */
export function licensesIn(metafile) {
  const libraries = new Set(Object.keys(metafile.inputs).flatMap((file) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(file)?.[0] ?? []));
  return [...libraries].sort().map((dir) => {
    const file = fs.readdirSync(dir).find((name) => /^licen[cs]e/i.test(name));
    const { name, license } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return `${name}\n\n${file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : license}`;
  }).join('\n\n----\n\n');
}
