/** Subtitle files and languages. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeSubtitles, languageName, languageTag, parseSubtitleFile } from '../lib/subtitles.ts';

test('SRT, with Windows line ends and markup of its own', async () => {
  const srt = '1\r\n00:00:01,500 --> 00:00:03,000\r\n<font color="red">Hello</font> <i>there</i>\r\nQ&A, 1 < 2\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,000\r\n{\\an8}Up\r\n';
  assert.deepEqual(await parseSubtitleFile(srt), [
    { start: 1.5, end: 3, text: 'Hello <i>there</i>\nQ&amp;A, 1 &lt; 2' },
    { start: 60, end: 62, text: 'Up' },
  ]);
});

test('WebVTT and ASS', async () => {
  assert.deepEqual(await parseSubtitleFile('WEBVTT\n\n00:01.000 --> 00:02.000\n<v Thom>No.\n'), [{ start: 1, end: 2, text: 'No.' }]);
  const ass = '[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize\nStyle: Default,Arial,20\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\i1}Hallo{\\i0}, Welt\\Nzwei\n';
  assert.deepEqual(await parseSubtitleFile(ass), [{ start: 1, end: 2.5, text: 'Hallo, Welt\nzwei' }]);
});

test('nothing in a subtitle becomes a tag', async () => {
  const [line] = await parseSubtitleFile('1\n00:00:01,000 --> 00:00:02,000\n<img src=x onerror="alert(1)"><script>alert(1)</script><b>bold</b>\n');
  assert.equal(line.text, 'alert(1)<b>bold</b>');
  assert.deepEqual(await parseSubtitleFile('<!doctype html><p>Not found</p>'), []);
});

test('Unicode first, then the encoding of the language', () => {
  const bytes = (...b: number[]) => new Uint8Array(b);
  assert.equal(decodeSubtitles(new TextEncoder().encode('Привет'), 'rus'), 'Привет');
  assert.equal(decodeSubtitles(bytes(0xcf, 0xf0, 0xe8), 'rus'), 'При');
  assert.equal(decodeSubtitles(bytes(0xe9, 0x74, 0xe9), 'fre'), 'été');
  assert.equal(decodeSubtitles(bytes(0xff, 0xfe, 0x41, 0), 'eng'), 'A');
});

test('language codes, both kinds', () => {
  assert.deepEqual(['eng', 'fre', 'fra', 'ger', 'pob', 'pt_BR', 'fr'].map(languageTag), ['en', 'fr', 'fr', 'de', 'pt-BR', 'pt-BR', 'fr']);
  assert.equal(languageName('fre', 'en'), 'French');
  assert.equal(languageName('fre', 'fr'), 'Français');
  assert.equal(languageName('English [CC]', 'en'), 'English [CC]');
});
