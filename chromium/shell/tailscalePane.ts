/** Settings › Connection › Tailscale: whether it is kept to some Spaces and tabs, which one is used, and the Spaces. It talks to tailscale.ts. */
import type { RouteState } from '../shared/connection';
import type { TailscaleWay } from '../shared/tailnet';
import { invoke, on } from './client';
import { toast } from './settingsUi';
import type { SpaceAccess } from './tailscale';

interface View {
  on: boolean;
  way: TailscaleWay;
  state: RouteState & { signIn?: boolean; idle?: boolean };
  spaces: Array<{ id: string; name: string } & SpaceAccess>;
  devices: number;
  /** To Flecha's own. */
  signedIn: boolean;
  /** Unset when the native host couldn't be asked. */
  tools?: { tailscale?: string; tailscaled?: string };
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const enabled = $<HTMLInputElement>('tailscaleOn');
const way = $<HTMLSelectElement>('tailscaleWay');
let view: View | undefined;

const message = (err: unknown) => String(err instanceof Error ? err.message : err).replace(/^(Error: )+/, '');
const run = async (name: string, ...args: unknown[]) => {
  await invoke(name, ...args).catch((err) => toast(message(err)));
  await refresh();
};

async function refresh() {
  view = await invoke<View>('tailscale:get').catch(() => view);
  render();
}

const NOTES: Record<TailscaleWay, string> = {
  mac: 'It already connects this computer, Flecha included. Flecha only asks it which addresses are your network’s.',
  own: 'One more device in your network, which runs while a tab that may use it is open. The computer isn’t connected, but while it runs, any program or user of this computer that finds its port on 127.0.0.1 can reach your network through it.',
};

/** How it is, in a few words. */
function words({ state, devices }: View): [string, string] {
  const network = devices === 1 ? '1 device in your network.' : `${devices} devices in your network.`;
  // Ready with something to say: it couldn't be asked.
  if (state.state === 'ready') return state.message ? ['Can’t be asked', `${state.message}. Names that could be your devices’ are refused everywhere else, just in case.`] : ['Connected', network];
  if (state.state === 'starting') return ['Connecting…', state.message ?? ''];
  if (state.signIn) return ['Not signed in', 'Sign in on Tailscale’s page. It opens in a tab.'];
  if (state.idle) return ['Not running now', `${state.message}.`];
  return ['Not connected', state.message ?? ''];
}

function render() {
  if (!view) return;
  const { on, state, tools, spaces } = view;
  enabled.checked = on;
  for (const part of document.querySelectorAll<HTMLElement>('[data-tailscale]')) part.hidden = !on;
  if (!on) return;
  way.value = view.way;
  const missing = !!tools && !tools.tailscaled;
  // Offered only where its program is, or already chosen: what doesn't work has to show.
  way.options[1].disabled = missing && view.way !== 'own';
  $('tailscaleWayNote').textContent = NOTES[view.way];
  $('tailscaleMissing').hidden = !missing;

  const [title, detail] = words(view);
  $('tailscaleStatus').className = `row connection-status ${state.state === 'ready' && state.message ? 'starting' : state.idle ? 'idle' : state.state}`;
  $('tailscaleState').textContent = title;
  $('tailscaleMessage').textContent = detail;
  const own = view.way === 'own' && !missing;
  $('tailscaleSignIn').hidden = !own || view.signedIn;
  $('tailscaleSignOut').hidden = !own || !view.signedIn;
  $('tailscaleRetry').hidden = view.way === 'own' || state.state === 'starting' || (state.state === 'ready' && !state.message);

  const list = $('tailscaleSpaces');
  // Not while an address is being typed in it.
  if (list.contains(document.activeElement) && document.activeElement?.matches('.text-field')) return;
  list.replaceChildren(...spaces.map(row));
}

function row(space: View['spaces'][number]) {
  const node = document.createElement('div');
  node.className = 'row tailscale-space';
  const name = Object.assign(document.createElement('strong'), { textContent: space.name });
  const addresses = Object.assign(document.createElement('input'), { className: 'text-field mono', value: space.addresses.join(', '), placeholder: '192.168.1.0/24, nas.local', spellcheck: false, autocomplete: 'off' });
  addresses.setAttribute('aria-label', `Other addresses kept to ${space.name}`);
  addresses.addEventListener('change', async () => {
    const wrong = await invoke<string[]>('tailscale:addresses', space.id, addresses.value).catch((err) => void toast(message(err)));
    if (wrong?.length) toast(`“${wrong[0]}” isn’t an address: try 192.168.1.0/24, 192.168.1.20 or nas.local`);
    else void refresh();
  });
  addresses.addEventListener('keydown', (e) => e.key === 'Enter' && addresses.blur());
  const allow = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'switch', checked: space.on });
  allow.setAttribute('aria-label', `Tailscale in ${space.name}`);
  allow.addEventListener('change', () => void run('setTailscaleInSpace', space.id, allow.checked));
  node.append(name, addresses, allow);
  return node;
}

enabled.addEventListener('change', () => void run('tailscale:set', { on: enabled.checked }));
way.addEventListener('change', () => void run('tailscale:set', { way: way.value }));
$('tailscaleSignIn').addEventListener('click', () => {
  toast('Starting Tailscale…');
  void run('tailscale:signIn');
});
$('tailscaleSignOut').addEventListener('click', () => void run('tailscale:signOut'));
$('tailscaleRetry').addEventListener('click', () => void run('tailscale:ask'));
$('copyTailscaleInstall').addEventListener('click', () => void navigator.clipboard.writeText('brew install tailscale').then(() => toast('Command copied')));
on('connection:changed', () => void refresh());
void refresh();
