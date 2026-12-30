/**
 * The Phones page's line to one phone: a WebSocket to the native host (native-host/phones.ts),
 * let in by a ticket the background gets for it. The picture and the sound come as binary
 * messages, the rest as JSON; the files of an app to install go back as binary ones.
 */
import { PHONE_PROTOCOL, type FromPhone, type PhoneInput, type PhoneRequests, type ToPhone } from '../shared/phones';
import { invoke } from './client';

const PART = 1024 * 1024;

export interface PhoneEvents {
  message(message: Extract<FromPhone, { type: 'ready' | 'size' }>): void;
  /** A binary message: its PACKET kind, and what comes with it. */
  packet(kind: number, data: Uint8Array): void;
  /** The phone or the host went away, once; not when the page closed the line itself. */
  gone(error?: string): void;
}

export class PhoneLink {
  private nextId = 1;
  private asked = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();
  private closed = false;

  private constructor(
    private socket: WebSocket,
    private events: PhoneEvents,
  ) {
    socket.binaryType = 'arraybuffer';
    socket.onmessage = ({ data }) => (typeof data === 'string' ? this.receive(JSON.parse(data) as FromPhone) : events.packet(new Uint8Array(data, 0, 1)[0], new Uint8Array(data, 1)));
    socket.onclose = () => this.end();
  }

  static async open(id: string, events: PhoneEvents): Promise<PhoneLink> {
    const { port, ticket } = await invoke<{ port: number; ticket: string }>('phones:ticket', id);
    return new PhoneLink(new WebSocket(`ws://127.0.0.1:${port}/`, [PHONE_PROTOCOL, ticket]), events);
  }

  private receive(message: FromPhone) {
    if (this.closed) return;
    if (message.type === 'answer') {
      const asked = this.asked.get(message.id);
      this.asked.delete(message.id);
      if (message.error !== undefined) asked?.reject(new Error(message.error));
      else asked?.resolve(message.value);
    } else if (message.type === 'gone') this.end(message.error);
    else this.events.message(message);
  }

  private end(error?: string) {
    if (this.closed) return;
    this.close();
    this.events.gone(error);
  }

  private post(message: ToPhone) {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  send(input: PhoneInput) {
    this.post(input);
  }

  ask<K extends keyof PhoneRequests>(name: K, ...args: Parameters<PhoneRequests[K]>): Promise<ReturnType<PhoneRequests[K]>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (this.socket.readyState !== WebSocket.OPEN) return reject(new Error('The phone isn’t connected'));
      this.asked.set(id, { resolve, reject });
      this.post({ type: 'request', id, name, args });
    });
  }

  /** Installs an app from its files, which follow the request one after the other. */
  async install(kind: 'apk' | 'app' | 'zip', files: Array<{ path: string; file: File }>): Promise<string> {
    let failed = false;
    const done = this.ask('install', kind, files.map(({ path, file }) => ({ path, size: file.size })));
    done.catch(() => (failed = true));
    for (const { file } of files) {
      for (let at = 0; at < file.size && !failed; at += PART) {
        // Read as it leaves, so a large app isn't held in memory whole.
        while (this.socket.bufferedAmount > 8 * PART) await new Promise((r) => setTimeout(r, 20));
        this.socket.send(await file.slice(at, at + PART).arrayBuffer());
      }
    }
    return done;
  }

  close() {
    this.closed = true;
    this.socket.close();
    for (const { reject } of this.asked.values()) reject(new Error('The phone isn’t connected'));
    this.asked.clear();
  }
}
