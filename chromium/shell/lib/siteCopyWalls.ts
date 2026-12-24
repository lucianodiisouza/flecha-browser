/**
 * Saving a site: when to stop, wait, or leave a video where it is. A copy never gets around a
 * check or a protection: it recognizes one and says so.
 */

/** What a page looks like from outside, once it has loaded. */
export interface PageSigns {
  asked: string;
  landed: string;
  status: number;
  headers: Record<string, string>;
  title: string;
  /** Length of its visible text: a check has next to none. */
  text: number;
  /** A password field on screen. */
  password: boolean;
  /** A CAPTCHA on screen, not the badge a contact form carries. */
  captcha: boolean;
}

const CHECK_TITLE = /^(just a moment|attention required|un instant|einen moment|access denied|are you (a )?human|robot check|security check|verify(ing)? you are human|pardon our interruption|ddos-guard)/i;
const SIGN_IN = /(^|[/._-])(log-?in|sign-?in|sso|auth|authenticate|connexion|se-connecter|anmelden|identification|accounts?\/login)([/._-]|$)/i;

/** A check for people, or a sign-in page, in place of the page asked for. */
export function wallOf(page: PageSigns): 'captcha' | 'signIn' | undefined {
  if (page.headers['cf-mitigated'] === 'challenge') return 'captcha';
  const refused = page.status === 403 || page.status === 429 || page.status === 503;
  if (CHECK_TITLE.test(page.title.trim()) && (refused || page.text < 1500)) return 'captcha';
  if (page.captcha && (refused || page.text < 600)) return 'captcha';
  if (page.status === 401) return 'signIn';
  // Sent to a page to sign in on. One the person asked for themselves is only a page.
  const { hostname, pathname } = new URL(page.landed);
  const moved = page.asked.replace(/[?#].*/, '') !== page.landed.replace(/[?#].*/, '');
  if (moved && page.password && (SIGN_IN.test(pathname) || SIGN_IN.test(hostname))) return 'signIn';
  return undefined;
}

/** Milliseconds a server asks to wait: seconds, or a date. */
export function retryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  if (/^\s*\d+\s*$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/**
 * Services whose terms forbid copies and that scramble their videos' addresses for it, with the
 * hosts the videos come from. Theirs stay with them, on their own pages and embedded elsewhere.
 */
const PLATFORMS = [
  'youtube.com', 'youtu.be', 'youtube-nocookie.com', 'googlevideo.com', 'netflix.com', 'nflxvideo.net', 'spotify.com', 'scdn.co', 'spotifycdn.com',
  'disneyplus.com', 'dssott.com', 'primevideo.com', 'aiv-cdn.net', 'hulu.com', 'hulustream.com', 'max.com', 'hbomax.com', 'tv.apple.com', 'music.apple.com', 'deezer.com', 'dzcdn.net',
  'tidal.com', 'twitch.tv', 'ttvnw.net', 'tiktok.com', 'tiktokcdn.com', 'instagram.com', 'cdninstagram.com', 'facebook.com', 'fbcdn.net', 'soundcloud.com', 'sndcdn.com',
  'vimeo.com', 'vimeocdn.com', 'dailymotion.com', 'dmcdn.net', 'canalplus.com', 'paramountplus.com', 'peacocktv.com', 'crunchyroll.com',
];

export function isPlatform(address: string): boolean {
  try {
    const { hostname } = new URL(address);
    return PLATFORMS.some((p) => hostname === p || hostname.endsWith(`.${p}`));
  } catch {
    return false;
  }
}

/** The part of a host its owner registered, near enough: `cdn.site.com` → `site.com`, `a.site.co.uk` → `site.co.uk`. */
const owner = (hostname: string) => {
  const parts = hostname.split('.');
  return parts.slice(parts.length > 2 && parts.at(-1)!.length === 2 && parts.at(-2)!.length <= 3 ? -3 : -2).join('.');
};

/**
 * Whether a file is asked for with the person's cookies: only the site's own, since they may be
 * what lets a picture through. Another company's server is asked without, so it isn't told who
 * is making the copy.
 */
export function withCookies(file: string, page: string): boolean {
  const [a, b] = [new URL(file).hostname, new URL(page).hostname];
  return a === b || (/[a-z]/i.test(a) && owner(a) === owner(b));
}
