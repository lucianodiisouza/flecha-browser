/**
 * Phones in a tab: the list of Android and iOS devices this computer has, starting and stopping
 * the virtual ones, and the door through which the Phones page sees and drives one.
 *
 * The door is a WebSocket on 127.0.0.1, at a port of the system's choosing. It opens for Flecha's
 * own page only (checked by its Origin), with a ticket that is good once, for one phone, for a few
 * seconds, and that only the page was given. So no web page can get at a phone.
 *
 * A phone is left alone until it is opened. Those Flecha starts are stopped when it is asked to,
 * and when it quits; the others stay as they are.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  PHONE_PROTOCOL,
  freeEmulatorPort,
  insidePath,
  parseAdbDevices,
  parseAvdConfig,
  parseAvds,
  parseSimulators,
  type FromPhone,
  type MissingTool,
  type Phone,
  type PhoneApp,
  type PhoneFile,
  type PhoneInput,
  type PhoneNotice,
  type PhonesView,
  type Simulator,
  type ToPhone,
} from '../shared/phones';
import { AndroidPhone, avdOf, hasBooted, isZip } from './androidPhone';
import { SimulatorProcess } from './simulatorProcess';
import { fetchScrcpy, findAdb, findEmulator, findScrcpy, findSimctl, readAvd, run, tempFolder } from './phoneTools';

const TICKET_LIFE = 20_000;
const SIMCTL_WAIT = 5000;
/** What waits in the socket before the page counts as behind: about a second of picture. */
const BEHIND = 1024 * 1024;
const MAX_MESSAGE = 4 * 1024 * 1024;
const MAX_APP = 4 * 1024 * 1024 * 1024;

/** The page that is looking at a phone. */
export interface Viewer {
  /** A binary message, by its PACKET kind. */
  send(kind: number, data: Uint8Array): void;
  say(message: FromPhone): void;
  notice(notice: PhoneNotice): void;
  /** Whether it hasn't taken in yet what it was sent. */
  behind(): boolean;
  gone(error?: string): void;
}

/** A phone on screen, Android or iOS. */
export interface PhoneSession {
  readonly system?: string;
  input(input: PhoneInput): Promise<unknown>;
  apps(): Promise<PhoneApp[]>;
  launch(app: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  screenshot(): Promise<string>;
  install(folder: string, files: string[], kind: 'apk' | 'app' | 'zip'): Promise<string>;
  close(): Promise<void>;
}

/** Whether a request to the door comes from Flecha's page; what is left to check is its ticket. */
export function isOurPage(headers: http.IncomingHttpHeaders, port: number, origin: string): boolean {
  return headers.host === `127.0.0.1:${port}` && headers.origin === origin;
}

/** The ticket in a WebSocket's list of protocols. */
export function ticketIn(protocols: string | undefined): string | undefined {
  const [name, ticket] = (protocols ?? '').split(',').map((p) => p.trim());
  return name === PHONE_PROTOCOL && ticket ? ticket : undefined;
}

export class Phones {
  /** What Flecha started: a virtual device, by its id, and how to stop it. */
  private started = new Map<string, { serial?: string; booted: boolean; pid?: number; ended?: Promise<void> }>();
  private open = new Set<PhoneSession>();
  /** What phones closed a moment ago still have to put back. */
  private closing = new Set<Promise<void>>();
  private tickets = new Map<string, string>();
  private door?: Promise<{ server: http.Server; port: number }>;
  /** `emulator -list-avds` takes a while and seldom changes. */
  private avds?: { at: number; names: string[] };
  private simulators?: Simulator[];
  private reading?: Promise<void>;

  /** `changed` hears whether a phone is open or running because of Flecha: the host has to stay for it. */
  constructor(
    private origin: string,
    private changed: (busy: boolean) => void,
  ) {}

  private tell() {
    this.changed(this.open.size > 0 || this.started.size > 0);
  }

  // ---- the list ----

