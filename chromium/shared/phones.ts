/**
 * Phones in a tab: what the native host (native-host/phones.ts), the background (shell/phones.ts)
 * and the Phones page (shell/phonesPage.ts) say to each other, and what can be worked out without
 * Node or a browser: the tools' answers, scrcpy's stream, keys.
 */

// ---- the list ------------------------------------------------------------------

export type PhoneKind = 'emulator' | 'phone' | 'simulator';

export interface Phone {
  /** `avd:<name>`, `usb:<serial>` or `sim:<udid>`. */
  id: string;
  kind: PhoneKind;
  name: string;
  /** `Android 16`, `iOS 26.4`; unknown for a plugged-in phone until it is opened. */
  system?: string;
  /** Its system image comes with Google Play. */
  play?: boolean;
  /** `unauthorized`: a plugged-in phone that hasn't allowed this computer yet. */
  state: 'off' | 'starting' | 'on' | 'unauthorized' | 'offline';
  /** Flecha started it, so Flecha may stop it: when asked, and on quit. */
  ours: boolean;
}

/** What isn't on this computer; the page says how to get each one. */
export type MissingTool = 'adb' | 'emulator' | 'avd' | 'scrcpy' | 'xcode' | 'simulators';

export interface PhonesView {
  phones: Phone[];
  missing: MissingTool[];
  /** iOS simulators only run on a Mac. */
  mac: boolean;
}

/**
 * scrcpy's server, the small program that sends an Android phone's screen. Its protocol changes
 * between versions, so this one and no other, checked by its SHA-256.
 */
export const SCRCPY = {
  version: '5.0.1',
  size: 733_930,
  sha256: '764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536',
  url: 'https://github.com/Genymobile/scrcpy/releases/download/v5.0.1/scrcpy-server-v5.0.1',
};

// ---- what the page and the host say over the WebSocket ---------------------------

/** The WebSocket's protocol; the ticket is named beside it. */
export const PHONE_PROTOCOL = 'flecha-phone';

/** The first byte of a binary message from the host; the rest is its content. */
export const PACKET = {
  /** H.264 parameters as Annex B (scrcpy): they go in front of the next key frame. */
  annexb: 1,
  /** H.264 parameters as an avcC box (the simulator): the decoder's description. */
  avcc: 2,
  key: 3,
  delta: 4,
  /** Opus's header, then its packets. */
  audioHeader: 5,
  audio: 6,
} as const;

export type PhoneButton = 'back' | 'home' | 'recents' | 'lock';

/** Places are fractions of the phone's picture as the host sends it. */
export type PhoneInput =
  | { type: 'touch'; action: 'down' | 'move' | 'up'; x: number; y: number }
  | { type: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'paste'; text: string }
  /** A key that writes nothing, or with ⌘ or Ctrl (`command`), as in ⌘A; for a simulator, any key. By its KeyboardEvent.key and .code. */
  | { type: 'key'; key: string; code: string; shift?: boolean; option?: boolean; command?: boolean }
  | { type: 'button'; button: PhoneButton }
  | { type: 'rotate' }
  /** The tab is hidden: no picture until it's back. */
  | { type: 'watch'; on: boolean };

export interface PhoneApp {
  id: string;
  name: string;
  system?: boolean;
}

/** What the page asks for and the host answers, by name. */
export interface PhoneRequests {
  apps(): PhoneApp[];
  launch(app: string): void;
  openUrl(url: string): void;
  /** A PNG, in base64. */
  screenshot(): string;
  /** The files follow as binary messages, one after the other; answers the app it opened. */
  install(kind: 'apk' | 'app' | 'zip', files: PhoneFile[]): string;
}

/** A dropped file: its path inside the .app, and its size. */
export interface PhoneFile {
  path: string;
  size: number;
}

export type ToPhone = PhoneInput | { type: 'request'; id: number; name: keyof PhoneRequests; args: unknown[] };

/** Why a phone's picture ended, or something to know about it; the page has the words. */
export type PhoneNotice = 'deviceHub' | 'noTyping' | 'noSound';

export type FromPhone =
  | { type: 'ready'; phone: Phone; notices: PhoneNotice[] }
  /** The picture's size changed (a rotation). `turn`: quarter turns clockwise to show it upright. */
  | { type: 'size'; width: number; height: number; turn: number }
  | { type: 'answer'; id: number; value?: unknown; error?: string }
  | { type: 'gone'; error?: string };

// ---- names that end up in a command ------------------------------------------------

/** An Android package or an iOS bundle identifier. */
export const isAppId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/.test(id) && id.length <= 255;
export const isUdid = (id: string) => /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i.test(id);

/** A web page's address, or undefined for anything else. */
export function webPage(address: string): URL | undefined {
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The port of a page served by this computer, which a phone only reaches through `adb reverse`. */
export function localPort(url: URL): number | undefined {
  const host = url.hostname.toLowerCase();
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]' && !host.endsWith('.localhost')) return undefined;
  return Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
}

