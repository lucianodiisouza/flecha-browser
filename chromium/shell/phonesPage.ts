/**
 * The Phones page (phones.html): the Android and iOS devices of this computer, and, when the
 * address names one (`#avd:Pixel_9a`), that phone on screen: its picture and sound
 * (phonePlayer.ts), the mouse as a finger, the keyboard, its buttons and its apps.
 */
import './noPageMenu';
import { ANDROID_KEYS, HID_CODES, SCRCPY, type MissingTool, type Phone, type PhoneApp, type PhoneButton, type PhoneInput, type PhoneNotice, type PhonesView } from '../shared/phones';
import { invoke, on } from './client';
import { appKind, onPhone, screenshotName, scrollOnPhone, type Turn } from './lib/phoneScreen';
import { PhoneLink } from './phoneLink';
import { PhonePlayer } from './phonePlayer';
import { ICONS, type IconName } from './ui/icons';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Array<Node | string>) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Resolves once the page can be seen; at once when it can. */
const visible = () => new Promise<void>((resolve) => (document.hidden ? document.addEventListener('visibilitychange', () => resolve(), { once: true }) : resolve()));
const said = (err: unknown) => (err instanceof Error ? err.message : String(err));

function icon(name: IconName) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.innerHTML = `<path d="${ICONS[name]}"/>`;
  return svg;
}
for (const mark of document.querySelectorAll<HTMLElement>('i[data-icon]')) mark.replaceWith(icon(mark.dataset.icon as IconName));

const LIST_EVERY = 4000;
const WAIT_EVERY = 2000;

/** The phone the address names. */
const selected = () => decodeURIComponent(location.hash.slice(1));
const go = (id: string) => (location.hash = encodeURIComponent(id));

/** Grows each time the page shows something else, so what was under way for the last one stops. */
let showing = 0;
/** A phone to start as soon as it is shown: its Start was pressed. */
let starting: string | undefined;
/** A page to open on the next phone that is ready. */
let waiting: string | undefined;

// ---- the list ----------------------------------------------------------------------

const HOW: Record<MissingTool, { text: string; command?: string; link?: [label: string, url: string]; fetch?: string }> = {
  adb: {
    text: 'Android’s adb is missing. It is what talks to a phone, and comes with Android Studio or by itself:',
    command: 'brew install --cask android-platform-tools',
    link: ['Android’s page', 'https://developer.android.com/tools/releases/platform-tools'],
  },
  emulator: { text: 'Android’s emulator is missing. It comes with Android Studio, and runs virtual devices.', link: ['Get Android Studio', 'https://developer.android.com/studio'] },
  avd: { text: 'There is no virtual device yet. Make one in Android Studio, under More Actions › Virtual Device Manager.' },
  scrcpy: { text: `scrcpy’s server is missing. It is the small free program that sends an Android phone’s screen here.`, fetch: `Download from GitHub (${Math.round(SCRCPY.size / 1000)} KB)` },
  xcode: { text: 'Xcode is missing. It brings the iOS simulators, and is free.', link: ['See it on the App Store', 'https://apps.apple.com/app/xcode/id497799835'] },
  simulators: { text: 'Xcode has no iOS simulator yet. This downloads one, which takes several GB:', command: 'xcodebuild -downloadPlatform iOS' },
};
const ANDROID_TOOLS: MissingTool[] = ['adb', 'emulator', 'avd', 'scrcpy'];

const STATE: Record<Phone['state'], string> = {
  off: '',
  starting: 'Starting…',
  on: 'Running',
  unauthorized: 'Unlock it and allow this computer on its screen',
  offline: 'It isn’t answering. Unplug it, then plug it in again',
};

let drawn = '';
let list: PhonesView | undefined;
const readList = async () => (list = await invoke<PhonesView>('phones:list'));

/** Draws the list again and again while it is on screen: phones get plugged in, simulators start. */
async function showList() {
  const turn = ++showing;
  document.body.dataset.view = 'list';
  document.title = 'Phones';
  waiting ??= await invoke<string | undefined>('phones:waiting').catch(() => undefined);
  while (turn === showing) {
    try {
      const view = await readList();
      if (turn !== showing) return;
      drawList(view);
      $('list-error').hidden = true;
    } catch (err) {
      $('list-error').textContent = `Flecha’s helper doesn’t answer: ${said(err)}`;
      $('list-error').hidden = false;
    }
    await sleep(LIST_EVERY);
    await visible();
  }
}