  async list(): Promise<PhonesView> {
    const missing: MissingTool[] = [];
    const [android, ios] = await Promise.all([this.android(missing), this.ios(missing)]);
    return { phones: [...android, ...ios.map(({ phone }) => phone)], missing, mac: process.platform === 'darwin' };
  }

  private async avdNames(emulator: string) {
    if (!this.avds || Date.now() - this.avds.at > 15_000) {
      this.avds = { at: Date.now(), names: parseAvds(await run(emulator, ['-list-avds']).catch(() => '')) };
    }
    return this.avds.names;
  }

  private async android(missing: MissingTool[]): Promise<Array<Phone & { serial?: string }>> {
    const adb = findAdb();
    const emulator = findEmulator();
    if (!adb) missing.push('adb');
    if (!emulator) missing.push('emulator');
    if (adb && !findScrcpy()) missing.push('scrcpy');
    const [names, devices] = await Promise.all([
      emulator ? this.avdNames(emulator) : ([] as string[]),
      adb ? run(adb, ['devices', '-l']).then(parseAdbDevices, () => []) : [],
    ]);
    if (emulator && !names.length) missing.push('avd');
    const running = new Map<string, { serial: string; on: boolean }>();
    const phones: Array<Phone & { serial?: string }> = [];
    await Promise.all(
      devices.map(async (device) => {
        let avd: string | undefined;
        if (/^emulator-\d+$/.test(device.serial)) {
          avd = [...this.started].find(([, s]) => s.serial === device.serial)?.[0].slice(4) ?? (await avdOf(adb!, device.serial));
          if (avd && names.includes(avd)) return void running.set(avd, { serial: device.serial, on: device.state === 'on' });
        }
        const [kind, name] = avd ? (['emulator', avd.replace(/_/g, ' ')] as const) : (['phone', device.model ?? device.serial] as const);
        phones.push({ id: `usb:${device.serial}`, kind, name, state: device.state, ours: false, serial: device.serial });
      }),
    );
    for (const name of names) {
      const id = `avd:${name}`;
      const config = parseAvdConfig(readAvd(name));
      const now = running.get(name);
      const ours = this.started.get(id);
      if (ours && now?.on && !ours.booted) ours.booted = await hasBooted(adb!, now.serial);
      const state = ours && !ours.booted ? 'starting' : !now ? 'off' : now.on ? 'on' : 'starting';
      phones.push({ id, kind: 'emulator', name: config.name ?? name.replace(/_/g, ' '), system: config.system, play: config.play, state, ours: !!ours, serial: now?.serial });
    }
    return phones;
  }

  private async ios(missing: MissingTool[]): Promise<Array<{ phone: Phone; simulator: Simulator }>> {
    if (process.platform !== 'darwin') return [];
    const simctl = await findSimctl();
    if (!simctl) {
      missing.push('xcode');
      return [];
    }
    await this.readSimulators(simctl);
    if (this.simulators?.length === 0) missing.push('simulators');
    return (this.simulators ?? []).map((simulator) => {
      const id = `sim:${simulator.udid}`;
      const state = simulator.on ? 'on' : simulator.state === 'Booting' ? 'starting' : 'off';
      return { simulator, phone: { id, kind: 'simulator', name: simulator.name, system: simulator.system, state, ours: this.started.has(id) } };
    });
  }

  /** Apple's simulator service sometimes hangs for minutes: the list then goes without it, or with what it last said. */
  private async readSimulators(simctl: string) {
    this.reading ??= run(simctl, ['list', '-j', 'devices'], { timeout: 120_000 })
      .then((json) => void (this.simulators = parseSimulators(json)))
      .catch((err) => console.error('[flecha-host] simctl', err))
      .finally(() => (this.reading = undefined));
    await Promise.race([this.reading, new Promise((r) => setTimeout(r, SIMCTL_WAIT))]);
  }

  // ---- starting and stopping ----

