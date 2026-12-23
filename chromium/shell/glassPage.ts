/**
 * Glass for the shell's small windows (Boosts, and any page that links tokens.css): build.mjs adds this
 * script and glass.css to them, so their own code needn't know. They wear the front window's Space colour.
 */
import type { UiState } from '../shared/types';
import { on } from './client';
import { reducedTransparency, shownTint, wearGlass } from './ui/glass';

const systemDark = matchMedia('(prefers-color-scheme: dark)');
let state: UiState | undefined;

function wear() {
  if (!state) return;
  const tint = shownTint(state, systemDark.matches);
  document.documentElement.style.setProperty('--glass-tint', tint);
  wearGlass(state, tint);
}

on('state', (s: UiState) => {
  state = s;
  wear();
});
for (const query of [systemDark, reducedTransparency]) query.addEventListener('change', wear);
