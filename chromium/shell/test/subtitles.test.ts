/** What whisper heard, as subtitles: words, lines, times and files. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MODELS_URL,
  OFFERED_MODELS,
  cuesFrom,
  fileName,
  fillLines,
  isPhantom,
  keepWords,
  mediaTime,
  mergeShown,
  pickModel,
  surestLanguage,
  textOf,
  toSrt,
  toVtt,
  twoLines,
  wordsOf,
  wordsWithin,
  type FoundModel,
  type Shown,
  type Word,
} from '../../shared/subtitles.ts';
import { readUpTo } from '../lib/readUpTo.ts';
import { Resampler, mono, to16Bit } from '../lib/resample.ts';

/** Words of a third of a second each, from `at`. */
const say = (text: string, at = 0): Word[] => text.split(' ').map((w, i) => ({ text: ` ${w}`, from: at + i * 0.33, to: at + i * 0.33 + 0.3 }));

test('whisper answers in pieces of words, which are put together', () => {
  const words = wordsOf({
    segments: [
      {
        text: ' Bonjour à tous, et bienvenue.',
        words: [
          { word: ' Bonjour', start: 0.04, end: 0.49 },
          { word: ' à', start: 0.49, end: 0.55 },
          { word: ' tous', start: 0.58, end: 0.76 },
          { word: ',', start: 0.76, end: 0.8 },
          { word: ' et', start: 0.98, end: 1.0 },
          { word: ' bien', start: 1.08, end: 1.26 },
          { word: 'venue', start: 1.26, end: 1.58 },
          { word: '.', start: 1.58, end: 9 },
        ],
      },
    ],
  }, 2);
  assert.deepEqual(words.map((w) => w.text), [' Bonjour', ' à', ' tous,', ' et', ' bienvenue.']);
  assert.equal(textOf(words), 'Bonjour à tous, et bienvenue.');
  // Never past the end of the sound.
  assert.equal(words.at(-1)!.to, 2);
});

test('scripts without spaces keep one word per character', () => {
  const words = wordsOf({ segments: [{ text: '今日は', words: [{ word: '今', start: 0, end: 0.2 }, { word: '日', start: 0.2, end: 0.4 }, { word: 'は', start: 0.4, end: 0.5 }] }] });
  assert.equal(words.length, 3);
  assert.equal(textOf(words), '今日は');
});

test('an answer without words still gives its text', () => {
  assert.equal(textOf(wordsOf({ segments: [{ text: ' Hello there.', start: 0, end: 1 }] })), 'Hello there.');
});

test('what whisper makes up over silence and music is dropped', () => {
  for (const line of [' ...', '[Musique]', '(applause)', '♪ ♪', '*sigh*', "Sous-titres réalisés para la communauté d'Amara.org", 'Sous-titrage Société Radio-Canada', 'Untertitel im Auftrag des ZDF für funk, 2017', '']) {
    assert.ok(isPhantom(line), line);
  }
  // People do say these; only without a voice they're made up.
  assert.ok(!isPhantom('Thank you for watching.', 0.9));
  assert.ok(isPhantom('Thank you for watching.', 0.2));
  assert.ok(!isPhantom('Merci à tous.', 0.2));
  assert.ok(isPhantom('Something', 1, 0.9, -1.4));
  assert.ok(!isPhantom('Le sous-titrage est un métier.'));
});

test('a line said over and over is a loop', () => {
  const segments = Array.from({ length: 6 }, (_, i) => ({ text: ' Oh yeah.', start: i, end: i + 1 }));
  assert.equal(textOf(wordsOf({ segments })), 'Oh yeah. Oh yeah.');
});

test('the language, when whisper is sure of it', () => {
  assert.equal(surestLanguage({ language_probabilities: { fr: 0.94, en: 0.03 } }), 'fr');
  assert.equal(surestLanguage({ language_probabilities: { fr: 0.4, en: 0.38 } }), undefined);
  assert.equal(surestLanguage({}), undefined);
});

test('a word on screen is corrected once at most, then it stays', () => {
  let shown: Shown = { words: [], settled: 0 };
  shown = mergeShown(shown, say('Good mourning and'));
  assert.equal(textOf(shown.words), 'Good mourning and');
  // The longer result corrects it…
  shown = mergeShown(shown, say('Good morning, and welcome to the'));
  assert.equal(textOf(shown.words), 'Good morning, and welcome to the');
  // …and what was corrected isn't changed again, while the newer words may be.
  shown = mergeShown(shown, say('Hood morning, and welcome to this short lesson.'));
  assert.equal(textOf(shown.words), 'Good morning, and welcome to this short lesson.');
});

