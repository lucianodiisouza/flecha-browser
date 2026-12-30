/**
 * How boosts are named and which pages they apply to, without Node, so the Chromium
 * shell's stored boosts follow the same rules as the Electron version's boosts folder.
 *
 * A boost is named after its host: `github.com.ts` (script), `github.com.css` (styles), or
 * `all.css` for every site. It applies to that host and its subdomains.
 */
export type BoostKind = 'script' | 'styles';

export const BOOST_EXTENSIONS: Record<BoostKind, string> = { script: '.ts', styles: '.css' };

/** `github.com.ts` → { host: 'github.com', kind: 'script' }. */
export function parseBoostName(filename: string): { host: string; kind: BoostKind } | undefined {
  const match = filename.match(/^(.+)\.(ts|css)$/);
  if (!match || match[1].startsWith('.')) return undefined;
  return { host: match[1], kind: match[2] === 'ts' ? 'script' : 'styles' };
}

/** Endings under which anyone gets a site of their own, besides those like `co.uk`. Only the common ones. */
const SHARED_ENDINGS = new Set(
  `github.io gitlab.io bitbucket.io pages.dev workers.dev r2.dev vercel.app now.sh netlify.app herokuapp.com fly.dev onrender.com
  up.railway.app surge.sh web.app firebaseapp.com appspot.com run.app cloudfunctions.net googleusercontent.com blogspot.com
  azurewebsites.net azurestaticapps.net cloudapp.net windows.net web.core.windows.net blob.core.windows.net amazonaws.com s3.amazonaws.com cloudfront.net
  elasticbeanstalk.com awsapprunner.com amplifyapp.com deno.dev deno.net glitch.me repl.co replit.app replit.dev stackblitz.io webcontainer.io
  codesandbox.io csb.app lovable.app bolt.host hf.space streamlit.app gradio.live ngrok.io ngrok.app ngrok-free.app trycloudflare.com loca.lt
  wordpress.com wixsite.com weebly.com myshopify.com webflow.io framer.app framer.website carrd.co notion.site
  neocities.org altervista.org duckdns.org`.split(/\s+/),
);
/** `co.uk`, `com.br`, `gov.au`: a country's own endings. */
const COUNTRY_ENDING = /^(ac|adv|art|asn|co|com|ed|edu|eng|firm|gen|go|gob|gouv|gov|gv|ind|jus|leg|ltd|me|mil|ne|net|nhs|nic|nom|or|org|plc|police|sch|school)\.[a-z]{2}$/;

/** Code as it is, but with the characters that hide or reorder what is around them written out, for a person to judge. */
export const visibleCode = (code: string) =>
  code.replace(/\r\n/g, '\n').replace(/[\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]|[^\P{Cc}\n\t]/gu, (c) => `‹U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`);

/** The name of a boost an agent may save or delete: one site's, never `all` or an ending many sites share, like `com` or `co.uk`. */
export function siteBoostName(filename: string) {
  const name = filename.trim().toLowerCase();
  const host = parseBoostName(name)?.host;
  return host && !SHARED_ENDINGS.has(host) && !COUNTRY_ENDING.test(host) && (host === 'localhost' || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) ? name : undefined;
}

export const boostName = (host: string, kind: BoostKind) => host + BOOST_EXTENSIONS[kind];

/** Whether a boost for `host` applies to the page at `url`. */
export function boostMatches(url: string, host: string) {
  if (host === 'all') return /^https?:/.test(url);
  try {
    const hostname = new URL(url).hostname;
    return hostname === host || hostname.endsWith(`.${host}`);
  } catch {
    return false;
  }
}

/** The host a new boost for this page is named after (without `www.`), if it has one. */
export function boostHostFor(url: string | undefined) {
  if (!url || !/^https?:/.test(url)) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, '') || undefined;
  } catch {
    return undefined;
  }
}
