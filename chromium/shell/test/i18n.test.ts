/** Flecha in other languages (shared/i18n.ts), and that French keeps up with the sources. Run with `npm test`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { fold, language, languageFor, setLanguage, t, tMessage, tn, translateCommand } from '../../shared/i18n.ts';
import { fr, frMessages } from '../../shared/fr.ts';
import type { ImportNode } from '../../shared/importApply.ts';
import { Store } from '../../shared/store.ts';
import { pageTexts, type PageNode } from '../lib/pageText.ts';
import { flechaMenus } from '../lib/menus.ts';
import { nameImport } from '../lib/hostNames.ts';
import { compileBoost } from '../../shared/compileBoost.ts';

afterEach(() => void setLanguage('en'));

// ---- the sources ------------------------------------------------------------------------

const chromium = path.resolve(import.meta.dirname, '../..');
const files = ['shared', 'native-host', 'shell', 'shell/features', 'shell/lib', 'shell/ui']
  .flatMap((dir) => fs.readdirSync(path.join(chromium, dir)).map((name) => path.join(chromium, dir, name)))
  .filter((file) => /\.(ts|html)$/.test(file) && !/\/(fr|i18n)\.ts$|\.d\.ts$/.test(file));
const read = (extension: string) => files.filter((file) => file.endsWith(extension)).map((file) => fs.readFileSync(file, 'utf8'));

const VOID = new Set(['meta', 'link', 'input', 'br', 'img']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0', ensp: '\u2002', '#10': '\n' };
const decode = (text: string) => text.replace(/&(#?\w+);/g, (whole, name: string) => ENTITIES[name] ?? whole);

/** A page's HTML as the nodes pageTexts() reads: enough of a parser for Flecha's own pages, which close what they open. */
function parse(html: string): PageNode {
  const root = { nodeType: 1, nodeName: 'html', childNodes: [] as PageNode[] };
  const open = [root];
  for (const [, comment, close, name, attributes, text] of html.matchAll(/(<!--.*?-->|<!doctype[^>]*>)|<(\/?)([a-z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gis)) {
    if (comment) continue;
    if (text !== undefined) open.at(-1)!.childNodes.push({ nodeType: 3, nodeName: '#text', childNodes: [], data: decode(text) });
    else if (close) open.pop();
    else {
      const values = new Map([...attributes.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]));
      const element = { nodeType: 1, nodeName: name, childNodes: [] as PageNode[], getAttribute: (key: string) => values.get(key) ?? null };
      open.at(-1)!.childNodes.push(element);
      if (!VOID.has(name)) open.push(element);
    }
  }
  assert.equal(open.length, 1, 'every element is closed');
  return root;
}

const inPages = new Set(read('.html').flatMap((html) => pageTexts(parse(html)).map(({ text }) => text)));
/** `{name}` in a text and `${value}` in a template are the same gap. */
const gaps = (text: string) => text.replace(/\$\{[^{}]*\}|\{\w+\}/g, '{}');
/** The boosts' compiler, whose errors are shown too. */
const compiler = ['tokenizer/index.js', 'traverser/util.js'].map((file) => fs.readFileSync(path.join(chromium, '../node_modules/sucrase/dist/esm/parser', file), 'utf8'));
const code = [...read('.ts'), ...compiler].join('\n');
const codeWithGaps = gaps(code);

function inCode(text: string) {
  const literals = (plain: string) => [`'${plain.replaceAll("'", "\\'")}'`, `"${plain}"`, `\`${plain}\``];
  return literals(text).some((literal) => code.includes(literal)) || literals(gaps(text)).some((literal) => codeWithGaps.includes(literal));
}

test('every French text still has its English one in the sources', () => {
  const gone = [...Object.keys(fr).filter((text) => !inPages.has(text) && !inCode(text)), ...Object.keys(frMessages).filter((text) => !inCode(text))];
  assert.deepEqual(gone, [], 'the English text changed or went away: change it in fr.ts too, or remove it there');
});

test('a French text has the same placeholders as its English one', () => {
  const placeholders = (text: string) => [...new Set(text.match(/\{\w+\}/g))].sort();
  for (const [text, french] of [...Object.entries(fr), ...Object.entries(frMessages)]) {
    assert.deepEqual(placeholders(french), placeholders(text), text);
  }
});

test('French punctuation has its non-breaking spaces and curly apostrophes', () => {
  for (const french of [...Object.values(fr), ...Object.values(frMessages)]) {
    assert.doesNotMatch(french, / [:;!?»]|« |[\p{L}]'[\p{L}]|[\p{L}»][;!?](?!\w)/u, french);
  }
});

/** Names, hosts and file names, the same in every language. */
const SAME = /^(Flecha|Flechinha|Boosts|Claude( Code)?|English|Français|[Ee]sc|localhost|[^\sA-Z]*\.\S*(\s\S+)?)$/;

test('what is still in English (not an error: it shows as it is)', (context) => {
  const texts = new Set([...inPages].filter((text) => /[a-z]{2}/.test(text)));
  // t('…'), tn('…', '…'), and what is translated where it is shown: messages, menus, questions, the command bar's actions.
  for (const [, , text] of code.matchAll(/(?:[^.\w]t\(|\btn\(|\b(?:label|text|message|detail): (?=.[A-Z])|\bkeywords: |flash\((?:\w+, )?)(['"])((?:\\.|(?!\1).)+)\1/g)) texts.add(text.replaceAll("\\'", "'"));
  for (const [, , text] of code.matchAll(/\btn\((['"])(?:\\.|(?!\1).)+\1, '((?:\\.|[^'\\])+)'/g)) texts.add(text);
  for (const [, buttons] of code.matchAll(/\bbuttons: \[([^\]]+)\]/g)) for (const [, text] of buttons.matchAll(/'([^']+)'/g)) texts.add(text);
  const missing = [...texts].filter((text) => !Object.hasOwn(fr, text) && !Object.hasOwn(frMessages, text) && !SAME.test(text));
  if (missing.length) context.diagnostic(`No French for: ${missing.join(' | ')}`);
});

// ---- how it works -----------------------------------------------------------------------

test('the language is the chosen one, else the system’s, else English', () => {
  assert.equal(languageFor(undefined, 'fr-CH'), 'fr');
  assert.equal(languageFor(undefined, 'pt-BR'), 'en');
  assert.equal(languageFor(undefined, 'constructor'), 'en');
  assert.equal(languageFor('en', 'fr-CH'), 'en');
});

test('a language this version doesn’t have, as a state file can say, is the system’s or English', () => {
  for (const unknown of ['de', '__proto__', 'constructor', '', 3, {}, null] as never[]) {
    assert.equal(languageFor(unknown, 'fr-CH'), 'fr');
    assert.equal(languageFor(unknown, 'de-CH'), 'en');
    assert.equal(t('Copy Link', {}, unknown), 'Copy Link');
    setLanguage(unknown);
    assert.equal(language(), 'en');
    assert.equal(t('Copy Link'), 'Copy Link');
    assert.equal(tMessage('Delete “Work”?'), 'Delete “Work”?');
    assert.equal(tn('{n} tab', '{n} tabs', 2), '2 tabs');
  }
});

test('a text without a translation stays in English, placeholders filled in', () => {
  setLanguage('fr');
  assert.equal(t('Copy Link'), 'Copier le lien');
  assert.equal(t('A brand new {thing}', { thing: 'command' }), 'A brand new command');
  assert.equal(t('constructor'), 'constructor');
  // What a name holds is not a placeholder or a pattern.
  assert.equal(t('Switch to {name}', { name: '$& {name}' }), 'Passer à $& {name}');
  setLanguage('en');
  assert.equal(t('Copy Link'), 'Copy Link');
});

test('counts follow the language: French says "0 onglet", English "0 tabs"', () => {
  const tabs = (n: number) => tn('{n} tab', '{n} tabs', n);
  assert.deepEqual([0, 1, 2].map(tabs), ['0 tabs', '1 tab', '2 tabs']);
  setLanguage('fr');
  assert.deepEqual([0, 1, 2].map(tabs), ['0 onglet', '1 onglet', '2 onglets']);
  // Not translated: English words, so English rules.
  assert.equal(tn('{n} widget', '{n} widgets', 0), '0 widgets');
});

test('messages made elsewhere are matched with their names in them', () => {
  const warning = 'Couldn’t read bookmarks from Chrome (Work): Bookmarks is encrypted in a way Flecha doesn’t know.';
  assert.equal(tMessage(warning), warning);
  setLanguage('fr');
  assert.equal(tMessage(warning), 'Impossible de lire les signets de Chrome (Work)\u00a0: Bookmarks est chiffré d’une façon que Flecha ne connaît pas.');
  assert.equal(tMessage('typing into the page'), 'écrit dans la page');
  assert.equal(tMessage('clicking #save'), 'clique sur #save');
  assert.equal(tMessage('EACCES: permission denied'), 'EACCES: permission denied');
});

test('a name in quotes stays as it is, even when it is one of the messages', () => {
  setLanguage('fr');
  assert.equal(tMessage('Delete “cookies”?'), 'Supprimer «\u00a0cookies\u00a0»\u00a0?');
  assert.equal(tMessage('Delete “$& {name}” and its tabs?'), 'Supprimer «\u00a0$& {name}\u00a0» et ses onglets\u00a0?');
});

test('what an import leaves without a name gets a French one, and names stay as they are', () => {
  setLanguage('fr');
  const folder = (name: string, ...children: ImportNode[]): ImportNode => ({ kind: 'folder', name, children });
  const nothing = { bookmarkCount: 0, history: [], cookies: [], warnings: [] };
  const { name, bookmarks } = nameImport({ ...nothing, name: 'Imported Bookmarks', bookmarks: [folder('Work', folder('Untitled folder')), folder('Mobile Bookmarks')] });
  assert.deepEqual([name, bookmarks], ['Signets importés', [folder('Work', folder('Dossier sans nom')), folder('Signets du mobile')]]);
  const { arc } = nameImport({ ...nothing, name: 'Arc', arc: { favorites: [], spaces: ['Space', 'Settings'].map((title) => ({ name: title, pinned: [folder('Untitled folder')], today: [] })) } });
  assert.deepEqual(arc!.spaces.map((s) => [s.name, s.pinned]), [['Espace', [folder('Dossier sans nom')]], ['Settings', [folder('Dossier sans nom')]]]);
});

test('what is wrong in a boost is said in French', () => {
  setLanguage('fr');
  const wrong = (source: string) => tMessage(compileBoost('github.com.ts', source).error!);
  assert.equal(wrong('const a = ;'), 'github.com.ts, ligne 1, colonne 11\u00a0: élément inattendu');
  assert.equal(wrong('if (a {}'), 'github.com.ts, ligne 1, colonne 7\u00a0: élément inattendu, «\u00a0)\u00a0» attendu');
  assert.equal(wrong("const a = 'b;\n"), 'github.com.ts, ligne 1, colonne 11\u00a0: texte non fermé');
});

test('searching looks past accents and case', () => {
  assert.equal(fold('Réglages › Téléchargements'), 'reglages › telechargements');
});

test('a command is found by its French words, accents or not, and by its English ones', () => {
  const command = { label: 'View Archive', keywords: 'archive archived closed tabs history restore' };
  assert.deepEqual(translateCommand(command).label, 'View Archive');
  setLanguage('fr');
  const { label, keywords } = translateCommand(command);
  const words = `${label} ${keywords}`.toLowerCase().split(/\s+/);
  assert.equal(label, 'Voir l’archive');
  for (const typed of ['voir', "l'archive", 'archive', 'archivés', 'archives', 'ferme', 'closed', 'view']) assert.ok(words.some((word) => word.startsWith(typed)), typed);
});

test('a sentence with elements in it is one text; icons around it aren’t part of it', () => {
  const texts = (html: string) => pageTexts(parse(html)).map(({ text }) => text);
  assert.deepEqual(texts('<p>\n  Press <kbd>⌘</kbd> or\n  <kbd>⇧</kbd>, then go.</p>'), ['Press {0} or {1}, then go.', '⌘', '⇧']);
  assert.deepEqual(texts('<button title="Now"><i data-icon="zap"></i>Save <kbd>⌘S</kbd></button>'), ['Now', 'Save', '⌘S']);
  assert.deepEqual(texts('<script>var a = 1;</script><p>  </p>'), []);
});

test('menus are translated, but not the names of your Spaces and tabs', () => {
  setLanguage('fr');
  const store = new Store({ load: () => undefined, save: () => undefined });
  store.updateSpace(store.state.spaces[0].id, { name: 'Settings', emoji: '' });
  store.state.archive.unshift({ url: 'https://old.example/', title: 'New Tab', closedAt: 42 });
  const menus = flechaMenus(store.state, { stayOnTop: false, peek: false, keys: () => undefined, spaceModifier: 'Ctrl', windowMenu: 'Window' });
  assert.deepEqual(menus.map((m) => m.title), ['Espaces', 'Onglets', 'Archive', 'Window']);
  assert.equal(menus[0].items[0].text, 'Nouvel Espace');
  assert.ok(menus[0].items.some((i) => i.text === 'Settings'));
  assert.ok(menus[2].items.some((i) => i.text === 'New Tab'));
});
