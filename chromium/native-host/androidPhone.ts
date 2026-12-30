/**
 * An Android phone or emulator on screen. Tango (@yume-chan/adb) talks to it through the adb
 * server, and scrcpy's server, running on the phone, sends its picture and sound and takes the
 * touches and keys.
 *
 * Nothing listens on this computer for it: the connections go out through the adb server
 * (scrcpy's "forward" mode). Names and addresses never go through the phone's shell either: apps
 * open with scrcpy's own message, pages with adb's `abb_exec`, which has no shell.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { AdbServerClient, type Adb } from '@yume-chan/adb';
import { AdbServerNodeTcpConnector } from '@yume-chan/adb-server-node-tcp';
import { AdbScrcpyClient, AdbScrcpyForwardConnection, AdbScrcpyOptions3_3_3 } from '@yume-chan/adb-scrcpy';
import { AndroidKeyEventAction, AndroidMotionEventAction, ScrcpyPointerId, ScrcpyVideoCodecId, type ScrcpyMediaStreamPacket } from '@yume-chan/scrcpy';
import { BufferedReadableStream, ReadableStream, TransformStream, WritableStream } from '@yume-chan/stream-extra';
import {
  ANDROID_BUTTONS,
  ANDROID_KEYS,
  PACKET,
  SCRCPY,
  ScrcpyReader,
  androidLetter,
  androidName,
  installedApp,
  isAppId,
  isTypeable,
  localPort,
  parseScrcpyApps,
  pasteMessage,
  webPage,
  type PhoneApp,
  type PhoneInput,
  type ScrcpyPacket,
} from '../shared/phones';
import type { PhoneSession, Viewer } from './phones';
import { findScrcpy, run } from './phoneTools';

/** Enough for a tab, and what an emulator's own encoder keeps up with. */
const MAX_SIZE = 1600;
const ADB_PORT = 5037;
/** The pictures kept for a hidden page: about ten seconds, after which scrcpy sends a whole one anyway. */
const KEEP = 8 * 1024 * 1024;
/** How long scrcpy's server may take to start, on a phone that has just started itself. */
const SERVER_WAIT = 60_000;
const CTRL = 0x3000; // META_CTRL_ON | META_CTRL_LEFT_ON
const SHIFT = 0x41; // META_SHIFT_ON | META_SHIFT_LEFT_ON

/** Tango stops waiting for scrcpy's server after ten seconds, too soon when the computer is busy. If the server ends, Tango says so at once. */
class PatientConnection extends AdbScrcpyForwardConnection {
  override async getStreams() {
    const end = Date.now() + SERVER_WAIT;
    for (;;) {
      try {
        return await super.getStreams();
      } catch (err) {
        if (Date.now() > end) throw err;
      }
    }
  }
}

/**
 * Tango knows scrcpy's protocol up to 3.3. What 5 changed is how the media streams are cut
 * (ScrcpyReader) and that the picture's size comes in them, not before; the rest is the same.
 */
class ScrcpyOptions extends AdbScrcpyOptions3_3_3<true> {
  constructor(init: AdbScrcpyOptions3_3_3.Init<true>) {
    super(init, { version: SCRCPY.version });
  }

  override createConnection(adb: Adb) {
    const { scid, sendDummyByte, video, audio, control } = this.value;
    return new PatientConnection(adb, { scid: scid?.toString(), sendDummyByte, video, audio, control });
  }

  override async parseVideoStreamMetadata(stream: ReadableStream<Uint8Array>) {
    const buffered = new BufferedReadableStream(stream);
    await buffered.readExactly(4); // the codec, which we chose
    return { stream: buffered.release(), metadata: { codec: ScrcpyVideoCodecId.H264 } };
  }

  override createMediaStreamTransformer() {
    const reader = new ScrcpyReader();
    // Tango passes the packets on as they are, whatever their type.
    return new TransformStream<Uint8Array, ScrcpyPacket>({
      transform(chunk, controller) {
        for (const packet of reader.push(chunk)) controller.enqueue(packet);
      },
    }) as unknown as TransformStream<Uint8Array, ScrcpyMediaStreamPacket>;
  }
}