test('a result with a word more or less still joins in the right place', () => {
  let shown: Shown = mergeShown({ words: [], settled: 0 }, say('we are going to'));
  shown = mergeShown(shown, say('we are going to talk about'));
  shown = mergeShown(shown, say('So we are going to talk about bridges today'));
  assert.equal(textOf(shown.words), 'we are going to talk about bridges today');
});

test('a result that has nothing in common goes on from the same moment', () => {
  const settled: Shown = { words: say('one two three'), settled: 3 };
  const next = mergeShown(settled, say('alpha beta gamma delta epsilon'));
  assert.equal(textOf(next.words), 'one two three delta epsilon');
  // An empty one changes nothing: text doesn't blink away.
  assert.equal(mergeShown(settled, []), settled);
});

test('words a draft heard past the end of the piece stay until the next one has them', () => {
  const draft = mergeShown({ words: [], settled: 0 }, say('it often rains in April. Thank you'), 2.4);
  // The piece was cut after "April." (5 words of a third of a second).
  const piece = mergeShown(draft, say('It often rains in April.'), 1.7);
  assert.equal(textOf(piece.words), 'It often rains in April. Thank you');
  assert.equal(textOf(wordsWithin(piece.words, 1.7)), 'It often rains in April.');
  // Words settled already aren't there twice.
  assert.equal(textOf(mergeShown({ ...draft, settled: 7 }, say('It often rains in April.'), 1.7).words), 'it often rains in April. Thank you');
});

test('a full line never changes as words follow', () => {
  const words = say('Engineers begin by studying the ground on both sides of the river because a bridge is only as strong');
  let before: string[] = [];
  for (let i = 1; i <= words.length; i++) {
    const lines = fillLines(words.slice(0, i));
    assert.deepEqual(lines.slice(0, before.length - 1), before.slice(0, -1));
    assert.ok(lines.every((l) => l.length <= 42), lines.join('|'));
    before = lines;
  }
});

test('subtitles have two lines at most, and end with the sentence or the breath', () => {
  const cues = cuesFrom([...say('Good morning, and welcome to this short lesson. Today we are going to talk about how bridges are built.'), ...say('After that pause, let us continue.', 12)]);
  assert.equal(cues[0].text.replace('\n', ' '), 'Good morning, and welcome to this short lesson.');
  assert.equal(cues.at(-1)!.text, 'After that pause, let us continue.');
  assert.equal(cues.at(-1)!.from, 12);
  for (const [i, cue] of cues.entries()) {
    assert.ok(cue.text.split('\n').length <= 2);
    assert.ok(cue.text.split('\n').every((l) => l.length <= 46), cue.text);
    assert.ok(cue.to > cue.from);
    if (cues[i + 1]) assert.ok(cue.to <= cues[i + 1].from);
  }
});

test('two lines of about the same length', () => {
  assert.equal(twoLines(say('Short enough.')), 'Short enough.');
  const [a, b] = twoLines(say('Engineers begin by studying the ground on both sides of the river')).split('\n');
  assert.ok(Math.abs(a.length - b.length) < 12, `${a}|${b}`);
});

test('a passage played again takes the place of what was heard there', () => {
  const kept = keepWords(keepWords([], say('one two three', 0)), say('four five', 10));
  assert.equal(textOf(kept), 'one two three four five');
  assert.equal(textOf(keepWords(kept, say('uno dos tres', 0))), 'uno dos tres four five');
});

test('.srt', () => {
  assert.equal(
    toSrt([{ from: 0, to: 1.5, text: 'Bonjour à tous' }, { from: 3661.007, to: 3662, text: 'a --> b\n\nc' }]),
    '1\n00:00:00,000 --> 00:00:01,500\nBonjour à tous\n\n2\n01:01:01,007 --> 01:01:02,000\na → b\nc\n',
  );
});

test('.vtt', () => {
  assert.equal(toVtt([{ from: 0.25, to: 2, text: 'Q&A <b>\nnow' }]), 'WEBVTT\n\n00:00:00.250 --> 00:00:02.000\nQ&amp;A &lt;b&gt;\nnow\n');
});