  async start(id: string) {
    if (this.started.has(id)) return;
    if (id.startsWith('sim:')) {
      const found = (await this.ios([])).find((p) => p.phone.id === id);
      if (!found) throw new Error('This simulator is gone');
      if (found.phone.state !== 'off') return;
      this.started.set(id, { booted: true });
      this.tell();
      await run((await findSimctl())!, ['boot', found.simulator.udid], { timeout: 180_000 }).catch((err) => {
        this.started.delete(id);
        this.tell();
        throw err;
      });
      return;
    }
    const adb = findAdb();
    const emulator = findEmulator();
    const phone = (await this.android([])).find((p) => p.id === id);
    if (!adb || !emulator || phone?.kind !== 'emulator') throw new Error('This virtual device is gone');
    if (phone.state !== 'off') return;
    const port = freeEmulatorPort(parseAdbDevices(await run(adb, ['devices'])).map((d) => d.serial));
    if (!port) throw new Error('Too many emulators are running');
    // Without a window of its own, since it is shown in a tab; apart from the host, so that it can
    // finish saving itself when Flecha quits. Without a window it would also draw without the
    // graphics card, unless told to use it, which every Mac has.
    const args = ['-avd', id.slice(4), '-port', String(port), '-no-window', '-no-boot-anim', ...(process.platform === 'darwin' ? ['-gpu', 'host'] : [])];
    const child = spawn(emulator, args, { detached: true, stdio: 'ignore' });
    const ended = new Promise<void>((resolve) => child.once('error', () => resolve()).once('exit', () => resolve()));
    this.started.set(id, { serial: `emulator-${port}`, booted: false, pid: child.pid, ended });
    this.tell();
    void ended.then(() => {
      if (this.started.get(id)?.pid !== child.pid) return;
      this.started.delete(id);
      this.tell();
    });
    child.unref();
  }

  /** Only what Flecha started. */
  async stop(id: string) {
    const ours = this.started.get(id);
    if (!ours) throw new Error('Flecha didn’t start this one, so it leaves it running');
    const [file, args] = await this.stopCommand(id, ours);
    await run(file, args, { timeout: 60_000 }).catch((err) => {
      // An emulator too young to have a console.
      if (!ours.pid) throw err;
      process.kill(ours.pid);
    });
    // An emulator saves itself first, and can't start again before it is done.
    if (ours.ended) await Promise.race([ours.ended, new Promise((r) => setTimeout(r, 45_000))]);
    this.started.delete(id);
    this.tell();
  }

  private async stopCommand(id: string, { serial }: { serial?: string }): Promise<[string, string[]]> {
    if (serial) return [findAdb()!, ['-s', serial, 'emu', 'kill']];
    return [(await findSimctl())!, ['shutdown', id.slice(4)]];
  }

  private close(session: PhoneSession) {
    const closing: Promise<void> = session.close().finally(() => this.closing.delete(closing));
    this.closing.add(closing);
  }

  /** Flecha quits: what it started stops, by commands that outlive the host, which has two seconds. */
  async quit() {
    for (const [id, ours] of this.started) {
      const [file, args] = await this.stopCommand(id, ours);
      spawn(file, args, { detached: true, stdio: 'ignore' }).unref();
    }
    this.started.clear();
    for (const session of this.open) this.close(session);
    await Promise.race([Promise.allSettled(this.closing), new Promise((r) => setTimeout(r, 1200))]);
  }

  /** Fetches scrcpy's server, which the page names with its size before asking. */
  fetchScrcpy = () => fetchScrcpy();

  // ---- the door ----

  /** Where the page connects to see a phone, and the ticket that lets it in once. */
  async ticket(id: string): Promise<{ port: number; ticket: string }> {
    this.door ??= this.openDoor();
    const { port } = await this.door;
    const ticket = randomBytes(32).toString('hex');
    this.tickets.set(ticket, id);
    setTimeout(() => this.tickets.delete(ticket), TICKET_LIFE).unref();
    return { port, ticket };
  }