export class AndroidPhone implements PhoneSession {
  private size = { width: 0, height: 0 };
  /** Leaving pictures out until the next whole one: the page is hidden, or didn't keep up. */
  private skipping = false;
  private watched = true;
  private asked = false;
  /** What came while the page was hidden, since its last picture or the last whole one; undefined once that is too much. */
  private kept?: Array<{ key: boolean; data: Uint8Array }> = [];
  private keptSize = 0;
  /** An emulator lying on its side because of us. */
  private tilted?: boolean;
  /** Ports of this computer the phone reaches because of us. */
  private ports = new Set<string>();

  private constructor(
    private adbPath: string,
    private serial: string,
    private adb: Adb,
    private scrcpy: AdbScrcpyClient<ScrcpyOptions>,
    private viewer: Viewer,
    readonly system: string | undefined,
  ) {}

  static async open(adbPath: string, serial: string, viewer: Viewer): Promise<AndroidPhone> {
    // Starts adb's server if it isn't running.
    await run(adbPath, ['start-server']);
    const client = new AdbServerClient(new AdbServerNodeTcpConnector({ host: '127.0.0.1', port: ADB_PORT }));
    const adb = await client.createAdb({ serial });
    try {
      const id = newId();
      const options = new ScrcpyOptions({
        scid: id as never,
        tunnelForward: true,
        maxSize: MAX_SIZE,
        maxFps: 60,
        videoBitRate: 8_000_000,
        sendDeviceMeta: false,
        clipboardAutosync: false,
        // It would be a second program on the phone, to put back settings nothing here changes.
        cleanup: false,
        logLevel: 'warn',
      });
      const scrcpy = await withServer(adb, id, (file) => AdbScrcpyClient.start(adb, file, options));
      const phone = new AndroidPhone(adbPath, serial, adb, scrcpy, viewer, androidName(await adb.getProp('ro.build.version.sdk')));
      // They end with scrcpy, which is watched below.
      phone.watchPicture().catch(() => undefined);
      phone.watchSound().catch(() => undefined);
      // What scrcpy writes has to be read, or it stops at a full pipe.
      void scrcpy.output.pipeTo(new WritableStream({ write: (line) => console.error('[flecha-host] scrcpy:', line) })).catch(() => undefined);
      void Promise.race([scrcpy.exited, adb.disconnected]).then(
        () => viewer.gone(),
        () => viewer.gone(),
      );
      return phone;
    } catch (err) {
      await adb.close();
      throw err;
    }
  }

  private async watchPicture() {
    const { stream } = await this.scrcpy.videoStream;
    await (stream as unknown as ReadableStream<ScrcpyPacket>).pipeTo(
      new WritableStream({
        write: (packet) => {
          if (packet.type === 'size') {
            this.size = { width: packet.width, height: packet.height };
            this.viewer.say({ type: 'size', ...this.size, turn: 0 });
          } else if (packet.type === 'header') this.viewer.send(PACKET.annexb, packet.data);
          else this.picture(packet.key, packet.data);
        },
      }),
    );
  }

  /** A page that falls behind gets a whole new picture once it has caught up, not a late film. */
  private picture(key: boolean, data: Uint8Array) {
    if (!this.watched) return this.keep(key, data);
    if (this.viewer.behind()) this.skipping = true;
    else if (this.skipping && !key && !this.asked) {
      this.asked = true;
      void this.scrcpy.controller?.resetVideo();
    }
    if (this.skipping && (!key || this.viewer.behind())) return;
    this.skipping = this.asked = false;
    this.viewer.send(key ? PACKET.key : PACKET.delta, data);
  }

  private keep(key: boolean, data: Uint8Array) {
    if (key) {
      this.kept = [];
      this.keptSize = 0;
    }
    this.kept?.push({ key, data });
    this.keptSize += data.length;
    if (this.keptSize > KEEP) this.kept = undefined;
  }

