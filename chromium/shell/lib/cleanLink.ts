/**
 * Links without their tracking parameters, for what Flecha copies ("Remove trackers from copied
 * links" in Settings). Pure, so the rules are tested without a browser.
 *
 * The query is cut on `&` and put back as it was, never parsed and re-encoded: every parameter
 * that stays keeps its exact bytes and order, and a link nothing was removed from comes back
 * identical. When in doubt a parameter stays: a link that still works matters more than a short one.
 */

/** Parameters that only say where a click came from, on any site. Compared in lower case. */
const TRACKERS = new Set([
  'fbclid', 'gclid', 'gclsrc', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'ttclid', 'twclid', 'yclid', 'li_fat_id', 'epik',
  'gad_source', 'gad_campaignid',
  'igsh', 'igshid', 'mibextid',
  'mc_cid', 'mc_eid',
  '_hsenc', '_hsmi', 'mkt_tok',
  'srsltid',
  'oly_enc_id', 'oly_anon_id', 'vero_id', 'wickedid',
]);
const TRACKER_PREFIXES = ['utm_'];

/** What one site adds on top: `names` exact (case matters, the sites are strict), `prefixes` as they start. */
interface SiteRule {
  host: RegExp;
  names?: string[];
  prefixes?: string[];
  /** Drops a `/ref=…` path part. */
  refPath?: boolean;
}

const SITES: SiteRule[] = [
  // `t` is the time in a video link: never removed here.
  { host: /^(?:.+\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)$/, names: ['si', 'pp'] },
  // `nd` and `dlsi` are what open.spotify.com adds to the address once a link with `si` is opened.
  { host: /^(?:.+\.)?spotify\.com$/, names: ['si', 'nd', 'dlsi'] },
  { host: /^(?:.+\.)?(?:x\.com|twitter\.com)$/, names: ['s', 't', 'ref_src', 'ref_url'] },
  {
    host: /^(?:.+\.)?amazon\.(?:com|[a-z]{2}|(?:co|com)\.[a-z]{2})$/,
    names: ['ref', 'ref_', 'qid', 'sr', 'crid', 'sprefix', 'dib', 'dib_tag', 'content-id'],
    prefixes: ['pd_rd_', 'pf_rd_'],
    refPath: true,
  },
];

/** A signed link breaks when anything it covers changes, so it is left as it is. */
const SIGNATURE = /^(?:x-amz-signature|x-goog-signature|signature|sig|hmac)$/i;

const name = (param: string) => {
  const raw = param.split('=', 1)[0];
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

/** The address without its trackers; anything that isn't an http(s) link, or has none, comes back as it was. */
export function cleanLink(link: string): string {
  const parts = /^(https?:\/\/[^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/is.exec(link);
  if (!parts) return link;
  const [, origin, path, query = '', fragment = ''] = parts;
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return link;
  }
  const rules = SITES.filter((site) => site.host.test(host));
  const params = query.slice(1).split('&');
  if (params.some((param) => SIGNATURE.test(name(param)))) return link;

  const tracker = (param: string) => {
    const key = name(param);
    const lower = key.toLowerCase();
    if (TRACKERS.has(lower) || TRACKER_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
    return rules.some((rule) => rule.names?.includes(key) || rule.prefixes?.some((prefix) => key.startsWith(prefix)));
  };

  const kept = params.filter((param) => param && !tracker(param));
  // `/ref=sr_1_1` at the end of a product's path, or inside it: the one part that starts so.
  const cleanPath = rules.some((rule) => rule.refPath) ? path.replace(/\/ref=[^/]*/, '') : path;
  if (kept.length === params.filter(Boolean).length && cleanPath === path) return link;
  return `${origin}${cleanPath}${kept.length ? `?${kept.join('&')}` : ''}${fragment}`;
}

/** The address as a copy should have it: cleaned unless the setting is off (unset: on). */
export const linkToCopy = (link: string, cleanLinks: boolean | undefined) => (cleanLinks === false ? link : cleanLink(link));