/** A path inside a dropped .app, or undefined when it would land outside of it. */
export function insidePath(path: string): string | undefined {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length || path.startsWith('/') || /[\0\\]/.test(path) || parts.some((p) => p === '..' || p === '.')) return undefined;
  return parts.join('/');
}

// ---- the tools' answers ------------------------------------------------------------

export interface AdbDevice {
  serial: string;
  state: 'on' | 'unauthorized' | 'offline';
  model?: string;
}

/** `adb devices -l`. */
export function parseAdbDevices(text: string): AdbDevice[] {
  const devices: AdbDevice[] = [];
  for (const line of text.split(/\r?\n/)) {
    // Not the heading, nor what adb says as it starts (`* daemon started successfully`).
    if (!line.trim() || line.startsWith('*') || line.startsWith('List of devices')) continue;
    const match = /^(\S.*?)\s+(device|unauthorized|authorizing|connecting|offline|no permissions|recovery|sideload|bootloader)\b(.*)$/.exec(line);
    if (!match) continue;
    const [, serial, state, rest] = match;
    devices.push({
      serial,
      state: state === 'device' ? 'on' : state === 'unauthorized' || state === 'authorizing' ? 'unauthorized' : 'offline',
      model: /\bmodel:(\S+)/.exec(rest)?.[1].replace(/_/g, ' '),
    });
  }
  return devices;
}

/** `emulator -list-avds`, which may write notes of its own between the names. */
export const parseAvds = (text: string) => text.split(/\r?\n/).filter((line) => /^[A-Za-z0-9._-]+$/.test(line));

const ANDROID: Record<number, string> = { 26: '8.0', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16' };

/** An Android version by its API level: `36.1` is still Android 16. */
export function androidName(api: string): string | undefined {
  const level = parseInt(api, 10);
  if (!level) return undefined;
  return ANDROID[level] ? `Android ${ANDROID[level]}` : `Android, API ${api}`;
}

/** A virtual device's config.ini. */
export function parseAvdConfig(text: string): { name?: string; system?: string; play: boolean } {
  const value = (key: string) => new RegExp(`^${key.replace(/\./g, '\\.')}\\s*=\\s*(.*?)\\s*$`, 'm').exec(text)?.[1] || undefined;
  const api = /android-([\d.]+)/.exec(`${value('target') ?? ''} ${value('image.sysdir.1') ?? ''}`)?.[1];
  return { name: value('avd.ini.displayname'), system: api && androidName(api), play: value('PlayStore.enabled') === 'true' };
}

/** The console port for the next emulator: an even one, whose neighbour is adb's. */
export function freeEmulatorPort(serials: string[]): number | undefined {
  for (let port = 5554; port <= 5682; port += 2) if (!serials.includes(`emulator-${port}`)) return port;
  return undefined;
}

export interface Simulator {
  udid: string;
  name: string;
  /** `iOS 26.4` */
  system: string;
  version: number;
  on: boolean;
  /** Shut down, or booting and shutting down. */
  state: string;
  /** `iPhone-17-Pro` */
  model: string;
}

/** `simctl list -j devices`: the iPhones and iPads that can run, the latest iOS first. */
export function parseSimulators(json: string): Simulator[] {
  const { devices } = JSON.parse(json) as { devices?: Record<string, Array<Record<string, unknown>>> };
  const list: Simulator[] = [];
  for (const [runtime, entries] of Object.entries(devices ?? {})) {
    const version = /\.iOS-([\d-]+)$/.exec(runtime)?.[1].split('-').map(Number);
    if (!version) continue;
    for (const d of entries) {
      if (d.isAvailable === false || !isUdid(String(d.udid))) continue;
      list.push({
        udid: String(d.udid),
        name: String(d.name),
        system: `iOS ${version.join('.')}`,
        version: version[0] + (version[1] ?? 0) / 100,
        on: d.state === 'Booted',
        state: String(d.state),
        model: String(d.deviceTypeIdentifier ?? '').split('.').pop() ?? '',
      });
    }
  }
  return list.sort((a, b) => b.version - a.version);
}

/** scrcpy's `list_apps=true`: ` - Name    package`, a star for the system's own; a name of 30 letters or more has its package on the next line. */
export function parseScrcpyApps(text: string): PhoneApp[] {
  const apps: PhoneApp[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const mark = /^ ([*-]) /.exec(line)?.[1];
    if (!mark) return;
    const below = /^ {34}(\S+)$/.exec(lines[i + 1] ?? '')?.[1];
    const id = below ?? line.slice(34).trim();
    if (isAppId(id)) apps.push({ id, name: (below ? line.slice(3) : line.slice(3, 33)).trim(), system: mark === '*' });
  });
  return byName(apps);
}

/** `simctl listapps`, once plutil has made it JSON. */
export function parseSimulatorApps(json: string): PhoneApp[] {
  const apps = JSON.parse(json) as Record<string, Record<string, unknown>>;
  return byName(
    Object.entries(apps)
      .filter(([id, app]) => isAppId(id) && !(app.SBAppTags as string[] | undefined)?.includes('hidden'))
      .map(([id, app]) => ({ id, name: String(app.CFBundleDisplayName || app.CFBundleName || id), system: app.ApplicationType === 'System' })),
  );
}

