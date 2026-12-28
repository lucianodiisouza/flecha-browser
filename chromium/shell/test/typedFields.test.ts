/** What the page's content script takes for work you would lose (features/typedFields.ts). Run with `npm test`. */
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

class FakeElement {
  isConnected = true;
  localName: string;
  type: string;
  name: string;
  constructor(localName: string, type = '', name = '') {
    Object.assign(this, { localName, type, name });
  }
  closest() {
    return null;
  }
  getAttribute() {
    return this.name;
  }
}

const listeners: Record<string, (e: unknown) => void> = {};
const page = globalThis as unknown as { Element: unknown; addEventListener: unknown; flechaTyped: Set<unknown>; flechaChanged?: boolean };
page.Element = FakeElement;
page.addEventListener = (type: string, fn: (e: unknown) => void) => (listeners[type] = fn);
await import('../features/typedFields.ts');

const fire = (type: string, field: unknown, more: object = {}) => listeners[type]({ isTrusted: true, composedPath: () => [field], ...more });

beforeEach(() => {
  page.flechaTyped.clear();
  page.flechaChanged = undefined;
});

test('what you choose counts, even inside a web component, which only lets `input` out', () => {
  for (const field of [new FakeElement('select'), new FakeElement('input', 'checkbox'), new FakeElement('input', 'radio'), new FakeElement('input', 'file')]) {
    for (const type of ['input', 'change']) {
      page.flechaChanged = undefined;
      fire(type, field);
      assert.equal(page.flechaChanged, true, `${field.localName} ${field.type} ${type}`);
    }
  }
});

test('a finished field counts after its step of the form has left the page', () => {
  const field = new FakeElement('input', 'text');
  fire('input', field, { inputType: 'insertText' });
  assert.ok(page.flechaTyped.has(field));
  assert.equal(page.flechaChanged, undefined);
  fire('change', field);
  field.isConnected = false;
  assert.equal(page.flechaChanged, true);
});

test('what the page does itself, a filled-in password and searches don’t', () => {
  fire('change', new FakeElement('select'), { isTrusted: false });
  fire('input', new FakeElement('input', 'password'));
  for (const field of [new FakeElement('input', 'search'), new FakeElement('input', 'text', 'q')]) {
    fire('input', field, { inputType: 'insertText' });
    fire('change', field);
  }
  assert.equal(page.flechaTyped.size, 0);
  assert.equal(page.flechaChanged, undefined);
});
