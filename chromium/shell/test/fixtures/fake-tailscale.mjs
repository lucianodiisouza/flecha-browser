#!/usr/bin/env node
// Stands in for the `tailscale` command: with --socket it speaks to fake-tailscaled.mjs; without,
// it is the computer's own Tailscale, whose answer is in the file FAKE_TAILSCALE_STATUS names.
import fs from 'node:fs';
import net from 'node:net';

const args = process.argv.slice(2);
const socket = args.find((arg) => arg.startsWith('--socket='))?.slice(9);
const command = args.find((arg) => !arg.startsWith('-'));
const fail = (why) => {
  console.error(why);
  process.exit(1);
};
const ask = () =>
  new Promise((resolve) => {
    let said = '';
    const client = net.connect(socket, () => client.write(command));
    client.on('data', (data) => (said += data)).on('end', () => resolve(said));
    client.on('error', () => fail('failed to connect to local Tailscale service; is Tailscale running?'));
  });

if (!socket) {
  // The Mac app's program opens its window unless it is told that it is a command.
  if (process.env.TAILSCALE_BE_CLI !== '1' || command !== 'status' || !args.includes('--json')) fail('not a question');
  const file = process.env.FAKE_TAILSCALE_STATUS;
  if (!file || !fs.existsSync(file)) fail('failed to connect to local Tailscale service; is Tailscale running?');
  process.stdout.write(fs.readFileSync(file));
} else if (command === 'up') {
  if (!args.includes('--accept-dns=false')) fail('it would change the DNS');
  if (!args.includes('--shields-up=true')) fail('it would let the network in');
  while ((await ask()).startsWith('https:')) await new Promise((resolve) => setTimeout(resolve, 100));
} else if (command === 'set') {
  if (!args.includes('--shields-up=true') || process.env.FAKE_TAILSCALE_NO_SET) fail('it can’t be set');
  await ask();
} else process.stdout.write(await ask());
