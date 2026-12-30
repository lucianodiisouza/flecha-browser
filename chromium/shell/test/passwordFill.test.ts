/** Which frame gets what Flecha types, on a stand-in for Chromium. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const PAGE = 'https://shop.example';
const AD = 'https://ad.example';

interface Frame {
  id: number;
  origin: string;
  fill?: boolean;
  newPassword?: boolean;
  code?: boolean;
  /** How many fields of that kind it says it has. */
  count?: number;
  /** The fields from this one on can't take the cursor. */
  stuckAt?: number;
}

const { outputFiles } = await build({
  stdin: { contents: `export * from './features/passwordFill'; export { listen } from './hub';`, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' },
  bundle: true,
  format: 'esm',
  write: false,
});
let copies = 0;

/** passwordFill.ts on a page with these frames, and what it did there. */
async function onPage(...frames: Frame[]) {
  const listeners: Array<(message: object, sender: object) => void> = [];
  const typed: Array<{ frame: number; text: string }> = [];
  const said: unknown[] = [];
  let focused = -1;
  const event = { addListener: () => undefined };
  const tab = { id: 7, windowId: 1, url: `${PAGE}/checkout` };
  const port = { name: 'flecha', sender: { id: 'flecha', url: 'chrome-extension://flecha/window.html?window=1' }, onMessage: { ...event, removeListener: () => undefined }, onDisconnect: event, postMessage: (m: { args?: unknown[]; name?: string }) => said.push(m.args?.[0] ?? m.name) };
  let connect = (_port: object) => Promise.resolve();
  (globalThis as any).chrome = {
    storage: { session: { get: async () => ({}), set: async () => undefined } },
    runtime: { id: 'flecha', getURL: (path: string) => `chrome-extension://flecha/${path}`, onMessage: { addListener: (fn: (typeof listeners)[number]) => listeners.push(fn) }, onConnect: { addListener: (fn: typeof connect) => (connect = fn) } },
    webNavigation: { onCommitted: event },
    debugger: {
      onDetach: event,
      attach: async () => undefined,
      detach: async () => undefined,
      sendCommand: async (_tab: object, method: string, params: { text: string }) => (method === 'Input.insertText' && typed.push({ frame: focused, text: params.text }), {}),
    },
    tabs: {
      onRemoved: event,
      get: async () => tab,
      sendMessage: async (_id: number, ask: { field: string; index?: number; password?: boolean }, to: { frameId?: number; documentId?: string }) => {
        const frame = frames.find((f) => (to.documentId ? to.documentId === `doc${f.id}` : f.id === to.frameId));
        const has = frame && { fill: frame.fill, new: frame.newPassword, code: frame.code }[ask.field];
        if (!has || (ask.index ?? 0) >= (frame.stuckAt ?? Infinity)) return { ok: false, count: 0, empty: false };
        focused = frame.id;
        return { ok: true, count: frame.count ?? 1, password: !!ask.password, empty: false };
      },
    },
  };
  // A copy of its own each time: the module remembers its pages.
  const source = `${outputFiles[0].text}\n// ${copies++}`;
  const fill = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  fill.listen(Promise.resolve());
  await connect(port);
  for (const { id, origin, fill = false, newPassword = false, code = false } of frames) {
    for (const fn of listeners) fn({ flecha: 'sign-in-fields', fill, newPassword, code }, { tab, frameId: id, origin, documentId: `doc${id}` });
  }
  await new Promise((r) => setTimeout(r, 0));
  return { fill, typed, said };
}

test('a code never goes into another site’s frame, and no key offers it', async () => {
  const { fill, typed, said } = await onPage({ id: 0, origin: PAGE }, { id: 3, origin: AD, code: true });
  assert.equal(fill.signInKind(7), undefined);
  await fill.fillCode(7, '123456');
  assert.deepEqual(typed, []);
  assert.deepEqual(said, ['No field for a code here']);
});

test('the page’s own frames take it, whichever came first', async () => {
  const { fill, typed } = await onPage({ id: 2, origin: AD, code: true }, { id: 5, origin: PAGE, code: true });
  assert.equal(fill.signInKind(7), 'code');
  await fill.fillCode(7, '123456');
  assert.deepEqual(typed, [{ frame: 5, text: '123456' }]);
});

test('a new password goes into another site’s frame only from a right-click there', async () => {
  const { fill, typed } = await onPage({ id: 3, origin: AD, newPassword: true }, { id: 4, origin: AD, newPassword: true });
  assert.equal(fill.signInKind(7), undefined);
  assert.equal(fill.signInKindAnywhere(7), 'new');
  await fill.suggestPassword(7);
  await fill.suggestPassword(7, 0);
  assert.deepEqual(typed, []);
  await fill.suggestPassword(7, 4);
  assert.deepEqual(typed.map((t) => t.frame), [4]);
});

test('Apple Passwords’ card never points at another site’s frame', async () => {
  const other = await onPage({ id: 3, origin: AD, fill: true });
  // Chromium's own list still opens there: it knows whose frame it is.
  assert.equal(other.fill.signInKind(7), 'fill');
  await other.fill.applePasswords(7);
  assert.deepEqual(other.said, ['This form is another site’s, inside the page']);
  const own = await onPage({ id: 0, origin: PAGE, fill: true });
  await own.fill.applePasswords(7);
  assert.deepEqual(own.said, [{ site: 'shop.example', password: true, open: true }]);
});

test('a code is a digit per box, and no box past it is touched', async () => {
  const { fill, typed, said } = await onPage({ id: 0, origin: PAGE, code: true, count: 100_000 });
  await fill.fillCode(7, '4821');
  assert.deepEqual(typed.map((t) => t.text), ['4', '8', '2', '1']);
  assert.deepEqual(said, ['Code filled']);
});

test('it says so when not every field was filled', async () => {
  const boxes = await onPage({ id: 0, origin: PAGE, code: true, count: 6, stuckAt: 3 });
  await boxes.fill.fillCode(7, '123456');
  assert.equal(boxes.typed.length, 3);
  assert.deepEqual(boxes.said, ['Only some of the fields were filled']);

  const many = await onPage({ id: 0, origin: PAGE, newPassword: true, count: 100_000 });
  await many.fill.suggestPassword(7);
  assert.equal(many.typed.length, 5);
  assert.deepEqual(many.said, ['Only some of the fields were filled']);

  const twice = await onPage({ id: 0, origin: PAGE, newPassword: true, count: 2 });
  await twice.fill.suggestPassword(7);
  assert.equal(twice.typed[0].text, twice.typed[1].text);
  assert.deepEqual(twice.said, ['Strong password filled']);
});