  private openDoor(): Promise<{ server: http.Server; port: number }> {
    const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false, handleProtocols: () => PHONE_PROTOCOL });
    const server = http.createServer((_req, res) => res.writeHead(404).end());
    return new Promise((resolve, reject) => {
      server.once('error', (err) => {
        this.door = undefined;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        server.on('upgrade', (req, socket, head) => {
          const ticket = ticketIn(req.headers['sec-websocket-protocol']);
          const id = isOurPage(req.headers, port, this.origin) && ticket ? this.tickets.get(ticket) : undefined;
          if (!ticket || !id) return void socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          this.tickets.delete(ticket);
          sockets.handleUpgrade(req, socket, head, (ws) => void this.serve(ws, id));
        });
        // It doesn't keep the host running by itself.
        server.unref();
        resolve({ server, port });
      });
    });
  }

  private async serve(ws: WebSocket, id: string) {
    let session: PhoneSession | undefined;
    let closed = false;
    const notices: PhoneNotice[] = [];
    let phone: Phone | undefined;
    const viewer: Viewer = {
      send(kind, data) {
        if (closed) return;
        const message = Buffer.allocUnsafe(data.length + 1);
        message[0] = kind;
        message.set(data, 1);
        ws.send(message);
      },
      say: (message) => {
        if (!closed) ws.send(JSON.stringify(message));
      },
      notice: (notice) => {
        notices.push(notice);
        if (phone) viewer.say({ type: 'ready', phone, notices });
      },
      behind: () => ws.bufferedAmount > BEHIND,
      gone: (error) => {
        viewer.say({ type: 'gone', error });
        ws.close();
      },
    };
    // Touches and keys one after the other, in the order they came, once the phone is there.
    let opened = () => {};
    let last: Promise<unknown> = new Promise<void>((resolve) => (opened = resolve));
    const incoming = new Incoming();
    ws.on('error', () => undefined);
    ws.on('close', () => {
      closed = true;
      opened();
      incoming.drop();
      if (!session) return;
      this.open.delete(session);
      this.close(session);
      this.tell();
    });
    ws.on('message', (data: RawData, binary: boolean) => {
      if (binary) return incoming.take(data as Buffer);
      let message: ToPhone;
      try {
        message = JSON.parse(String(data)) as ToPhone;
      } catch {
        return ws.close();
      }
      if (message.type !== 'request') {
        last = last.then(() => session?.input(message)).catch((err) => console.error('[flecha-host] phone input failed', err));
        return;
      }
      const answer = async () => {
        await last;
        if (!session) throw new Error('The phone isn’t open');
        const [first] = message.args;
        switch (message.name) {
          case 'apps':
            return session.apps();
          case 'launch':
            return session.launch(String(first));
          case 'openUrl':
            return session.openUrl(String(first));
          case 'screenshot':
            return session.screenshot();
          case 'install':
            return this.install(session, incoming, phone!, String(first));
        }
      };
      // An install's files come right behind it, so it has to be expecting them already.
      if (message.name === 'install') incoming.expect(message.args[1]);
      answer().then(
        (value) => viewer.say({ type: 'answer', id: message.id, value }),
        (err) => viewer.say({ type: 'answer', id: message.id, error: err instanceof Error ? err.message : String(err) }),
      );
    });

    try {
      const opening = await this.session(id, viewer);
      session = opening.session;
      // The page went away while the phone was opening.
      if (closed) return this.close(session);
      this.open.add(session);
      this.tell();
      phone = { ...opening.phone, system: opening.phone.system ?? session.system };
      viewer.say({ type: 'ready', phone, notices });
      opened();
    } catch (err) {
      viewer.gone(err instanceof Error ? err.message : String(err));
    }
  }

  private async session(id: string, viewer: Viewer): Promise<{ session: PhoneSession; phone: Phone }> {
    if (id.startsWith('sim:')) {
      const found = (await this.ios([])).find((p) => p.phone.id === id);
      if (!found || found.phone.state !== 'on') throw new Error('This simulator isn’t running');
      return { phone: found.phone, session: await SimulatorProcess.open((await findSimctl())!, found.simulator, viewer) };
    }
    const found = (await this.android([])).find((p) => p.id === id);
    if (!found?.serial || found.state !== 'on') throw new Error('This phone isn’t connected');
    const { serial, ...phone } = found;
    return { phone, session: await AndroidPhone.open(findAdb()!, serial, viewer) };
  }

  private async install(session: PhoneSession, incoming: Incoming, phone: Phone, kind: string): Promise<string> {
    const ios = phone.kind === 'simulator';
    try {
      const { folder, paths } = await incoming.done();
      if (ios ? kind !== 'app' && kind !== 'zip' : kind !== 'apk') throw new Error('This file isn’t an app for this phone');
      if (kind !== 'app' && !isZip(path.join(folder, paths[0]))) throw new Error('This file is damaged');
      return await session.install(folder, paths, kind as 'apk' | 'app' | 'zip');
    } finally {
      incoming.drop();
    }
  }
}

