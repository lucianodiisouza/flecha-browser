/** What the shell's background carries along. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

test('the background has no zod in it: only the native host checks the agents\' input', async () => {
  const { metafile } = await build({
    entryPoints: [fileURLToPath(new URL('../background.ts', import.meta.url))],
    bundle: true,
    format: 'esm',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  const zod = Object.values(metafile.outputs).flatMap((output) => Object.entries(output.inputs)).filter(([file, { bytesInOutput }]) => file.includes('node_modules/zod/') && bytesInOutput);
  assert.equal(zod.length, 0, 'import fail and text from shared/agentResult.ts, not from agentTools.ts');
});