function drawList(view: PhonesView) {
  $('waiting').hidden = !waiting;
  if (waiting) $('waiting').textContent = `Pick the phone to open ${new URL(waiting).host} on.`;
  $('ios').hidden = !view.mac;
  // Only what changed, or a button would go from under the pointer.
  const now = JSON.stringify(view);
  if (now === drawn) return;
  drawn = now;
  const running = (phone: Phone) => Number(phone.state === 'off');
  const phones = [...view.phones].sort((a, b) => running(a) - running(b));
  for (const [section, mine, tools] of [
    ['android', phones.filter((p) => p.kind !== 'simulator'), view.missing.filter((m) => ANDROID_TOOLS.includes(m))],
    ['ios', phones.filter((p) => p.kind === 'simulator'), view.missing.filter((m) => !ANDROID_TOOLS.includes(m))],
  ] as const) {
    $(section).querySelector('.phones')!.replaceChildren(...mine.map(row));
    $(section).querySelector('.missing')!.replaceChildren(...tools.map(how));
  }
}

function row(phone: Phone) {
  const { id, name, state, ours } = phone;
  const detail = [phone.system, phone.play && 'Google Play', state === 'on' && phone.kind === 'phone' ? 'Connected' : STATE[state]].filter(Boolean).join(' · ');
  const li = el('li', {}, el('div', { className: 'about' }, el('div', { className: `name ${state === 'on' ? 'on' : ''}`, textContent: name }), el('div', { className: 'detail', textContent: detail })));
  const button = (label: string, className: string, onclick: () => void) => el('button', { className: `button ${className}`, textContent: label, ariaLabel: `${label} ${name}`, onclick });
  if (ours && state !== 'off') {
    const stop = button('Stop', '', () => {
      stop.disabled = true;
      invoke('phones:stop', id).then(() => (drawn = ''), listError);
    });
    li.append(stop);
  }
  if (state === 'off') {
    li.append(
      button('Start', '', () => {
        starting = id;
        go(id);
      }),
    );
  } else li.append(button('Open', 'primary', () => go(id)));
  return li;
}

function how(tool: MissingTool) {
  const { text, command, link, fetch } = HOW[tool];
  const ways = el('div', { className: 'how' });
  if (command) {
    const copy = el('button', { className: 'button', textContent: 'Copy' });
    copy.onclick = () => void navigator.clipboard.writeText(command).then(() => (copy.textContent = 'Copied'));
    ways.append(el('code', { textContent: command }), copy);
  }
  if (link) ways.append(el('a', { textContent: link[0], href: link[1], target: '_blank', rel: 'noreferrer' }));
  if (fetch) {
    const get = el('button', { className: 'button', textContent: fetch });
    get.onclick = () => {
      get.disabled = true;
      invoke('phones:fetch-scrcpy').then(
        () => (drawn = ''),
        (err) => {
          get.disabled = false;
          listError(err);
        },
      );
    };
    ways.append(get);
  }
  return el('div', {}, el('p', { textContent: text }), ...(ways.childElementCount ? [ways] : []));
}

function listError(err: unknown) {
  drawn = '';
  $('list-error').textContent = said(err);
  $('list-error').hidden = false;
}

// ---- one phone ---------------------------------------------------------------------

const canvas = $<HTMLCanvasElement>('screen');
const keys = $<HTMLTextAreaElement>('keys');
let phone: Phone | undefined;
let link: PhoneLink | undefined;
let player: PhonePlayer | undefined;
/** The picture's quarter turns, which touches follow. */
let turn: Turn = 0;
let muted = localStorage.getItem('phones-muted') === '1';

const send = (input: PhoneInput) => link?.send(input);

/** What the stage says in place of the picture, with what to do about it. */
function tell(text: string, label?: string, act?: () => void) {
  canvas.hidden = true;
  $('state').hidden = false;
  $('state-text').textContent = text;
  const button = $<HTMLButtonElement>('state-button');
  button.hidden = !label;
  button.textContent = label ?? '';
  button.onclick = act ?? null;
  for (const tool of document.querySelectorAll<HTMLButtonElement>('#tools .tool')) if (tool.id !== 'stop' && tool.id !== 'sound') tool.disabled = true;
}

let noteTimer: ReturnType<typeof setTimeout> | undefined;
function note(text: string, stay = false) {
  clearTimeout(noteTimer);
  $('note').textContent = text;
  $('note').hidden = !text;
  if (text && !stay) noteTimer = setTimeout(() => ($('note').hidden = true), 5000);
}
const noteError = (err: unknown) => note(said(err));

function leavePhone() {
  link?.close();
  player?.close();
  link = player = phone = undefined;
  note('');
  showApps(false);
}