/** The files of an app on its way, written to a folder of their own as they arrive. */
class Incoming {
  private folder?: string;
  private files: Array<{ path: string; size: number }> = [];
  private at = 0;
  private written = 0;
  private fd?: number;
  private error?: Error;
  private finish?: () => void;
  private whole = Promise.resolve();

  expect(files: unknown) {
    this.drop();
    this.whole = new Promise((resolve) => (this.finish = resolve));
    try {
      if (!Array.isArray(files) || !files.length || files.length > 50_000) throw new Error('There is no app in it');
      this.files = (files as PhoneFile[]).map((file) => {
        const inside = insidePath(String(file?.path));
        if (!inside || !Number.isSafeInteger(file.size) || file.size < 0) throw new Error('This app has a file that can’t be copied');
        return { path: inside, size: file.size };
      });
      if (this.files.reduce((sum, f) => sum + f.size, 0) > MAX_APP) throw new Error('This app is too large');
      this.folder = tempFolder();
      this.next();
    } catch (err) {
      this.fail(err);
    }
  }

  /** Opens the file whose content comes next; empty ones have none. */
  private next() {
    for (;;) {
      if (this.fd !== undefined) fs.closeSync(this.fd);
      this.fd = undefined;
      const file = this.files[this.at];
      if (!file) return this.finish?.();
      const to = path.join(this.folder!, ...file.path.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      this.fd = fs.openSync(to, 'wx');
      this.written = 0;
      if (file.size) return;
      this.at++;
    }
  }

  take(data: Buffer) {
    try {
      let rest = data;
      while (rest.length && this.fd !== undefined) {
        const part = rest.subarray(0, this.files[this.at].size - this.written);
        fs.writeSync(this.fd, part);
        this.written += part.length;
        rest = rest.subarray(part.length);
        if (this.written < this.files[this.at].size) return;
        this.at++;
        this.next();
      }
    } catch (err) {
      this.fail(err);
    }
  }

  private fail(err: unknown) {
    this.error = err instanceof Error ? err : new Error(String(err));
    this.finish?.();
  }

  async done(): Promise<{ folder: string; paths: string[] }> {
    await this.whole;
    if (this.error || !this.folder) throw this.error ?? new Error('The app didn’t arrive');
    return { folder: this.folder, paths: this.files.map((f) => f.path) };
  }

  /** Forgets it all, files included. */
  drop() {
    if (this.fd !== undefined) fs.closeSync(this.fd);
    if (this.folder) fs.rmSync(this.folder, { recursive: true, force: true });
    this.fd = this.folder = this.error = undefined;
    this.files = [];
    this.at = this.written = 0;
    this.finish?.();
    this.finish = undefined;
  }
}
