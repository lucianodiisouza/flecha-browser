/** The Web Store's Switch to Chrome banner is found by its button, and nothing more is hidden. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bannerFor } from '../features/webstoreBannerMatch.ts';

type El = { textContent: string; parentElement: El | null; innerText?: string };
const el = (textContent: string, parentElement: El | null = null, innerText?: string): El => ({ textContent, parentElement, innerText });

test('the banner is the largest block around Get Chrome that holds only the banner', () => {
  const sentence = 'Passez à Chrome pour installer des extensions et des thèmes';
  const page = el(`${sentence}Installer Chrome${'Mots de passe iCloud, 7 M utilisateurs. '.repeat(20)}`);
  const section = el(`${sentence}Installer Chrome`, page);
  const row = el(`${sentence}Installer Chrome`, section);
  const button = el('Installer Chrome', row, 'Installer Chrome');
  assert.equal(bannerFor(button), section);
});

test('other buttons are left alone', () => {
  const parent = el('Ajouter à Google Chrome');
  assert.equal(bannerFor(el('Ajouter à Google Chrome', parent, 'Ajouter à Google Chrome')), undefined);
  assert.equal(bannerFor(el('Installer Chrome', null, 'Installer Chrome')), undefined);
});
