/** Settings › Passwords reads and sets Chromium's autofill switches. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ICLOUD_PASSWORDS, passwordsView, setAutofill } from '../passwords.ts';
import { needsFullDiskAccess } from '../ui/browserImport.ts';

function fakeSetting(value: boolean, levelOfControl = 'controllable_by_this_extension') {
  return {
    value,
    async get() {
      return { value: this.value, levelOfControl };
    },
    async set({ value }: { value: boolean }) {
      this.value = value;
    },
  };
}

function fakeChrome(installed: string[] = []) {
  const services = {
    passwordSavingEnabled: fakeSetting(true),
    autofillAddressEnabled: fakeSetting(false),
    autofillCreditCardEnabled: fakeSetting(true, 'controlled_by_other_extensions'),
  };
  (globalThis as any).chrome = {
    privacy: { services },
    management: {
      async get(id: string) {
        if (!installed.includes(id)) throw new Error('not installed');
        return { id, enabled: true };
      },
    },
  };
  return services;
}

test('the Passwords pane shows Chromium’s switches and which ones it can’t change', async () => {
  fakeChrome();
  const view = await passwordsView();
  assert.equal(view.passwordSaving, true);
  assert.equal(view.addresses, false);
  assert.equal(view.cards, true);
  assert.deepEqual(view.locked, ['cards']);
  assert.equal(view.iCloudPasswords, false);
});

test('a switch changes Chromium’s setting and the pane reads it back', async () => {
  const services = fakeChrome([ICLOUD_PASSWORDS]);
  const view = await setAutofill('addresses', true);
  assert.equal(services.autofillAddressEnabled.value, true);
  assert.equal(view.addresses, true);
  assert.equal(view.iCloudPasswords, true);
  // A name that isn't one of the switches changes nothing.
  await setAutofill('history' as any, false);
  assert.equal(services.passwordSavingEnabled.value, true);
});

test('without chrome.privacy every switch is locked', async () => {
  (globalThis as any).chrome = { management: { get: async () => undefined } };
  const view = await passwordsView();
  assert.deepEqual(view.locked, ['passwordSaving', 'addresses', 'cards']);
});

test('Safari’s Full Disk Access message is recognized', () => {
  assert.ok(needsFullDiskAccess('macOS only lets apps read Safari’s data with Full Disk Access. Turn it on…'));
  assert.ok(!needsFullDiskAccess('No bookmarks were found'));
  assert.ok(!needsFullDiskAccess(undefined));
});