  /** The page is back, or lost its way. A new whole picture takes an emulator seconds, so what was kept goes first. */
  private async resume() {
    const kept = this.watched || this.skipping ? undefined : this.kept;
    this.watched = true;
    if (kept) {
      for (const { key, data } of kept) this.viewer.send(key ? PACKET.key : PACKET.delta, data);
      return;
    }
    this.skipping = this.asked = true;
    await this.scrcpy.controller?.resetVideo();
  }

  private async watchSound() {
    const audio = await this.scrcpy.audioStream;
    // Before Android 11, or when the phone refuses.
    if (audio?.type !== 'success') return this.viewer.notice('noSound');
    await (audio.stream as unknown as ReadableStream<ScrcpyPacket>).pipeTo(
      new WritableStream({
        write: (packet) => {
          if (packet.type === 'header') this.viewer.send(PACKET.audioHeader, packet.data);
          else if (packet.type === 'frame' && this.watched && !this.viewer.behind()) this.viewer.send(PACKET.audio, packet.data);
        },
      }),
    );
  }

  async input(input: PhoneInput) {
    const to = this.scrcpy.controller;
    if (!to) return;
    // scrcpy leaves out a touch meant for a picture of another size, one from before a rotation.
    const place = (x: number, y: number) => ({
      pointerX: Math.round(x * this.size.width),
      pointerY: Math.round(y * this.size.height),
      videoWidth: this.size.width,
      videoHeight: this.size.height,
    });
    switch (input.type) {
      case 'touch': {
        const action = { down: AndroidMotionEventAction.Down, move: AndroidMotionEventAction.Move, up: AndroidMotionEventAction.Up }[input.action];
        return to.injectTouch({ action, pointerId: ScrcpyPointerId.Finger, ...place(input.x, input.y), pressure: input.action === 'up' ? 0 : 1, actionButton: 0, buttons: 0 });
      }
      case 'scroll':
        // A step is 64dp, and a phone about 900dp high.
        return to.injectScroll({ ...place(input.x, input.y), scrollX: clamp(input.dx * 7), scrollY: clamp(input.dy * -14), buttons: 0 });
      case 'text':
        if (!isTypeable(input.text)) return to.write(pasteMessage(input.text));
        // scrcpy takes 300 bytes at a time.
        for (let i = 0; i < input.text.length; i += 300) await to.injectText(input.text.slice(i, i + 300));
        return;
      case 'paste':
        return to.write(pasteMessage(input.text));
      case 'key': {
        const code = ANDROID_KEYS[input.key] ?? (input.command ? androidLetter(input.key) : undefined);
        if (code !== undefined) await this.press(code, (input.shift ? SHIFT : 0) | (input.command ? CTRL : 0));
        return;
      }
      case 'button':
        return this.press(ANDROID_BUTTONS[input.button]);
      case 'rotate':
        return this.rotate();
      case 'watch':
        if (input.on) return this.resume();
        this.watched = false;
        this.kept = [];
        this.keptSize = 0;
        return;
    }
  }

  /**
   * scrcpy turns the screen, then lets the phone's sensors decide again. A real phone's say nothing
   * new until it moves; an emulator's say upright all the time, so it is the emulator that is tilted.
   */
  private async rotate() {
    const follows = this.serial.startsWith('emulator-') && (await this.adb.subprocess.noneProtocol.spawnWaitText(['settings', 'get', 'system', 'accelerometer_rotation'])).trim() === '1';
    if (!follows) return this.scrcpy.controller?.rotateDevice();
    this.tilted = !(this.tilted ?? this.size.width > this.size.height);
    await run(this.adbPath, ['-s', this.serial, 'emu', 'sensor', 'set', 'acceleration', this.tilted ? '9.81:0:0' : '0:9.81:0']);
  }

  private async press(code: number, metaState = 0) {
    for (const action of [AndroidKeyEventAction.Down, AndroidKeyEventAction.Up]) {
      await this.scrcpy.controller?.injectKeyCode({ action, keyCode: code as never, repeat: 0, metaState: metaState as never });
    }
  }