/** Your own apps first, each part by name. */
const byName = (apps: PhoneApp[]) => apps.sort((a, b) => Number(!!a.system) - Number(!!b.system) || a.name.localeCompare(b.name));

/**
 * The app an install added or replaced, from `pm list packages -3 -f` before and after it: an
 * update moves the app to a new folder too.
 */
export function installedApp(before: string, after: string): string | undefined {
  const known = new Set(before.split(/\r?\n/));
  const line = after.split(/\r?\n/).find((l) => l.startsWith('package:') && !known.has(l));
  const id = line?.slice(line.lastIndexOf('=') + 1).trim();
  return id && isAppId(id) ? id : undefined;
}

// ---- scrcpy's stream -----------------------------------------------------------------

export type ScrcpyPacket =
  | { type: 'size'; width: number; height: number }
  | { type: 'header'; data: Uint8Array }
  | { type: 'frame'; key: boolean; data: Uint8Array };

/**
 * Cuts a scrcpy 5 media stream into packets. Each has a 12-byte header: a first bit for a new
 * picture size (width and height follow), or two flags, a time and the length of what comes next.
 */
export class ScrcpyReader {
  private rest = new Uint8Array(0);

  push(chunk: Uint8Array): ScrcpyPacket[] {
    let data = chunk;
    if (this.rest.length) {
      data = new Uint8Array(this.rest.length + chunk.length);
      data.set(this.rest);
      data.set(chunk, this.rest.length);
    }
    const packets: ScrcpyPacket[] = [];
    let at = 0;
    while (data.length - at >= 12) {
      const view = new DataView(data.buffer, data.byteOffset + at, 12);
      const flags = view.getUint8(0);
      if (flags & 0x80) {
        packets.push({ type: 'size', width: view.getUint32(4), height: view.getUint32(8) });
        at += 12;
        continue;
      }
      const end = at + 12 + view.getUint32(8);
      if (data.length < end) break;
      const body = data.slice(at + 12, end);
      packets.push(flags & 0x40 ? { type: 'header', data: body } : { type: 'frame', key: !!(flags & 0x20), data: body });
      at = end;
    }
    this.rest = data.slice(at);
    return packets;
  }
}

/** scrcpy's "set the clipboard, then paste it", without asking for a receipt (a sequence of 0). */
export function pasteMessage(text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  const message = new Uint8Array(14 + body.length);
  message[0] = 9;
  message[9] = 1;
  new DataView(message.buffer).setUint32(10, body.length);
  message.set(body, 14);
  return message;
}

// ---- keys ----------------------------------------------------------------------------

/** Android's key codes for the keys that write nothing (KeyEvent). */
export const ANDROID_KEYS: Record<string, number> = {
  Enter: 66,
  Backspace: 67,
  Delete: 112,
  Tab: 61,
  Escape: 111,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Home: 122,
  End: 123,
  PageUp: 92,
  PageDown: 93,
};
export const ANDROID_BUTTONS: Record<PhoneButton, number> = { back: 4, home: 3, recents: 187, lock: 26 };
/** KeyEvent.KEYCODE_A to Z. */
export const androidLetter = (key: string) => (/^[a-z]$/i.test(key) ? 29 + key.toLowerCase().charCodeAt(0) - 97 : undefined);

/**
 * USB keyboard usages by KeyboardEvent.code. A simulator has this Mac's keyboard layout, so it is
 * told which key was pressed, not what the key writes: it works that out, dead keys included.
 */
export const HID_CODES: Record<string, number> = {
  ...Object.fromEntries(Array.from({ length: 26 }, (_, i) => [`Key${String.fromCharCode(65 + i)}`, 0x04 + i])),
  ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Digit${(i + 1) % 10}`, 0x1e + i])),
  Enter: 0x28,
  Escape: 0x29,
  Backspace: 0x2a,
  Tab: 0x2b,
  Space: 0x2c,
  Minus: 0x2d,
  Equal: 0x2e,
  BracketLeft: 0x2f,
  BracketRight: 0x30,
  Backslash: 0x31,
  Semicolon: 0x33,
  Quote: 0x34,
  Backquote: 0x35,
  Comma: 0x36,
  Period: 0x37,
  Slash: 0x38,
  Home: 0x4a,
  PageUp: 0x4b,
  Delete: 0x4c,
  End: 0x4d,
  PageDown: 0x4e,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
  NumpadEnter: 0x58,
  IntlBackslash: 0x64,
};
export const HID_SHIFT = 0xe1;
export const HID_OPTION = 0xe2;
export const HID_COMMAND = 0xe3;

/** Whether Android can be sent this text as key presses; the rest is pasted. */
export const isTypeable = (text: string) => /^[\x20-\x7e\n\t]*$/.test(text);
