/**
 * Finds the speech in a stream of sound and cuts it at the pauses, into pieces whisper can take.
 * Silence and noise never reach whisper, which would make up words for them.
 *
 * Whether a moment has a voice in it is libfvad's answer: WebRTC's voice detector, compiled to
 * WebAssembly (@echogarden/fvad-wasm). It needs no model.
 */
import createFvad from '@echogarden/fvad-wasm';

/** What whisper listens at, in samples a second. */
export const RATE = 16_000;
/** The detector takes 10, 20 or 30 ms at a time. */
const FRAME_MS = 20;
export const FRAME = (RATE * FRAME_MS) / 1000;

export type VoiceDetector = (frame: Int16Array) => boolean;

interface Fvad {
  HEAP16: Int16Array;
  _malloc(size: number): number;
  _fvad_new(): number;
  _fvad_set_mode(vad: number, mode: number): number;
  _fvad_set_sample_rate(vad: number, rate: number): number;
  _fvad_process(vad: number, samples: number, length: number): number;
}

/** Quieter than this (of 32768) nobody speaks: about -52 dB. */
const HUSH = 80;

const loudness = (samples: Int16Array) => {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / (samples.length || 1));
};

/** The pitches a voice has, as the distance between two of its waves, at half the rate. */
const PITCH = { shortest: RATE / 2 / 400, longest: RATE / 2 / 70 };

/**
 * Whether a sound repeats itself as a voice does on its vowels. The detector takes a sudden
 * noise (rain, applause, a fan) for a voice until it has learned it; noise repeats nothing.
 */
export function isPitched(samples: Int16Array): boolean {
  // Half the rate is plenty, and the difference between neighbours takes out the rumble.
  const half = new Float32Array(samples.length >> 1);
  for (let i = 1; i < half.length; i++) half[i] = samples[i * 2] + samples[i * 2 + 1] - 0.9 * (samples[i * 2 - 2] + samples[i * 2 - 1]);
  const length = half.length - Math.floor(PITCH.longest);
  for (let lag = PITCH.shortest; lag <= PITCH.longest; lag++) {
    let [product, a, b] = [0, 0, 0];
    for (let i = 0; i < length; i++) {
      product += half[i] * half[i + lag];
      a += half[i] ** 2;
      b += half[i + lag] ** 2;
    }
    if (product > 0.5 * Math.sqrt(a * b) && product > 0) return true;
  }
  return false;
}

/** `wasm`: the library's fvad.wasm. Each detector follows one stream, whose background noise it learns. */
export async function voiceDetector(wasm: Uint8Array): Promise<VoiceDetector> {
  const lib = (await createFvad({ wasmBinary: wasm, locateFile: (name: string) => name })) as Fvad;
  const vad = lib._fvad_new();
  // 3: the surest it is a voice, the fewest noises taken for one.
  if (!vad || lib._fvad_set_mode(vad, 3) || lib._fvad_set_sample_rate(vad, RATE)) throw new Error('The voice detector didn’t start');
  const at = lib._malloc(FRAME * 2);
  return (frame) => {
    lib.HEAP16.set(frame, at >> 1);
    // Asked every time, so it keeps learning the noise; a hush is no voice whatever it says.
    return lib._fvad_process(vad, at, FRAME) === 1 && loudness(frame) > HUSH;
  };
}

export interface Piece {
  /** Counts up; a piece still open has the number it will end with. */
  number: number;
  samples: Int16Array;
  /** When its first sample was, in ms, on the clock push() is given. */
  at: number;
  /** The share of it with a voice in it. */
  voiced: number;
}

export interface CutterOptions {
  /** How long a pause ends a piece, in ms. */
  pause: number;
  /** The longest a piece gets, in ms: then it's cut at the quietest moment of its last third. */
  longest: number;
}

/** Live: short pieces, so the text comes soon. A recording: long ones, which whisper understands better. */
export const LIVE: CutterOptions = { pause: 420, longest: 7000 };
export const RECORDING: CutterOptions = { pause: 900, longest: 26_000 };

/** What's kept from before a voice is noticed, and the voice it takes to notice one (of the last frames). */
const LEAD_FRAMES = 15;
const NOTICE = { voiced: 6, of: 10 };
/** A piece with less voice than this is a click or a cough. */
const LEAST_VOICED_FRAMES = 10;
/** A voice is never this long (in frames) without a vowel: what sounds like one is noise. */
const VOWEL_WITHIN = 20;
/** Sound that comes later or earlier than expected by this much isn't the same passage. */
const GAP_MS = 400;

interface Frame {
  samples: Int16Array;
  at: number;
  voiced: boolean;
}

export class Cutter {
  private rest = new Int16Array(0);
  private before: Int16Array = new Int16Array(FRAME);
  private sinceVowel = Infinity;
  /** When the next sample should be, if nothing was missed. */
  private next: number | undefined;
  /** The last frames, while nobody speaks. */
  private lead: Frame[] = [];
  /** The piece being said. */
  private frames: Frame[] | undefined;
  private quiet = 0;
  private number = 1;