const NOTICES: Record<PhoneNotice, string> = {
  noSound: 'This phone keeps its sound: sending it takes Android 11 or later.',
  noTyping: 'From iOS 27, a simulator only takes typing from Xcode’s Device Hub.',
  deviceHub: 'Xcode’s Device Hub has taken over this simulator’s touches. Restart the simulator to use it here.',
};

function describe(now: Phone) {
  phone = now;
  document.title = now.name;
  $('name').textContent = now.name;
  $('system').textContent = now.system ?? '';
  $('stop').hidden = !now.ours;
}

/** Shows a phone, waiting for it to be on; `start` starts it when it isn't. */
async function showPhone(id: string, start = false) {
  const mine = ++showing;
  const still = () => mine === showing;
  document.body.dataset.view = 'phone';
  document.body.dataset.kind = id.startsWith('sim:') ? 'simulator' : 'android';
  describe({ id, kind: 'phone', name: list?.phones.find((p) => p.id === id)?.name ?? '', state: 'off', ours: false });
  tell('Looking for the phone…');
  let started = false;
  try {
    for (;;) {
      const now = (await readList()).phones.find((p) => p.id === id);
      if (!still()) return;
      if (!now) return tell('This phone isn’t on this computer anymore.', 'All Phones', () => go(''));
      describe(now);
      if (now.state === 'on') break;
      if (now.state === 'off') {
        if (started) return tell(`${now.name} didn’t start.`, 'Try Again', () => void showPhone(id, true));
        if (!start) return tell(`${now.name} is off.`, 'Start', () => void showPhone(id, true));
        started = true;
        tell(`Starting ${now.name}…`);
        await invoke('phones:start', id);
        if (!still()) return;
        continue;
      }
      tell(now.state === 'starting' ? `Starting ${now.name}… The first time can take a few minutes.` : `${STATE[now.state]}.`);
      await sleep(WAIT_EVERY);
      if (!still()) return;
    }
    tell('Connecting…');
    await connect(id, still);
  } catch (err) {
    if (still()) tell(said(err), 'Try Again', () => void showPhone(id, start));
  }
}

async function connect(id: string, still: () => boolean) {
  let failures = 0;
  let seen = 0;
  const screen = new PhonePlayer(canvas, {
    picture() {
      if (!canvas.hidden) return;
      canvas.hidden = false;
      $('state').hidden = true;
    },
    failed(err) {
      // A whole new picture mends most of it.
      if (++failures <= 3) send({ type: 'watch', on: true });
      else {
        leavePhone();
        tell(`This phone’s picture can’t be shown: ${err.message}`, 'Try Again', () => void showPhone(id));
      }
    },
  });
  screen.muted = muted;
  const opened = await PhoneLink.open(id, {
    message(message) {
      if (message.type === 'size') {
        turn = screen.turn = message.turn as Turn;
        return;
      }
      describe({ ...message.phone, ours: phone?.ours ?? message.phone.ours });
      for (const notice of message.notices.slice(seen)) note(NOTICES[notice]);
      seen = message.notices.length;
      for (const tool of document.querySelectorAll<HTMLButtonElement>('#tools .tool')) tool.disabled = false;
      if (document.hidden) send({ type: 'watch', on: false });
      keys.focus({ preventScroll: true });
      if (waiting) void visit(waiting);
      waiting = undefined;
    },
    packet: (kind, data) => screen.take(kind, data),
    gone(error) {
      if (!still()) return;
      const name = phone?.name ?? '';
      leavePhone();
      tell(error ?? `${name} is no longer connected.`, 'Try Again', () => void showPhone(id));
    },
  });
  // Another phone was picked meanwhile.
  if (!still()) {
    opened.close();
    return screen.close();
  }
  link = opened;
  player = screen;
}

// ---- touches -----------------------------------------------------------------------

const at = (e: MouseEvent) => onPhone(e.clientX, e.clientY, canvas.getBoundingClientRect(), turn);

canvas.addEventListener('pointerdown', (e) => {
  player?.wake();
  if (e.button !== 0) return;
  // Or the keyboard would leave the phone.
  e.preventDefault();
  keys.focus({ preventScroll: true });
  canvas.setPointerCapture(e.pointerId);
  send({ type: 'touch', action: 'down', ...at(e) });
});
canvas.addEventListener('mousedown', (e) => e.preventDefault());
canvas.addEventListener('pointermove', (e) => {
  if (canvas.hasPointerCapture(e.pointerId)) send({ type: 'touch', action: 'move', ...at(e) });
});
canvas.addEventListener('lostpointercapture', (e) => send({ type: 'touch', action: 'up', ...at(e) }));

