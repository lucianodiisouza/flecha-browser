/**
 * An iOS simulator on screen. serve-sim's native part, loaded in this process, gives its picture
 * as H.264 and takes the touches and keys; Xcode's simctl does the rest. serve-sim's own web
 * server isn't used: phones.ts is the only door.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NativeCapture, NativeHid, Orientation } from '../../node_modules/serve-sim/src/native';
import { stagePasteboardText } from '../../node_modules/serve-sim/src/pasteboard';
import {
  HID_CODES,
  HID_COMMAND,
  HID_OPTION,
  HID_SHIFT,
  PACKET,
  isAppId,
  parseSimulatorApps,
  webPage,
  type PhoneApp,
  type PhoneInput,
  type Simulator,
} from '../shared/phones';
import type { PhoneSession, Viewer } from './phones';
import { run, tempFolder } from './phoneTools';

// serve-sim can type through Xcode's Device Hub by sending it key presses; not from here, where
// they could end up in another window.
process.env.SERVE_SIM_DISABLE_DEVICE_HUB_KEYBOARD = '1';

export class SimulatorPhone implements PhoneSession {
  private size = { width: 0, height: 0 };
  private landscape = false;
  private edge = 0;
  private skipping = false;
  private stopPicture?: () => void | Promise<void>;
  /** One change at a time, or two pictures could be left running. */
  private watching: Promise<void> = Promise.resolve();
  readonly system: string;

  private constructor(
    private simctl: string,
    private phone: Simulator,
    private capture: NativeCapture,
    private hid: NativeHid,
    private viewer: Viewer,
  ) {
    this.system = phone.system;
  }

  static async open(simctl: string, phone: Simulator, viewer: Viewer): Promise<SimulatorPhone> {
    const capture = new NativeCapture(phone.udid);
    await capture.start();
    const hid: NativeHid = new NativeHid(phone.udid, {
      getOrientation: () => (session.landscape ? 'landscape_right' : 'portrait'),
      supportsHomeIndicator: () => /^iPhone/.test(phone.model) && !/SE|iPhone-[678]\b/.test(phone.model),
    });
    const session: SimulatorPhone = new SimulatorPhone(simctl, phone, capture, hid, viewer);
    // From iOS 27, the simulator only takes keys from Xcode's own Device Hub.
    if (phone.version >= 27) viewer.notice('noTyping');
    void session.checkDeviceHub();
    await session.watch(true);
    return session;
  }

  /** Once Xcode's Device Hub has shown a simulator, that one no longer takes touches from elsewhere. */
  private async checkDeviceHub() {
    const said = await run(this.simctl, ['spawn', this.phone.udid, 'notifyutil', '-g', 'com.apple.coredevice.dtuhidd.active']).catch(() => '');
    if (/ 1\s*$/.test(said)) this.viewer.notice('deviceHub');
  }

  private watch(on: boolean): Promise<void> {
    return (this.watching = this.watching.catch(() => undefined).then(() => this.setPicture(on)));
  }

  private async setPicture(on: boolean) {
    const stop = this.stopPicture;
    this.stopPicture = undefined;
    await stop?.();
    if (!on) return;
    this.skipping = false;
    let asked = false;
    this.stopPicture = await this.capture.subscribeAvcc(async (frame) => {
      if (frame.width !== this.size.width || frame.height !== this.size.height) {
        this.size = { width: frame.width, height: frame.height };
        this.saySize();
      }
      // Each comes with its length and its kind in front, five bytes.
      const data = frame.data.subarray(5);
      if (frame.isDescription) return void this.viewer.send(PACKET.avcc, data);
      // Behind: wait for a whole picture, which the encoder gives when asked again.
      if (this.viewer.behind()) this.skipping = true;
      if (this.skipping && !frame.isKeyframe) {
        if (!asked && !this.viewer.behind()) {
          asked = true;
          this.watch(true).catch((err) => console.error('[flecha-host] simulator picture', err));
        }
        return;
      }
      this.skipping = false;
      this.viewer.send(frame.isKeyframe ? PACKET.key : PACKET.delta, data);
    });
  }

  /** The simulator's picture stays upright as the phone turns; the page turns it back. */
  private saySize() {
    this.viewer.say({ type: 'size', ...this.size, turn: this.landscape && this.size.width < this.size.height ? 3 : 0 });
  }

  async input(input: PhoneInput) {
    const { width, height } = this.size;
    switch (input.type) {
      case 'touch':
        if (input.action === 'down') this.edge = this.edgeAt(input.x, input.y);
        await this.hid.touch(({ down: 'begin', move: 'move', up: 'end' } as const)[input.action], input.x, input.y, width, height, this.edge);
        return;
      case 'scroll':
        // It ends its own drag, a little after the last one.
        void this.hid.scroll(input.dx * width, input.dy * height, width, height, input.x, input.y);
        return;
      case 'text': // not from a key: an emoji picker, dictation
      case 'paste':
        return this.paste(input.text);
      case 'key': {
        const usage = HID_CODES[input.code];
        if (usage !== undefined) await this.press(usage, [input.command && HID_COMMAND, input.option && HID_OPTION, input.shift && HID_SHIFT]);
        return;
      }
      case 'button':
        if (input.button === 'home' || input.button === 'lock') await this.hid.button(input.button);
        else if (input.button === 'recents') await this.hid.button('app_switcher');
        return;
      case 'rotate':
        if (await this.hid.orientation(this.landscape ? Orientation.portrait : Orientation.landscapeRight)) {
          this.landscape = !this.landscape;
          this.saySize();
        }
        return;
      case 'watch':
        return this.watch(input.on);
    }
  }

  /** The side a swipe starts from, when it is the system's: home from the bottom, notifications from the top. */
  private edgeAt(x: number, y: number) {
    const [bottom, top] = this.landscape ? [x < 0.02, x > 0.98] : [y > 0.98, y < 0.02];
    if (bottom) return this.landscape ? 1 : 3;
    if (top) return this.landscape ? 4 : 2;
    return 0;
  }

  private async press(usage: number, held: Array<number | false | undefined> = []) {
    const modifiers = held.filter((m): m is number => !!m);
    for (const m of modifiers) await this.hid.key('down', m);
    await this.hid.key('down', usage);
    await this.hid.key('up', usage);
    for (const m of modifiers.reverse()) await this.hid.key('up', m);
  }

  private async paste(text: string) {
    // Read back by serve-sim: simctl's own pbcopy may leave what was there before, and say nothing.
    const staged = await stagePasteboardText(this.phone.udid, text);
    if (!staged.ok) throw new Error(`The simulator's clipboard: ${staged.detail ?? staged.error}`);
    await this.press(HID_CODES.KeyV, [HID_COMMAND]);
  }

  async apps(): Promise<PhoneApp[]> {
    const list = await run(this.simctl, ['listapps', this.phone.udid]);
    return parseSimulatorApps(await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: list }));
  }

  async launch(app: string) {
    if (!isAppId(app)) throw new Error('No such app');
    await run(this.simctl, ['launch', this.phone.udid, app], { timeout: 60_000 });
  }

  /** A page of this computer needs nothing more: the simulator is on its network. */
  async openUrl(address: string) {
    const url = webPage(address);
    if (!url) throw new Error('Only web pages open on a phone');
    await run(this.simctl, ['openurl', this.phone.udid, url.href], { timeout: 60_000 });
  }

  async screenshot(): Promise<string> {
    const folder = tempFolder();
    try {
      const file = path.join(folder, 'screen.png');
      await run(this.simctl, ['io', this.phone.udid, 'screenshot', '--type=png', file]);
      return fs.readFileSync(file).toString('base64');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  async install(folder: string, files: string[], kind: 'apk' | 'app' | 'zip'): Promise<string> {
    if (kind === 'zip') {
      await run('/usr/bin/ditto', ['-x', '-k', path.join(folder, files[0]), path.join(folder, 'out')], { timeout: 120_000 });
    }
    const app = findApp(kind === 'zip' ? path.join(folder, 'out') : folder);
    if (!app) throw new Error('There is no .app in it');
    const info = path.join(app, 'Info.plist');
    const read = (key: string, as: string) => run('/usr/bin/plutil', ['-extract', key, as, '-o', '-', info]).catch(() => '');
    const id = (await read('CFBundleIdentifier', 'raw')).trim();
    const platforms = await read('CFBundleSupportedPlatforms', 'json');
    if (platforms && !platforms.includes('iPhoneSimulator')) {
      throw new Error('This app is built for real iPhones, and a simulator only runs builds made for it');
    }
    // A dropped folder comes without its files' permissions.
    if (kind === 'app') await run('/bin/chmod', ['-R', 'u+rwX,+x', app]);
    await run(this.simctl, ['install', this.phone.udid, app], { timeout: 300_000 });
    if (isAppId(id)) await this.launch(id);
    return id;
  }

  async close() {
    await this.watch(false);
    await this.hid.close().catch(() => undefined);
    await this.capture.stop().catch(() => undefined);
  }
}

/** The .app in a folder, as Xcode's zips have it: at the top, or in Payload or Products. */
function findApp(folder: string, depth = 0): string | undefined {
  const entries = fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== '__MACOSX');
  const app = entries.find((e) => e.name.endsWith('.app'));
  if (app) return path.join(folder, app.name);
  if (depth >= 3) return undefined;
  for (const e of entries) {
    const found = findApp(path.join(folder, e.name), depth + 1);
    if (found) return found;
  }
  return undefined;
}
