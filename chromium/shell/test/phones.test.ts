/** Phones: what adb, the emulator, simctl and scrcpy say, and where a pointer is on a phone. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { annexbCodec, appKind, avccCodec, join, onPhone, screenshotName, scrollOnPhone } from '../lib/phoneScreen.ts';
import {
  ANDROID_KEYS,
  HID_CODES,
  ScrcpyReader,
  androidLetter,
  androidName,
  freeEmulatorPort,
  insidePath,
  installedApp,
  isAppId,
  isTypeable,
  isUdid,
  localPort,
  parseAdbDevices,
  parseAvdConfig,
  parseAvds,
  parseScrcpyApps,
  parseSimulatorApps,
  parseSimulators,
  pasteMessage,
  webPage,
} from '../../shared/phones.ts';

test('adb devices -l: phones, emulators, and those that wait or are gone', () => {
  const text = `* daemon not running; starting now at tcp:5037
* daemon started successfully
List of devices attached
emulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1
39181FDJH00ABC         unauthorized usb:1-1 transport_id:2
192.168.1.20:5555      offline transport_id:3
R58M123ABC             device usb:2-1 product:beyond1 model:SM_G973F device:beyond1 transport_id:4
0123456789             no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-4
adb-39181FDJH00ABC-x (2)._adb-tls-connect._tcp device product:tegu model:Pixel_9a device:tegu transport_id:5

`;
  assert.deepEqual(parseAdbDevices(text), [
    { serial: 'emulator-5554', state: 'on', model: 'sdk gphone64 arm64' },
    { serial: '39181FDJH00ABC', state: 'unauthorized', model: undefined },
    { serial: '192.168.1.20:5555', state: 'offline', model: undefined },
    { serial: 'R58M123ABC', state: 'on', model: 'SM G973F' },
    { serial: '0123456789', state: 'offline', model: undefined },
    { serial: 'adb-39181FDJH00ABC-x (2)._adb-tls-connect._tcp', state: 'on', model: 'Pixel 9a' },
  ]);
  assert.deepEqual(parseAdbDevices('List of devices attached\n\n'), []);
});

test('emulator -list-avds: only the names', () => {
  assert.deepEqual(parseAvds('INFO    | Storing crashdata in: /tmp/android/emu-crash.db\nMedium_Phone_API_36.1\r\nPixel_9a\n'), ['Medium_Phone_API_36.1', 'Pixel_9a']);
});

test('a virtual device’s settings give its name, its Android and whether it has Google Play', () => {
  const text = 'AvdId=Pixel_9a\nPlayStore.enabled=true\navd.ini.displayname=Pixel 9a\nimage.sysdir.1=system-images/android-36/google_apis_playstore/arm64-v8a/\ntarget=android-36\n';
  assert.deepEqual(parseAvdConfig(text), { name: 'Pixel 9a', system: 'Android 16', play: true });
  assert.deepEqual(parseAvdConfig('image.sysdir.1 = system-images/android-36.1/google_apis/arm64-v8a/\nPlayStore.enabled = false'), { name: undefined, system: 'Android 16', play: false });
  assert.deepEqual(parseAvdConfig(''), { name: undefined, system: undefined, play: false });
  assert.equal(androidName('99'), 'Android, API 99');
  assert.equal(androidName('Baklava'), undefined);
});

test('the next emulator gets a port nobody has', () => {
  assert.equal(freeEmulatorPort([]), 5554);
  assert.equal(freeEmulatorPort(['emulator-5554', 'R58M123ABC', 'emulator-5558']), 5556);
});

test('simctl list -j devices: iPhones and iPads that can run, the latest iOS first', () => {
  const json = JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
        { udid: '433E5A5C-BF97-49FC-AA0F-F85D92811013', name: 'iPhone 16', state: 'Shutdown', isAvailable: true, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16' },
        { udid: '533E5A5C-BF97-49FC-AA0F-F85D92811013', name: 'Gone', state: 'Shutdown', isAvailable: false },
      ],
      'com.apple.CoreSimulator.SimRuntime.watchOS-26-0': [{ udid: '633E5A5C-BF97-49FC-AA0F-F85D92811013', name: 'Watch', state: 'Booted', isAvailable: true }],
      'com.apple.CoreSimulator.SimRuntime.iOS-26-4': [{ udid: '733E5A5C-BF97-49FC-AA0F-F85D92811013', name: 'iPhone 17', state: 'Booted', isAvailable: true, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17' }],
    },
  });
  assert.deepEqual(
    parseSimulators(json).map(({ name, system, on, model }) => [name, system, on, model]),
    [
      ['iPhone 17', 'iOS 26.4', true, 'iPhone-17'],
      ['iPhone 16', 'iOS 18.2', false, 'iPhone-16'],
    ],
  );
  assert.deepEqual(parseSimulators('{}'), []);
});

test('scrcpy’s list of apps, with a long name on a line of its own', () => {
  const text = `[server] INFO: Device: [Google] google sdk_gphone64_arm64 (Android 16)
[server] INFO: List of apps:
 * Camera                         com.android.camera2
 - Flecha Hello                   dev.oprimo.flecha.hello
 - An application whose name is far longer than the column
                                  com.example.long
 * Settings                       com.android.settings
`;
  assert.deepEqual(parseScrcpyApps(text), [
    { id: 'com.example.long', name: 'An application whose name is far longer than the column', system: false },
    { id: 'dev.oprimo.flecha.hello', name: 'Flecha Hello', system: false },
    { id: 'com.android.camera2', name: 'Camera', system: true },
    { id: 'com.android.settings', name: 'Settings', system: true },
  ]);
});

test('simctl’s list of apps, without the hidden ones', () => {
  const json = JSON.stringify({
    'com.apple.mobilesafari': { CFBundleDisplayName: 'Safari', ApplicationType: 'System' },
    'com.apple.hidden': { CFBundleDisplayName: 'Hidden', ApplicationType: 'System', SBAppTags: ['hidden'] },
    'dev.oprimo.hello': { CFBundleName: 'Hello', ApplicationType: 'User' },
  });
  assert.deepEqual(parseSimulatorApps(json), [
    { id: 'dev.oprimo.hello', name: 'Hello', system: false },
    { id: 'com.apple.mobilesafari', name: 'Safari', system: true },
  ]);
});

test('the app an install added or updated', () => {
  const before = 'package:/data/app/~~a==/com.example.one-x==/base.apk=com.example.one\n';
  assert.equal(installedApp(before, `${before}package:/data/app/~~b==/com.example.two-y==/base.apk=com.example.two\n`), 'com.example.two');
  assert.equal(installedApp(before, 'package:/data/app/~~c==/com.example.one-z==/base.apk=com.example.one\n'), 'com.example.one');
  assert.equal(installedApp(before, before), undefined);
});

test('names and addresses that reach a command are checked first', () => {
  for (const id of ['com.android.chrome', 'dev.oprimo.flecha-hello', 'Calculator']) assert.ok(isAppId(id), id);
  for (const id of ['', '-p', '+com.a', 'com.a;reboot', 'com.a b', '../a', 'com..a']) assert.ok(!isAppId(id), id);
  assert.ok(isUdid('433E5A5C-BF97-49FC-AA0F-F85D92811013'));
  assert.ok(!isUdid('booted'));
  assert.equal(webPage('https://flecha.dev/a b')?.href, 'https://flecha.dev/a%20b');
  for (const address of ['javascript:alert(1)', 'intent://x', 'file:///etc/passwd', 'flecha.dev', '']) assert.equal(webPage(address), undefined, address);
  assert.equal(insidePath('My.app/Info.plist'), 'My.app/Info.plist');
  for (const path of ['../a', 'a/../../b', '/etc/passwd', '', 'a\\b', './a', 'a\0']) assert.equal(insidePath(path), undefined, JSON.stringify(path));
});

test('a page of this computer is known by its host, and its port', () => {
  const port = (address: string) => localPort(new URL(address));
  assert.equal(port('http://localhost:5173/a'), 5173);
  assert.equal(port('http://127.0.0.1'), 80);
  assert.equal(port('https://app.localhost'), 443);
  assert.equal(port('http://[::1]:3000'), 3000);
  assert.equal(port('https://localhost.example.com:3000'), undefined);
});

const packet = (flags: number, ...rest: number[]) => {
  const header = new Uint8Array(12);
  header[0] = flags;
  const view = new DataView(header.buffer);
  if (flags & 0x80) {
    view.setUint32(4, rest[0]);
    view.setUint32(8, rest[1]);
    return [...header];
  }
  view.setUint32(8, rest.length);
  return [...header, ...rest];
};

test('scrcpy’s stream is cut into packets, however it arrives', () => {
  const stream = Uint8Array.from([...packet(0x80, 720, 1600), ...packet(0x40, 1, 2, 3), ...packet(0x20, 4, 5), ...packet(0, 6), ...packet(0x80, 1600, 720)]);
  const expected = [
    { type: 'size', width: 720, height: 1600 },
    { type: 'header', data: Uint8Array.of(1, 2, 3) },
    { type: 'frame', key: true, data: Uint8Array.of(4, 5) },
    { type: 'frame', key: false, data: Uint8Array.of(6) },
    { type: 'size', width: 1600, height: 720 },
  ];
  assert.deepEqual(new ScrcpyReader().push(stream), expected);
  for (const size of [1, 5, 13]) {
    const reader = new ScrcpyReader();
    const packets = [];
    for (let at = 0; at < stream.length; at += size) packets.push(...reader.push(stream.slice(at, at + size)));
    assert.deepEqual(packets, expected, `${size} bytes at a time`);
  }
});

test('pasted text goes to scrcpy in one message', () => {
  const message = pasteMessage('é!');
  assert.deepEqual([...message], [9, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 3, 0xc3, 0xa9, 0x21]);
});

test('keys', () => {
  // The keys that write nothing work on both.
  for (const key of Object.keys(ANDROID_KEYS)) assert.ok(HID_CODES[key], key);
  assert.equal(androidLetter('a'), 29);
  assert.equal(androidLetter('Z'), 54);
  assert.equal(androidLetter('1'), undefined);
  assert.equal(HID_CODES.KeyA, 0x04);
  assert.equal(HID_CODES.KeyZ, 0x1d);
  assert.equal(HID_CODES.Digit1, 0x1e);
  assert.equal(HID_CODES.Digit0, 0x27);
  assert.equal(new Set(Object.values(HID_CODES)).size, Object.keys(HID_CODES).length);
  assert.ok(isTypeable('Hello, 1 + 1?\n'));
  assert.ok(!isTypeable('déjà'));
});

test('a point of the page is found on the phone, turned or not', () => {
  const box = { left: 100, top: 50, width: 200, height: 400 };
  assert.deepEqual(onPhone(150, 150, box, 0), { x: 0.25, y: 0.25 });
  assert.deepEqual(onPhone(0, 900, box, 0), { x: 0, y: 1 });
  // Shown a quarter turn clockwise, the phone's top left is at the top right.
  assert.deepEqual(onPhone(300, 50, box, 1), { x: 0, y: 0 });
  assert.deepEqual(onPhone(300, 450, box, 2), { x: 0, y: 0 });
  assert.deepEqual(onPhone(100, 450, box, 3), { x: 0, y: 0 });
  assert.deepEqual(onPhone(150, 150, box, 3), { x: 0.75, y: 0.25 });
  assert.deepEqual(onPhone(1, 1, { left: 0, top: 0, width: 0, height: 0 }, 0), { x: 0, y: 0 });
});

test('a scroll follows the picture’s turn', () => {
  const box = { left: 0, top: 0, width: 200, height: 400 };
  assert.deepEqual(scrollOnPhone(20, 40, box, 0), { dx: 0.1, dy: 0.1 });
  assert.deepEqual(scrollOnPhone(0, 40, box, 3), { dx: -0.1, dy: 0 });
  assert.deepEqual(scrollOnPhone(0, 40, box, 1), { dx: 0.1, dy: -0 });
});

test('the video’s codec is read from its parameters', () => {
  assert.equal(annexbCodec(Uint8Array.of(0, 0, 0, 1, 0x67, 0x42, 0x80, 0x29, 0xda)), 'avc1.428029');
  assert.equal(annexbCodec(Uint8Array.of(0, 0, 0, 1, 0x68, 0x42, 0x80, 0x29)), undefined);
  assert.equal(avccCodec(Uint8Array.of(1, 0x64, 0, 0x33, 0xff)), 'avc1.640033');
  assert.deepEqual(join(Uint8Array.of(1), Uint8Array.of(2, 3)), Uint8Array.of(1, 2, 3));
});

test('dropped files are an app, or not', () => {
  assert.equal(appKind('Hello.apk'), 'apk');
  assert.equal(appKind('Hello.app', true), 'app');
  assert.equal(appKind('Hello.app.zip'), 'zip');
  assert.equal(appKind('Hello.ipa'), undefined);
  assert.equal(appKind('Photos', true), undefined);
});

test('a screenshot is named after the phone and the time', () => {
  const at = new Date(2026, 11, 24, 7, 5, 9);
  assert.equal(screenshotName('Pixel 9a', at), 'Pixel 9a 2026-12-24 at 07.05.09.png');
  assert.equal(screenshotName('../a:b', at), 'a b 2026-12-24 at 07.05.09.png');
  assert.equal(screenshotName('/', at), 'Phone 2026-12-24 at 07.05.09.png');
});
