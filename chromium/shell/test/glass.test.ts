/** Settings › Appearance › Glass: kept, shown, and drawn on a colour that text can be read on. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../../shared/store.ts';
import { glassOf, glassTint, groundOf, spaceColour } from '../lib/glass.ts';
import { spaceTint } from '../lib/spaceTint.ts';
import { SPACE_COLORS } from '../ui/spaceChoices.ts';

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

test('The strength is one of three, and outlives the switch', () => {
  const store = new Store({ load: () => undefined, save: () => {} } as any);
  store.setPreferences({ glass: true });
  assert.equal(glassOf(store.state, false), 'normal');
  store.setPreferences({ glassStrength: 'strong' });
  store.setPreferences({ glassStrength: 'blinding' as any });
  assert.equal(glassOf(store.state, false), 'strong');
  store.setPreferences({ glass: false });
  assert.equal(glassOf(store.state, false), undefined);
  store.setPreferences({ glass: true });
  assert.equal(glassOf(store.state, false), 'strong');
});

test('No glass while macOS reduces transparency', () => {
  assert.equal(glassOf({ glass: true, glassStrength: 'strong' }, true), undefined);
});

test('The palette passes through unchanged; a middling colour goes lighter or darker', () => {
  for (const color of SPACE_COLORS) {
    const dark = spaceTint(color, true);
    assert.equal(glassTint(color), color);
    assert.equal(glassTint(dark), dark);
    assert.equal(groundOf(color), 'light');
    assert.equal(groundOf(dark), 'dark');
  }
  assert.equal(groundOf(glassTint('#5a9e6f')), 'light');
  assert.equal(groundOf(glassTint('#b03030')), 'dark');
  assert.equal(glassTint('#1b2a4a'), '#1b2a4a');
});

test('A Space without a colour gets the default one', () => {
  assert.equal(spaceColour(undefined), '#cdd9f7');
  assert.equal(spaceColour('undefined'), '#cdd9f7');
  assert.equal(spaceColour('#F5E7C4'), '#F5E7C4');
});