/** What the wheel turned since the last frame. */
let turned: { dx: number; dy: number } | undefined;
canvas.addEventListener(
  'wheel',
  (e) => {
    // A pinch enlarges the page, as on any other.
    if (e.ctrlKey) return;
    e.preventDefault();
    if (!turned) {
      const place = at(e);
      requestAnimationFrame(() => {
        const { dx, dy } = scrollOnPhone(turned!.dx, turned!.dy, canvas.getBoundingClientRect(), turn);
        turned = undefined;
        send({ type: 'scroll', ...place, dx, dy });
      });
    }
    const line = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    turned = { dx: (turned?.dx ?? 0) + e.deltaX * line, dy: (turned?.dy ?? 0) + e.deltaY * line };
  },
  { passive: false },
);

// ---- the keyboard ------------------------------------------------------------------

keys.addEventListener('focus', () => $('stage').classList.add('typing'));
keys.addEventListener('blur', () => $('stage').classList.remove('typing'));

keys.addEventListener('keydown', (e) => {
  player?.wake();
  if (e.isComposing) return;
  if (e.metaKey || e.ctrlKey) {
    // The others are Flecha's own shortcuts, and pasting has its event.
    if (e.altKey || !/^[acxz]$/i.test(e.key)) return;
    e.preventDefault();
    return send({ type: 'key', key: e.key.toLowerCase(), code: e.code, command: true, shift: e.shiftKey });
  }
  // ⇧Tab goes back to the buttons, for whoever has no mouse.
  if (e.key === 'Tab' && e.shiftKey) return;
  const simulator = phone?.kind === 'simulator';
  if (!Object.hasOwn(simulator ? HID_CODES : ANDROID_KEYS, simulator ? e.code : e.key)) return;
  e.preventDefault();
  // A simulator isn't told of Caps Lock.
  const capital = simulator && /^Key/.test(e.code) && e.getModifierState('CapsLock');
  send({ type: 'key', key: e.key, code: e.code, shift: e.shiftKey !== capital, option: e.altKey });
});

/** Android's letters are taken from the field, once an accent or an input method has made its mind up. */
function typed() {
  const text = keys.value;
  keys.value = '';
  if (text) send({ type: 'text', text });
}
keys.addEventListener('input', (e) => (e as InputEvent).isComposing || typed());
keys.addEventListener('compositionend', typed);
keys.addEventListener('paste', (e) => {
  e.preventDefault();
  const text = e.clipboardData?.getData('text/plain');
  if (text) send({ type: 'paste', text });
});

// ---- the buttons -------------------------------------------------------------------

for (const button of document.querySelectorAll<HTMLElement>('[data-button]')) {
  button.onclick = () => send({ type: 'button', button: button.dataset.button as PhoneButton });
}
$('all').onclick = () => go('');
$('rotate').onclick = () => send({ type: 'rotate' });

function showSound() {
  $('sound').replaceChildren(icon(muted ? 'muted' : 'volume'));
  $('sound').setAttribute('aria-pressed', String(!muted));
}
$('sound').onclick = () => {
  muted = !muted;
  localStorage.setItem('phones-muted', muted ? '1' : '0');
  if (player) player.muted = muted;
  player?.wake();
  showSound();
};
showSound();

$<HTMLButtonElement>('screenshot').onclick = async () => {
  if (!link || !phone) return;
  const button = $<HTMLButtonElement>('screenshot');
  button.disabled = true;
  try {
    const { name } = phone;
    el('a', { href: `data:image/png;base64,${await link.ask('screenshot')}`, download: screenshotName(name, new Date()) }).click();
  } catch (err) {
    noteError(err);
  }
  button.disabled = false;
};

$('stop').onclick = async () => {
  if (!phone) return;
  const { id, name } = phone;
  showing++;
  leavePhone();
  tell(`Stopping ${name}…`);
  try {
    await invoke('phones:stop', id);
    go('');
  } catch (err) {
    tell(said(err), 'All Phones', () => go(''));
  }
};

async function visit(url: string) {
  if (!link) return void (waiting = url);
  try {
    await link.ask('openUrl', url);
  } catch (err) {
    noteError(err);
  }
}
$('visit').onclick = async () => {
  const url = await invoke<string | undefined>('phones:page-beside');
  if (url) void visit(url);
  else note('Open a web page beside this phone, or in another tab, first.');
};
on('phones:visit', async (url: string) => {
  // Asked for here, so that the next Phones page doesn't open it again.
  const asked = selected() ? url : ((await invoke<string | undefined>('phones:waiting')) ?? url);
  if (selected()) return void visit(asked);
  waiting = asked;
  if (list) drawList(list);
});