test('a title as a file name', () => {
  assert.equal(fileName('A/B: "test" <1>?', 'srt', 'fr'), 'A B test 1.fr.srt');
  assert.equal(fileName('../../etc/passwd', 'vtt'), 'etc passwd.vtt');
  assert.equal(fileName('\u202egnp.exe', 'srt'), 'gnp.exe.srt');
  assert.equal(fileName('', 'srt'), 'Subtitles.srt');
  assert.equal(fileName('橋'.repeat(200), 'srt', 'ja'), `${'橋'.repeat(80)}.ja.srt`);
  assert.equal(fileName('🎬'.repeat(90), 'vtt'), `${'🎬'.repeat(80)}.vtt`);
});

test('a moment on the clock is a place in the video, through pauses, speeds and jumps', () => {
  const anchors = [
    { wall: 1000, media: 0, rate: 1 },
    { wall: 3000, media: 2, rate: 0 },
    { wall: 8000, media: 2, rate: 2 },
    { wall: 9000, media: 60, rate: 1 },
  ];
  assert.equal(mediaTime(anchors, 2000), 1);
  assert.equal(mediaTime(anchors, 5000), 2);
  assert.equal(mediaTime(anchors, 8500), 3);
  assert.equal(mediaTime(anchors, 10_000), 61);
  assert.equal(mediaTime([], 5), 0);
});

const model = (id: string, path = `/m/ggml-${id}.bin`): FoundModel => ({ id, path, size: 1 });

test('the model picked, else the best for what is asked', () => {
  const all = [model('tiny'), model('large-v3-turbo-q5_0'), model('small'), model('small.en')];
  assert.equal(pickModel(all, {})!.id, 'small');
  assert.equal(pickModel(all, { model: '/m/ggml-tiny.bin' })!.id, 'tiny');
  assert.equal(pickModel(all, { model: '/gone.bin' })!.id, 'small');
  // Turbo models can't translate, and ".en" ones know one language.
  assert.equal(pickModel([model('large-v3-turbo-q5_0'), model('base')], { translate: true })!.id, 'base');
  assert.equal(pickModel([model('small.en'), model('tiny')], {})!.id, 'tiny');
  assert.equal(pickModel([], {}), undefined);
});

test('the models offered are pinned to a version and a checksum', () => {
  assert.match(MODELS_URL, /^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\/$/);
  for (const m of OFFERED_MODELS) {
    assert.match(m.sha256, /^[0-9a-f]{64}$/);
    assert.ok(m.size > 1e8);
    assert.match(m.id, /^[\w.-]+$/);
  }
});

// ---- sound -------------------------------------------------------------------------------

test('a file is read whole, and one that never ends isn’t read for ever', async () => {
  const body = (parts: number) => new Response(new Uint8Array(parts * 10).fill(7)).body!;
  assert.deepEqual(await readUpTo(body(3), 30), new Uint8Array(30).fill(7));
  assert.equal(await readUpTo(body(3), 29), undefined);
  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({ pull: (to) => (sent++, to.enqueue(new Uint8Array(10))) });
  assert.equal(await readUpTo(endless, 100), undefined);
  assert.ok(sent < 20);
});

const tone = (hz: number, rate: number, seconds: number) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));
const level = (s: Float32Array) => Math.sqrt(s.reduce((sum, x) => sum + x * x, 0) / s.length);

function resample(input: Float32Array, rate: number, step: number) {
  const r = new Resampler(rate);
  const parts: number[] = [];
  for (let i = 0; i < input.length; i += step) parts.push(...r.push(input.subarray(i, i + step)));
  return Float32Array.from(parts);
}

test('48 and 44.1 kHz become 16 kHz, the same however the sound is cut up', () => {
  for (const rate of [48_000, 44_100, 16_000, 8000]) {
    const input = tone(440, rate, 0.5);
    const whole = resample(input, rate, input.length);
    const parts = resample(input, rate, 441);
    assert.ok(Math.abs(parts.length - 8000) < 40, `${rate}: ${parts.length}`);
    assert.ok(Math.abs(level(parts) - level(input)) < 0.01, `${rate}: ${level(parts)}`);
    for (let i = 200; i < 7000; i += 97) assert.ok(Math.abs(whole[i] - parts[i]) < 1e-4);
  }
});

test('what 16 kHz can’t hold is filtered out, not folded back', () => {
  assert.ok(level(resample(tone(12_000, 48_000, 0.3), 48_000, 480).subarray(200)) < 0.01);
});

test('channels are mixed, and samples stay in range', () => {
  assert.deepEqual([...mono([Float32Array.of(1, 0), Float32Array.of(0, 1)])], [0.5, 0.5]);
  assert.deepEqual([...to16Bit(Float32Array.of(2, -2, 0))], [32767, -32767, 0]);
});
