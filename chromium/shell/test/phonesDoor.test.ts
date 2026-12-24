/** The door to a phone opens for Flecha's own page with a ticket, and nobody else. Run with `npm test`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Bundled first, as the host is: its imports have no extensions, which Node won't resolve.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const outfile = path.join(dir, 'phones.cjs');
await build({
  entryPoints: [fileURLToPath(new URL('../../native-host/phones.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  define: { 'import.meta.url': 'hostUrl' },
  banner: { js: "const hostUrl = require('node:url').pathToFileURL(__filename).href;" },
});
const { Phones, isOurPage, ticketIn } = (await import(pathToFileURL(outfile).href)).default;

const ORIGIN = 'chrome-extension://abdiaepfgbbhdjaecjipmaailijaaide';

/** Asks for a WebSocket and gives the status it got. */
const knock = (port: number, headers: Record<string, string>) =>
  new Promise<number>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==', ...headers } });
    req.on('response', (res) => (res.resume(), resolve(res.statusCode!)));
    req.on('upgrade', (res, socket) => (socket.destroy(), resolve(res.statusCode!)));
    req.on('error', reject);
    req.end();
  });

test('a web page, or a page without the right ticket, is turned away', async () => {
  const phones = new Phones(ORIGIN, () => undefined);
  const { port, ticket } = await phones.ticket('avd:none');
  const mine = `flecha-phone, ${ticket}`;
  assert.equal(await knock(port, { origin: 'https://example.com', 'sec-websocket-protocol': mine }), 403);
  assert.equal(await knock(port, { 'sec-websocket-protocol': mine }), 403);
  assert.equal(await knock(port, { origin: ORIGIN }), 403);
  assert.equal(await knock(port, { origin: ORIGIN, 'sec-websocket-protocol': `flecha-phone, ${'0'.repeat(64)}` }), 403);
  // A name that leads to this computer isn't its address (DNS rebinding).
  assert.equal(await knock(port, { host: `phone.example.com:${port}`, origin: ORIGIN, 'sec-websocket-protocol': mine }), 403);
  // Nothing else is served.
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
});

test('what the door checks', () => {
  assert.ok(isOurPage({ host: '127.0.0.1:4000', origin: ORIGIN }, 4000, ORIGIN));
  assert.ok(!isOurPage({ host: 'localhost:4000', origin: ORIGIN }, 4000, ORIGIN));
  assert.equal(ticketIn('flecha-phone, abc'), 'abc');
  assert.equal(ticketIn('other, abc'), undefined);
  assert.equal(ticketIn('flecha-phone'), undefined);
  assert.equal(ticketIn(undefined), undefined);
});
