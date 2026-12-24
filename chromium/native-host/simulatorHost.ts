/** The process that shows one iOS simulator (simulatorPhone.ts), for the native host (simulatorProcess.ts), which starts and ends it. */
import type { FromSimulator, ToSimulator } from './simulatorProcess';
import { SimulatorPhone } from './simulatorPhone';

const send = (message: FromSimulator) => {
  if (process.connected) process.send!(message);
};

let session: SimulatorPhone | undefined;
let behind = false;
/** One after the other, in the order they came. */
let last: Promise<unknown> = Promise.resolve();

process.on('message', (message: ToSimulator) => {
  if (message.type === 'behind') behind = message.on;
  else if (message.type === 'input') last = last.then(() => session?.input(message.input)).catch((err) => console.error('[flecha-simulator] input failed', err));
  else if (message.type === 'call') {
    const { id, name, args } = message;
    last
      .then(() => (session![name] as (...args: unknown[]) => Promise<unknown>)(...args))
      .then(
        (value) => send({ type: 'answer', id, value }),
        (err) => send({ type: 'answer', id, error: err instanceof Error ? err.message : String(err) }),
      );
  } else {
    SimulatorPhone.open(message.simctl, message.phone, {
      send: (kind, data) => send({ type: 'packet', kind, data }),
      say: (said) => send({ type: 'say', message: said }),
      notice: (notice) => send({ type: 'notice', notice }),
      behind: () => behind,
      gone: (error) => send({ type: 'gone', error }),
    }).then(
      (opened) => {
        session = opened;
        send({ type: 'opened' });
      },
      (err) => send({ type: 'gone', error: err instanceof Error ? err.message : String(err) }),
    );
  }
});

process.on('disconnect', () => {
  setTimeout(() => process.exit(), 2000);
  void session?.close().finally(() => process.exit());
});
