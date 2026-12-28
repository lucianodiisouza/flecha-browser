/**
 * Streaming sites that only play behind Widevine DRM. Flecha doesn't ship Widevine: a custom
 * Chromium needs a paid VMP certification for it, and Flecha stays free of paid parts. On these
 * sites the sidebar says so once, and offers to open the page in Safari, or, if you turn that on
 * in Settings › Tabs, they open there by themselves (features/drmSites.ts).
 */
export const DRM_HOSTS = [
  'netflix.com',
  'disneyplus.com',
  'primevideo.com',
  'max.com',
  'hbomax.com',
  'hulu.com',
  'open.spotify.com',
  'tv.apple.com',
  'paramountplus.com',
  'peacocktv.com',
  'crunchyroll.com',
  'globoplay.globo.com',
  'mubi.com',
  'tidal.com',
];

/** The DRM site a page is on (its entry in the list), if any. */
export function drmSite(url: string, hosts: readonly string[] = DRM_HOSTS): string | undefined {
  let hostname: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    hostname = parsed.hostname.toLowerCase();
  } catch {
    return undefined;
  }
  return hosts.find((host) => hostname === host || hostname.endsWith(`.${host}`));
}

/**
 * The list as typed in Settings: hosts apart by spaces, commas or lines, whole addresses too.
 * Undefined for Flecha's own list, also when it's emptied, so that list can still grow.
 */
export function parseDrmHosts(text: string): string[] | undefined {
  const hosts = text
    .toLowerCase()
    .split(/[\s,]+/)
    .map((entry) => entry.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#:].*$/, '').replace(/^\*\./, '').replace(/^www\./, ''))
    // A name with a dot in it: "com" alone would send half the web to Safari.
    .filter((entry) => /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(entry));
  const list = [...new Set(hosts)].slice(0, 200);
  const same = list.length === DRM_HOSTS.length && list.every((host) => DRM_HOSTS.includes(host));
  return list.length && !same ? list : undefined;
}
