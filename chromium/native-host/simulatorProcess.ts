/**
 * An iOS simulator, shown by a process of its own (simulatorHost.ts). serve-sim's native part
 * prints to stdout, which is how the host talks to Chromium; and should it crash, the agent
 * bridge and the other phones stay.
 */
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FromPhone, PhoneApp, PhoneInput, PhoneNotice, Simulator } from '../shared/phones';
import type { PhoneSession, Viewer } from './phones';

export type SimulatorCalls = Omit<PhoneSession, 'system' | 'input' | 'close'>;

export type ToSimulator =
  | { type: 'open'; simctl: string; phone: Simulator }
  | { type: 'input'; input: PhoneInput }
  | { type: 'call'; id: number; name: keyof SimulatorCalls; args: unknown[] }
  /** The page hasn't taken in yet what it was sent, or has again. */
  | { type: 'behind'; on: boolean };

export type FromSimulator =
  | { type: 'opened' }
  | { type: 'packet'; kind: number; data: Uint8Array }
  | { type: 'say'; message: FromPhone }
  | { type: 'notice'; notice: PhoneNotice }
  | { type: 'gone'; error?: string }
  | { type: 'answer'; id: number; value?: unknown; error?: string };

export class SimulatorProcess implements PhoneSession {
  private nextId = 1;
  private asked = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();
  private ended: Promise<void>;
  private behind?: ReturnType<typeof setInterval>;
  private opened!: () => void;

  private constructor(
    private child: ChildProcess,
    private viewer: Viewer,
    readonly system: string,
  ) {
    this.ended = new Promise((resolve) => child.once('exit', () => resolve()).once('error', () => resolve()));
    child.on('message', (message) => this.receive(message as FromSimulator));
  }

  static async open(simctl: string, phone: Simulator, viewer: Viewer): Promise<SimulatorProcess> {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'simulator/flecha-simulator.cjs');
    const child = fork(file, { execArgv: [], serialization: 'advanced', stdio: ['ignore', 2, 2, 'ipc'] });
    const session = new SimulatorProcess(child, viewer, phone.system);
    const opened = new Promise<void>((resolve) => (session.opened = resolve));
    const error = new Promise<string>((resolve) => child.on('message', (m) => (m as FromSimulator).type === 'gone' && resolve((m as { error?: string }).error ?? 'The simulator went away')));
    session.post({ type: 'open', simctl, phone });
    const failed = await Promise.race([opened.then(() => undefined), error, session.ended.then(() => 'The simulator’s picture stopped')]);
    if (failed) {
      child.kill();
      throw new Error(failed);
    }
    void session.ended.then(() => {
      clearInterval(session.behind);
      for (const { reject } of session.asked.values()) reject(new Error('The phone isn’t open'));
      viewer.gone();
    });
    return session;
  }

  private post(message: ToSimulator) {
    if (this.child.connected) this.child.send(message);
  }

  private receive(message: FromSimulator) {
    if (message.type === 'opened') this.opened();
    else if (message.type === 'packet') {
      this.viewer.send(message.kind, message.data);
      if (this.viewer.behind() && !this.behind) this.wait();
    } else if (message.type === 'say') this.viewer.say(message.message);
    else if (message.type === 'notice') this.viewer.notice(message.notice);
    else if (message.type === 'answer') {
      const asked = this.asked.get(message.id);
      this.asked.delete(message.id);
      if (message.error !== undefined) asked?.reject(new Error(message.error));
      else asked?.resolve(message.value);
    }
  }

  /** Nothing comes while the page is behind, so it is looked at until it has caught up. */
  private wait() {
    this.post({ type: 'behind', on: true });
    this.behind = setInterval(() => {
      if (this.viewer.behind()) return;
      clearInterval(this.behind);
      this.behind = undefined;
      this.post({ type: 'behind', on: false });
    }, 50);
  }

  private call<K extends keyof SimulatorCalls>(name: K, ...args: Parameters<SimulatorCalls[K]>): ReturnType<SimulatorCalls[K]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.asked.set(id, { resolve, reject });
      this.post({ type: 'call', id, name, args });
    }) as ReturnType<SimulatorCalls[K]>;
  }

  async input(input: PhoneInput) {
    this.post({ type: 'input', input });
  }

  apps = (): Promise<PhoneApp[]> => this.call('apps');
  launch = (app: string) => this.call('launch', app);
  openUrl = (url: string) => this.call('openUrl', url);
  screenshot = () => this.call('screenshot');
  install = (folder: string, files: string[], kind: 'apk' | 'app' | 'zip') => this.call('install', folder, files, kind);

  /** It lets go of the simulator and ends by itself once the line is cut. */
  async close() {
    if (this.child.connected) this.child.disconnect();
    await Promise.race([this.ended, new Promise((r) => setTimeout(r, 3000))]);
    this.child.kill();
  }
}