  private isVoice: VoiceDetector;
  private options: CutterOptions;

  constructor(isVoice: VoiceDetector, options: CutterOptions) {
    this.isVoice = isVoice;
    this.options = options;
  }

  /** Takes the next samples, the first of them at `at`; returns the pieces that ended with them. */
  push(samples: Int16Array, at: number): Piece[] {
    const done: Piece[] = [];
    if (this.next !== undefined && Math.abs(at - this.next) > GAP_MS) {
      done.push(...this.end());
      this.rest = new Int16Array(0);
    }
    const start = at - (this.rest.length / RATE) * 1000;
    const all = new Int16Array(this.rest.length + samples.length);
    all.set(this.rest);
    all.set(samples, this.rest.length);
    let i = 0;
    for (; i + FRAME <= all.length; i += FRAME) {
      const frame = all.slice(i, i + FRAME);
      done.push(...this.take({ samples: frame, at: start + (i / RATE) * 1000, voiced: this.hears(frame) }));
    }
    this.rest = all.slice(i);
    this.next = at + (samples.length / RATE) * 1000;
    return done;
  }

  private hears(frame: Int16Array) {
    const voice = this.isVoice(frame);
    // Two frames, for two waves of the lowest voice.
    const both = new Int16Array(FRAME * 2);
    both.set(this.before);
    both.set(frame, FRAME);
    this.before = frame;
    this.sinceVowel = voice && isPitched(both) ? 0 : this.sinceVowel + 1;
    return voice && this.sinceVowel <= VOWEL_WITHIN;
  }

  private take(frame: Frame): Piece[] {
    if (!this.frames) {
      this.lead.push(frame);
      const recent = this.lead.slice(-NOTICE.of);
      if (recent.filter((f) => f.voiced).length >= NOTICE.voiced) {
        this.frames = this.lead;
        this.lead = [];
        this.quiet = 0;
      } else if (this.lead.length > LEAD_FRAMES) this.lead.shift();
      return [];
    }
    this.frames.push(frame);
    this.quiet = frame.voiced ? 0 : this.quiet + 1;
    if (this.quiet * FRAME_MS >= this.options.pause) return this.end();
    if (this.frames.length * FRAME_MS >= this.options.longest) return this.cut();
    return [];
  }

  /** Nobody paused: cut where it's quietest, and what follows begins the next piece. */
  private cut(): Piece[] {
    const frames = this.frames!;
    const levels = frames.map((f) => loudness(f.samples));
    let best = frames.length - 1;
    let least = Infinity;
    for (let i = Math.floor(frames.length * 0.67); i < frames.length - 2; i++) {
      const level = levels[i - 1] + levels[i] + levels[i + 1];
      if (level < least) [least, best] = [level, i];
    }
    const piece = this.piece(frames.slice(0, best));
    this.frames = frames.slice(best);
    this.number++;
    return piece ? [piece] : [];
  }

  /** Ends the piece being said, if there is one: a pause, or the player's. */
  end(): Piece[] {
    const frames = this.frames;
    this.frames = undefined;
    this.lead = [];
    if (!frames) return [];
    // A little of the pause stays: a word cut short is misheard.
    const piece = this.piece(frames.slice(0, Math.max(1, frames.length - Math.max(0, this.quiet - 8))));
    this.quiet = 0;
    if (piece) this.number++;
    return piece ? [piece] : [];
  }

  /** Forgets everything not handed out yet. */
  drop() {
    this.frames = undefined;
    this.lead = [];
    this.rest = new Int16Array(0);
    this.next = undefined;
    this.quiet = 0;
    this.number++;
  }

  /** The piece being said, as far as it got. */
  get open(): Piece | undefined {
    return this.frames && this.piece(this.frames);
  }

  private piece(frames: Frame[]): Piece | undefined {
    const voiced = frames.filter((f) => f.voiced).length;
    if (voiced < LEAST_VOICED_FRAMES) return undefined;
    const samples = new Int16Array(frames.length * FRAME);
    frames.forEach((f, i) => samples.set(f.samples, i * FRAME));
    return { number: this.number, samples, at: frames[0].at, voiced: voiced / frames.length };
  }
}

/** Seconds of sound. */
export const lengthOf = (samples: Int16Array) => samples.length / RATE;

/** Samples as a WAV file, what whisper-server takes; short ones with silence after, or it refuses them. */
export function wav(samples: Int16Array): Buffer {
  const length = Math.max(samples.length, Math.round(RATE * 1.5));
  const file = Buffer.alloc(44 + length * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + length * 2, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20); // PCM
  file.writeUInt16LE(1, 22); // mono
  file.writeUInt32LE(RATE, 24);
  file.writeUInt32LE(RATE * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(length * 2, 40);
  Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).copy(file, 44);
  return file;
}