// ---- apps --------------------------------------------------------------------------

let apps: PhoneApp[] = [];

function drawApps() {
  const words = $<HTMLInputElement>('apps-search').value.trim().toLowerCase();
  const found = apps.filter((app) => `${app.name} ${app.id}`.toLowerCase().includes(words));
  $('apps-list').replaceChildren(
    ...(found.length
      ? found.map((app) => {
          const button = el('button', {}, app.name, el('small', { textContent: app.id }));
          button.onclick = () => {
            showApps(false);
            link?.ask('launch', app.id).catch(noteError);
          };
          return el('li', {}, button);
        })
      : [el('p', { textContent: 'No app by that name.' })]),
  );
}

function showApps(show: boolean) {
  $('apps-panel').hidden = !show;
  $('apps').setAttribute('aria-expanded', String(show));
  if (!show || !link) return;
  $<HTMLInputElement>('apps-search').value = '';
  $('apps-search').focus();
  $('apps-list').replaceChildren(el('p', { textContent: 'Reading the list of apps…' }));
  link.ask('apps').then(
    (now) => {
      apps = now;
      drawApps();
    },
    (err) => $('apps-list').replaceChildren(el('p', { textContent: said(err) })),
  );
}
$('apps').onclick = () => showApps(!!$('apps-panel').hidden);
$('apps-search').oninput = drawApps;
$('apps-panel').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  showApps(false);
  $('apps').focus();
});
document.addEventListener('pointerdown', (e) => {
  if (!$('apps-panel').hidden && !(e.target as Element).closest('#apps-panel, #apps')) showApps(false);
});

let installing = false;

async function install(kind: ReturnType<typeof appKind>, name: string, files: Array<{ path: string; file: File }>) {
  if (!link || !phone) return;
  if (installing) return note('Another app is still being installed.');
  const simulator = phone.kind === 'simulator';
  if (!kind || (kind === 'apk') === simulator) {
    return note(simulator ? 'A simulator takes a .app built for it, or a zip of one. An .ipa or an app from the App Store doesn’t run in it.' : 'An Android phone takes an .apk file.');
  }
  installing = true;
  note(`Installing ${name}…`, true);
  try {
    await link.install(kind, files);
    note(`${name} is installed.`);
  } catch (err) {
    note(`${name} couldn’t be installed: ${said(err)}`);
  }
  installing = false;
}

/** The files in a dropped folder, by their path in it. */
async function filesIn(entry: FileSystemEntry, folder = ''): Promise<Array<{ path: string; file: File }>> {
  const path = folder + entry.name;
  if (entry.isFile) return [{ path, file: await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)) }];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const files: Array<{ path: string; file: File }> = [];
  for (;;) {
    // A hundred at a time, until there are none left.
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!entries.length) return files;
    for (const one of entries) files.push(...(await filesIn(one, `${path}/`)));
  }
}

$('install').onclick = () => {
  const input = $<HTMLInputElement>('install-file');
  input.accept = phone?.kind === 'simulator' ? '.app,.zip' : '.apk';
  input.click();
};
$<HTMLInputElement>('install-file').onchange = (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  showApps(false);
  if (file) void install(appKind(file.name), file.name, [{ path: file.name, file }]);
};

// Leaving a part of the page for another inside it isn't leaving it.
let over = 0;
const hasFiles = (e: DragEvent) => !!link && !!e.dataTransfer?.types.includes('Files');
document.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  over++;
  $('drop').hidden = false;
});
document.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  over = Math.max(0, over - 1);
  $('drop').hidden = over === 0;
});
// A file dropped beside the phone mustn't take the page's place either.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  over = 0;
  $('drop').hidden = true;
  const entry = hasFiles(e) ? e.dataTransfer!.items[0]?.webkitGetAsEntry() : undefined;
  if (!entry) return;
  try {
    const kind = appKind(entry.name, entry.isDirectory);
    await install(kind, entry.name, kind ? await filesIn(entry) : []);
  } catch (err) {
    noteError(err);
  }
});

// ---- what the address asks for -------------------------------------------------------

document.addEventListener('visibilitychange', () => send({ type: 'watch', on: !document.hidden }));

function show() {
  leavePhone();
  const id = selected();
  const start = !!id && starting === id;
  starting = undefined;
  if (id) void showPhone(id, start);
  else void showList();
}
window.addEventListener('hashchange', show);
show();
