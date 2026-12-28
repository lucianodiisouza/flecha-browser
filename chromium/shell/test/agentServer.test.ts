/** The agent bridge answers what it's sent, and stops when told to. Run with `npm test`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Bundled first, as the host is: its imports have no extensions, which Node won't resolve.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const outfile = path.join(dir, 'agentServer.cjs');
await build({
  entryPoints: [fileURLToPath(new URL('../../native-host/agentServer.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
});
const { McpBridge } = (await import(pathToFileURL(outfile).href)).default;

const headers = { authorization: 'Bearer secret', accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
const initialize = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
});

// A port per test: fetch would reuse a connection the last test's bridge has closed.
let port = 17390;

/** Who asks is agentPeer.test.ts's business, and takes the system a moment. */
const peer = { id: 'p', lock: 'p', app: 'test' };
const asked: Array<{ peer: unknown; client: { name?: string; session?: string } }> = [];

async function withBridge(run: (url: string, bridge: { stop(): Promise<void> }) => Promise<void>) {
  let client = {};
  const bridge = new McpBridge(
    (_mcp: unknown, who: unknown) => void asked.push({ peer: who, client }),
    () => 'secret',
    async (_socket: unknown, said: object) => ((client = said), peer),
  );
  await bridge.start((port += 10));
  try {
    await run(`http://127.0.0.1:${bridge.port}/mcp`, bridge);
  } finally {
    await bridge.stop();
  }
}

const timeout = 10_000;

test('a good request is answered', { timeout }, () =>
  withBridge(async (url) => {
    const res = await fetch(url, { method: 'POST', headers, body: initialize });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /serverInfo/);
  }));

test('a request comes with who it is from, known again by the id it got', { timeout }, () =>
  withBridge(async (url) => {
    asked.length = 0;
    const id = (await fetch(url, { method: 'POST', headers, body: initialize })).headers.get('mcp-session-id')!;
    assert.ok(id);
    const list = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' });
    await fetch(url, { method: 'POST', headers: { ...headers, 'mcp-session-id': id }, body: list });
    // One this server never gave, as after Flecha was reopened, is taken too.
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'user-agent': 'other/1', 'mcp-session-id': 'before' }, body: list })).status, 200);
    assert.deepEqual(asked.map((a) => [a.client.name, a.client.session, a.peer]), [['test', id, peer], ['test', id, peer], ['other/1', 'before', peer]]);
  }));

test('a wrong token or path is refused', { timeout }, () =>
  withBridge(async (url) => {
    assert.equal((await fetch(url, { headers: { ...headers, authorization: 'Bearer nope' } })).status, 401);
    assert.equal((await fetch(url, { headers: { accept: headers.accept } })).status, 401);
    assert.equal((await fetch(`${url}anything`, { headers })).status, 404);
  }));

test('a body that is not JSON gets a 400, and the bridge keeps running', { timeout }, () =>
  withBridge(async (url) => {
    assert.equal((await fetch(url, { method: 'POST', headers, body: '{bad' })).status, 400);
    assert.equal((await fetch(url, { method: 'POST', headers, body: initialize })).status, 200);
  }));

test('a body over the limit gets a 413', { timeout }, () =>
  withBridge(async (url) => {
    assert.equal((await fetch(url, { method: 'POST', headers, body: 'x'.repeat(5 * 1024 * 1024) })).status, 413);
  }));

test('stopping does not wait for an open event stream', { timeout }, () =>
  withBridge(async (url, bridge) => {
    const res = await fetch(url, { headers });
    assert.equal(res.status, 200);
    const ended = res.text().catch(() => {});
    await bridge.stop();
    await ended;
  }));
