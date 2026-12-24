/**
 * check.html: which address sites see, and whether WebRTC or name lookups go around the
 * connection. It asks others only when its button is pressed, and says whom.
 */
import './noPageMenu';
import { invoke } from './client';
import { addressVerdict, candidateAddress, webrtcVerdict, type Verdict } from './lib/connectionCheck';
import { ICONS } from './ui/icons';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const run = $<HTMLButtonElement>('run');

interface Route {
  state: 'ready' | 'starting' | 'down';
  name: string;
  relayed: boolean;
  tor: boolean;
  message?: string;
}

async function showWay() {
  const route = await invoke<Route>('connection:route');
  $('way').textContent = !route.relayed ? 'These windows go direct: nothing hides your address.' : route.state === 'ready' ? `These windows go through ${route.name}.` : `These windows go through ${route.name}, which isn’t connected. ${route.message ?? ''}`;
  return route;
}

/** Opens the page in a frame, as a site would be, and asks what it saw. */
async function askPage(): Promise<{ text: string; addresses?: string[] } | undefined> {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  const loaded = new Promise<void>((resolve) => {
    frame.onload = () => resolve();
    setTimeout(resolve, 30_000);
  });
  frame.src = 'https://check.torproject.org/api/ip';
  document.body.append(frame);
  await loaded;
  const seen = await invoke<{ text: string; addresses?: string[] } | undefined>('connection:page').catch(() => undefined);
  frame.remove();
  return seen;
}

function addressIn(text: string | undefined) {
  try {
    const { IP, IsTor } = JSON.parse(text ?? '') as { IP: unknown; IsTor: unknown };
    return typeof IP === 'string' && /^[\da-f.:]+$/i.test(IP) ? { ip: IP, tor: IsTor === true } : undefined;
  } catch {
    return undefined;
  }
}

function show(verdicts: Verdict[]) {
  $('results').hidden = false;
  $('results').replaceChildren(
    ...verdicts.map(({ title, detail, good }) => {
      const li = document.createElement('li');
      li.className = good === undefined ? '' : good ? 'good' : 'bad';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 16 16');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', good === undefined ? ICONS.minus : good ? ICONS.check : ICONS.close);
      svg.append(path);
      li.append(svg, Object.assign(document.createElement('strong'), { textContent: title }), Object.assign(document.createElement('small'), { textContent: detail }));
      return li;
    }),
  );
}

run.addEventListener('click', async () => {
  run.disabled = true;
  run.textContent = 'Checking…';
  try {
    const route = await showWay();
    const [page, dns] = await Promise.all([askPage(), invoke<Verdict>('connection:dns')]);
    const seen = addressIn(page?.text);
    const found = page && (page.addresses ?? []).map(candidateAddress).filter((address) => address !== undefined);
    show([addressVerdict(seen, route), webrtcVerdict(seen && found, seen?.ip, route.relayed), dns]);
  } catch (err) {
    show([{ title: 'The check didn’t finish', detail: String(err instanceof Error ? err.message : err), good: false }]);
  }
  run.disabled = false;
  run.textContent = 'Check Again';
});
void showWay();
