/** Settings › Appearance › Glass is kept, shown and left alone by other changes. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../../shared/store.ts';

test('Glass is off at first, and only a yes or no changes it', () => {
  const store = new Store({ load: () => undefined, save: () => {} } as any);
  assert.ok(!store.state.glass);
  store.setPreferences({ glass: true });
  assert.equal(store.state.glass, true);
  store.setPreferences({ theme: 'dark' });
  assert.equal(store.state.glass, true);
  store.setPreferences({ glass: 'no' as any });
  assert.equal(store.state.glass, true);
  store.setPreferences({ glass: false });
  assert.equal(store.state.glass, false);
});
