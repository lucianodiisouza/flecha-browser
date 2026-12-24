/** Sound at any rate, as it comes, made into the 16 kHz whisper listens at. */
export const SPEECH_RATE = 16_000;

/** How many waves of the filter each side of a sample: enough to keep what's above 8 kHz out. */
const LOBES = 8;

export class Resampler {
  private step: number;
  private reach: number;
  private cutoff: number;
  /** Input kept for the samples to come, and where the next output sample is in it. */
  private kept = new Float32Array(0);
  private at: number;

  constructor(rate: number) {
    this.step = rate / SPEECH_RATE;
    // Going down, frequencies the new rate can't hold are filtered out, or they'd come back as noise.
    this.cutoff = Math.min(1, 1 / this.step) * 0.92;
    this.reach = Math.ceil(LOBES / this.cutoff);
    this.at = 0;
  }

  push(input: Float32Array): Float32Array {
    const all = new Float32Array(this.kept.length + input.length);
    all.set(this.kept);
    all.set(input, this.kept.length);
    const out = new Float32Array(Math.max(0, Math.ceil((all.length - this.reach - this.at) / this.step)));
    let count = 0;
    for (; this.at + this.reach < all.length && count < out.length; this.at += this.step) {
      const middle = Math.floor(this.at);
      let sum = 0;
      let weight = 0;
      for (let i = Math.max(0, middle - this.reach + 1); i <= middle + this.reach; i++) {
        const x = (i - this.at) * this.cutoff;
        if (Math.abs(x) >= LOBES) continue;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const w = sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / LOBES));
        sum += all[i] * w;
        weight += w;
      }
      out[count++] = weight ? sum / weight : 0;
    }
    const drop = Math.max(0, Math.floor(this.at) - this.reach);
    this.kept = all.slice(drop);
    this.at -= drop;
    return out.subarray(0, count);
  }
}

/** Channels as one. */
export function mono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0]?.length ?? 0);
  for (const channel of channels) for (let i = 0; i < out.length; i++) out[i] += channel[i] / channels.length;
  return out;
}

export function to16Bit(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i])) * 32767;
  return out;
}