  async apps(): Promise<PhoneApp[]> {
    // scrcpy knows the apps' names, which Android's own list doesn't give.
    return withServer(this.adb, newId(), async (file) =>
      parseScrcpyApps(await this.adb.subprocess.noneProtocol.spawnWaitText([`CLASSPATH=${file}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', SCRCPY.version, 'list_apps=true'])),
    );
  }

  async launch(app: string) {
    if (!isAppId(app)) throw new Error('No such app');
    await this.scrcpy.controller?.startApp(app);
  }

  async openUrl(address: string) {
    const url = webPage(address);
    if (!url) throw new Error('Only web pages open on a phone');
    // Before Android 11, only the phone's shell opens an address, and an address is no command.
    if (!this.adb.canUseFeature('abb_exec')) throw new Error('Opening a page needs Android 11 or later');
    const port = localPort(url);
    if (port) await this.reach(`tcp:${port}`);
    const args = ['activity', 'start-activity', '-a', 'android.intent.action.VIEW', '-d', url.href];
    const said = await this.adb.createSocketAndWait(`abb_exec:${args.join('\0')}`);
    const error = /^(?:Error|java\.\S+Exception)[^\n]*/m.exec(said)?.[0];
    if (error) throw new Error(error);
  }

  /** Lets the phone reach a port of this computer as its own (`adb reverse`), unless it already does. */
  private async reach(port: string) {
    const known = await this.adb.reverse.list();
    if (known.some((r) => r.localName === port)) return;
    await this.adb.reverse.addExternal(port, port);
    this.ports.add(port);
  }

  async screenshot(): Promise<string> {
    const said = Buffer.from(await this.adb.subprocess.noneProtocol.spawnWait(['screencap', '-p']));
    // A phone with two screens writes a warning before the picture.
    const start = said.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    if (start < 0) throw new Error('The phone sent no picture');
    return said.subarray(start).toString('base64');
  }

  async install(folder: string, files: string[]): Promise<string> {
    const list = () => this.adb.subprocess.noneProtocol.spawnWaitText(['pm', 'list', 'packages', '-3', '-f']);
    const before = await list();
    // -r replaces it, -t takes the test builds Android Studio makes.
    await run(this.adbPath, ['-s', this.serial, 'install', '-r', '-t', path.join(folder, files[0])], { timeout: 300_000 });
    const app = installedApp(before, await list());
    if (app) await this.launch(app);
    return app ?? '';
  }

  async close() {
    for (const port of this.ports) await this.adb.reverse.remove(port).catch(() => undefined);
    await this.scrcpy.close().catch(() => undefined);
    await this.adb.close().catch(() => undefined);
  }
}

const clamp = (n: number) => Math.max(-16, Math.min(16, n));

const newId = () => randomInt(1, 0x7fffffff).toString(16).padStart(8, '0');

/** Runs scrcpy's server from a copy on the phone, which goes as soon as it has been loaded. */
async function withServer<T>(adb: Adb, id: string, use: (file: string) => Promise<T>): Promise<T> {
  const server = findScrcpy();
  if (!server) throw new Error('scrcpy’s server is missing');
  const file = `/data/local/tmp/flecha-scrcpy-${id}.jar`;
  await AdbScrcpyClient.pushServer(
    adb,
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(server);
        controller.close();
      },
    }),
    file,
  );
  try {
    return await use(file);
  } finally {
    await adb.rm(file, { force: true }).catch(() => undefined);
  }
}

/** An emulator's virtual device, asked of its console; undefined when it isn't answering yet. */
export async function avdOf(adbPath: string, serial: string): Promise<string | undefined> {
  const said = await run(adbPath, ['-s', serial, 'emu', 'avd', 'name'], { timeout: 4000 }).catch(() => '');
  return said.split(/\r?\n/)[0]?.trim() || undefined;
}

/** Whether an emulator has finished starting. */
export const hasBooted = async (adbPath: string, serial: string) =>
  (await run(adbPath, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { timeout: 4000 }).catch(() => '')).trim() === '1';

/** The start of a file: whether it is a zip, as an .apk is. */
export function isZip(file: string): boolean {
  const start = Buffer.alloc(4);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, start, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  return start.toString('latin1') === 'PK\x03\x04';
}
