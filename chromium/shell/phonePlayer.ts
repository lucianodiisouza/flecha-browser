/** A phone's picture and sound on the Phones page, decoded by WebCodecs: H.264 onto a canvas, Opus to the speakers. */
import { PACKET } from '../shared/phones';
import { annexbCodec, avccCodec, join, type Turn } from './lib/phoneScreen';

/** How far ahead sound is played, so that small delays aren't heard, and how much may pile up. */
const AHEAD = 0.06;
const PILED = 0.3;

export class PhonePlayer {
  turn: Turn = 0;
  muted = false;
  private context: CanvasRenderingContext2D;
  private video?: VideoDecoder;
  /** What the decoder has to know first; set again when the phone's picture changes size. */
  private config?: VideoDecoderConfig;
  /** Annex B parameters go in front of a whole picture. */
  private parameters?: Uint8Array;
  private frame?: VideoFrame;
  private clock = 0;
  private sound?: AudioDecoder;
  private speakers?: AudioContext;
  private playUntil = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    /** `picture`: the first one is there. `failed`: this decoder can't go on; what comes next starts at a whole picture. */
    private events: { picture(): void; failed(err: Error): void },
  ) {
    this.context = canvas.getContext('2d', { alpha: false })!;
  }

  take(kind: number, data: Uint8Array) {
    if (kind === PACKET.annexb) this.describe(annexbCodec(data), data);
    else if (kind === PACKET.avcc) this.describe(avccCodec(data), undefined, data);
    else if (kind === PACKET.key || kind === PACKET.delta) this.decode(kind === PACKET.key, data);
    else if (kind === PACKET.audioHeader) this.listen(data);
    else if (kind === PACKET.audio && this.sound?.state === 'configured' && !this.muted) this.sound.decode(new EncodedAudioChunk({ type: 'key', timestamp: performance.now() * 1000, data }));
  }

  // ---- the picture ----

  private describe(codec: string | undefined, parameters?: Uint8Array, description?: Uint8Array) {
    this.config = codec ? { codec, description, optimizeForLatency: true } : undefined;
    this.parameters = parameters;
    this.reset();
  }

  /** The next whole picture gets a new decoder. */
  private reset() {
    if (this.video && this.video.state !== 'closed') this.video.close();
    this.video = undefined;
  }

  private decode(key: boolean, data: Uint8Array) {
    if (!this.video) {
      if (!key || !this.config) return;
      const video = new VideoDecoder({
        output: (frame) => (video === this.video ? this.show(frame) : frame.close()),
        error: (err) => {
          if (video !== this.video) return;
          this.reset();
          this.events.failed(err);
        },
      });
      video.configure(this.config);
      this.video = video;
    }
    // The times only have to grow: each picture is shown as soon as it is there.
    this.video.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ++this.clock * 1000, data: key && this.parameters ? join(this.parameters, data) : data }));
  }

  /** Only the last picture is drawn, when the screen is ready for one. */
  private show(frame: VideoFrame) {
    if (this.frame) this.frame.close();
    else requestAnimationFrame(() => this.draw());
    this.frame = frame;
  }

  private draw() {
    const { frame, canvas, context } = this;
    if (!frame) return;
    this.frame = undefined;
    const { displayWidth: width, displayHeight: height } = frame;
    // Without its outermost pixels: scrcpy rounds the picture's size and fills what is left in black.
    const [across, down] = (this.turn % 2 ? [height, width] : [width, height]).map((side) => side - 2);
    if (canvas.width !== across || canvas.height !== down) Object.assign(canvas, { width: across, height: down });
    context.setTransform(1, 0, 0, 1, across / 2, down / 2);
    context.rotate((this.turn * Math.PI) / 2);
    context.drawImage(frame, -width / 2, -height / 2, width, height);
    frame.close();
    this.events.picture();
  }

  // ---- the sound ----

  private listen(header: Uint8Array) {
    if (this.sound && this.sound.state !== 'closed') this.sound.close();
    this.speakers ??= new AudioContext({ latencyHint: 'interactive' });
    // Sound isn't worth stopping the picture for.
    this.sound = new AudioDecoder({ output: (sound) => this.play(sound), error: (err) => console.warn('Flecha: no sound from the phone', err) });
    this.sound.configure({ codec: 'opus', sampleRate: 48_000, numberOfChannels: 2, description: header });
  }

  private play(sound: AudioData) {
    const speakers = this.speakers!;
    const now = speakers.currentTime;
    if (this.playUntil < now) this.playUntil = now + AHEAD;
    if (!this.muted && speakers.state === 'running' && this.playUntil < now + PILED) {
      const buffer = speakers.createBuffer(sound.numberOfChannels, sound.numberOfFrames, sound.sampleRate);
      for (let channel = 0; channel < sound.numberOfChannels; channel++) sound.copyTo(buffer.getChannelData(channel), { planeIndex: channel, format: 'f32-planar' });
      const source = speakers.createBufferSource();
      source.buffer = buffer;
      source.connect(speakers.destination);
      source.start(this.playUntil);
      this.playUntil += buffer.duration;
    }
    sound.close();
  }

  /** A page is silent until it has been clicked. */
  wake() {
    if (this.speakers?.state === 'suspended') void this.speakers.resume();
  }

  close() {
    this.reset();
    this.frame?.close();
    this.frame = undefined;
    if (this.sound && this.sound.state !== 'closed') this.sound.close();
    void this.speakers?.close();
  }
}
