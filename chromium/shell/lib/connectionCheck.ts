/** Check My Connection: what its answers mean, apart from the page that asks for them (checkPage.ts). */

export interface Verdict {
  title: string;
  detail: string;
  /** Unset: neither good nor bad, only so. */
  good?: boolean;
}

/** The address in a WebRTC candidate; undefined for the made-up .local name that hides one. */
export function candidateAddress(candidate: string): string | undefined {
  const address = candidate.split(' ')[4];
  return address && !address.endsWith('.local') ? address : undefined;
}

/** An address the internet can tell this computer by: not one of a home network, nor of the computer itself. */
export function isPublicAddress(address: string): boolean {
  if (address.includes(':')) return !/^(::1?$|f[cd]|fe[89ab])/i.test(address);
  return !/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(address);
}

/** What sites see. `tor`: pages are meant to leave through Tor, rather than a proxy reached through it. */
export function addressVerdict(seen: { ip: string; tor: boolean } | undefined, route: { tor: boolean; relayed: boolean; name: string }): Verdict {
  if (!seen) return { title: 'No answer', detail: 'check.torproject.org couldn’t be reached, so the address sites see isn’t known.', good: route.relayed ? undefined : false };
  if (route.tor && !seen.tor) return { title: `Sites see ${seen.ip}`, detail: 'This isn’t a Tor relay, although pages should go through Tor.', good: false };
  if (seen.tor) return { title: `Sites see ${seen.ip}`, detail: 'This is a Tor relay’s address, not yours.', good: true };
  return route.relayed
    ? { title: `Sites see ${seen.ip}`, detail: `This should be the address ${route.name} gives you, not yours.`, good: undefined }
    : { title: `Sites see ${seen.ip}`, detail: 'This is your address: pages go direct.', good: undefined };
}

/** What WebRTC gave away, by the addresses it offered. */
export function webrtcVerdict(addresses: string[] | undefined, seen: string | undefined, relayed: boolean): Verdict {
  if (!addresses) return { title: 'WebRTC wasn’t tried', detail: 'It is asked in the page above, which didn’t open.' };
  const open = [...new Set(addresses)].filter(isPublicAddress);
  if (!open.length) return { title: 'WebRTC shows no address', detail: 'A page can’t learn this computer’s address that way.', good: true };
  if (relayed && open.some((address) => address !== seen)) return { title: `WebRTC shows ${open.join(', ')}`, detail: 'A page can learn an address that doesn’t go through your connection.', good: false };
  return { title: `WebRTC shows ${open.join(', ')}`, detail: relayed ? 'The same address sites see.' : 'The same goes for your address: pages go direct.', good: undefined };
}
