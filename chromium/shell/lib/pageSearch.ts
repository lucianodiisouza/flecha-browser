/**
 * Finding a page you have seen by its meaning: which pages may be kept, what is kept of them, which
 * model on this computer turns text into numbers, and which pages are near a question. Nothing here
 * touches the browser, so the tests can run it; features/pageSearch.ts does the rest.
 */
import type { AiModel } from './localAi';

export interface KeptPage {
  /** The Space with separate logins it was seen in, the only one it shows in; '' for the Spaces that share theirs. */
  space: string;
  /** pageKey() of its address. */
  url: string;
  title: string;
  /** Its first lines; empty for a page only known from the history. */
  extract: string;
  /** Last seen, in ms. */
  at: number;
  /** What the page is about, as `model` put it in numbers. Missing until a model has read it. */
  vector?: Int8Array;
  model?: string;
}

/** About 8 MB on disk, and 15 ms to go through. */
export const MAX_PAGES = 5000;
/** How much of a page the model reads: more helps it little and takes it longer. */
export const MAX_READ = 1600;
export const MAX_EXTRACT = 300;
/** A page can make both as long as it likes. A title is cut; a longer address isn't kept, since cut it would go nowhere. */
const MAX_TITLE = 300;
const MAX_ADDRESS = 2000;
export const keptTitle = (title: string) => title.slice(0, 10 * MAX_TITLE).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
/** Shorter than this, a question says too little. */
export const MIN_QUERY = 4;

// ---- models -------------------------------------------------------------------------------

export interface Embedder {
  model: RegExp;
  /** Works across languages: a French question finds an English page. */
  multilingual: boolean;
  /** Each model was trained with words of its own before a question and before a page. */
  query(text: string): string;
  page(title: string, text: string): string;
}

/** Best first. nomic-embed-text was trained on English and finds little else: test/pageSearch.measure.ts has the figures. */
const EMBEDDERS: Embedder[] = [
  { model: /^embeddinggemma\b/, multilingual: true, query: (q) => `task: search result | query: ${q}`, page: (title, text) => `title: ${title} | text: ${text}` },
  { model: /^nomic-embed-text(:|$)/, multilingual: false, query: (q) => `search_query: ${q}`, page: (title, text) => `search_document: ${title}\n${text}` },
];

/** The best of the installed models that Flecha knows how to ask. */
export function pickEmbedder(models: AiModel[]): (Embedder & { name: string }) | undefined {
  for (const embedder of EMBEDDERS) {
    const found = models.find((m) => embedder.model.test(m.name));
    if (found) return { ...embedder, name: found.name };
  }
  return undefined;
}

/** What the model reads of a page: the site's name often says what a short title doesn't. */
export const pageText = (embedder: Embedder, page: KeptPage, text = page.extract) => embedder.page(page.title, `${new URL(page.url).host}\n${text}`);

/** The numbers a model gave, each on one byte: a quarter of the room, and the same pages found. */
export function pack(vector: number[]): Int8Array {
  const most = vector.reduce((m, x) => Math.max(m, Math.abs(x)), 0) || 1;
  return Int8Array.from(vector, (x) => Math.round((x / most) * 127));
}

// ---- what may be kept ---------------------------------------------------------------------

/** Two Spaces can have the same page, each its own. */
export const idOf = ({ space, url }: Pick<KeptPage, 'space' | 'url'>) => `${space} ${url}`;

/** The same page whatever the place in it; a site that keeps its pages after a # keeps them apart. */
export const pageKey = (url: string) => url.replace(/#(?![/!]).*$/, '');

// Sites whose pages say too much about someone, by a word anywhere in the host, or by one of its
// parts for the short ones. A simple rule: it misses some sites and leaves out harmless ones.
const PRIVATE_WORD =
  /bank|banqu|banca|banco|sparkasse|raiffeisen|postfinance|paypal|revolut|creditagricole|creditmutuel|bnpparibas|societegenerale|caisse-?epargne|boursorama|swissquote|bradesco|santander|sicoob|sicredi|btgpactual|mercadopago|pagseguro|picpay|serasa|wellsfargo|capitalone|fidelity|vanguard|navyfederal|robinhood|creditkarma|americanexpress|coinbase|binance|mail|outlook|whatsapp|messenger|telegram|health|sante|medic|clini[cq]|klinik|hopita|hospital|spital|pharma|patient|doctolib|onedoc|krankenkasse|groupemutuel|helsana|assura|saude|laborator|unimed|hapvida|sulamerica|unitedhealth|kaiserpermanente|bluecross|blueshield/;
const PRIVATE_PART = /^(ubs|bcv|bcge|bcf|bcvs|bcn|bcj|zkb|twint|n26|yuh|wise|lcl|hsbc|chase|viseca|gmx|discord|slack|teams|messages|ameli|nhs|swica|css|accounts?|login|signin|auth|sso|checkout|ebanking|itau[a-z]*|nuinvest|inter|xpi|c6|citi|schwab|ally|usaa|truist|pnc|discover|venmo|irs|ssa|amil|aetna|cigna|humana|anthem|uhc|bcbs)$/;
/** Brazil's public services: taxes, benefits, health records and the state bank, all signed in to elsewhere. */
const PRIVATE_END = /(^|\.)gov\.br$/;
const PRIVATE_PATH = /\/(log-?in|sign-?in|connexion|auth|oauth2?|sso|password|account|my-?account|compte|mon-compte|checkout|payment|paiement|billing|cart|panier|inbox|messages|mail)(\/|\.|$)/i;

/** Whether a page may be kept, from its address alone. The page itself has a say too (a password field). */
export function mayKeep(address: string): boolean {
  if (address.length > MAX_ADDRESS) return false;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
  // "site.onion." is site.onion.
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // Onion sites, which are to leave no trace; this computer and the local network: dev servers, routers.
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[') || /\.(onion|local|localhost|test|internal|lan|home|arpa)$/.test(host)) return false;
  if (PRIVATE_WORD.test(host) || PRIVATE_END.test(host) || PRIVATE_PATH.test(url.pathname)) return false;
  if (host.split('.').some((part) => PRIVATE_PART.test(part))) return false;
  // A search's results are only a way to a page.
  return !(url.searchParams.has('q') && /^\/(search|web)?\/?$/.test(url.pathname));
}

/** The oldest pages, when there are more than `max`. */
export function tooMany(pages: KeptPage[], max = MAX_PAGES): KeptPage[] {
  return pages.length <= max ? [] : [...pages].sort((a, b) => a.at - b.at).slice(0, pages.length - max);
}

/** The pages `model` hasn't read yet, or another one read before it; the last seen first. */
export const unread = (pages: KeptPage[], model: string) => pages.filter((p) => !p.vector || p.model !== model).sort((a, b) => b.at - a.at);

// ---- ranking ------------------------------------------------------------------------------

/** Among fewer pages than this, one stands out by chance. */
const FEWEST = 5;

/**
 * How far above the average page one has to be to show, in standard deviations. A plain score says
 * little (a question nothing answers still scores 0.65, more than many right pages); standing out
 * does. The more pages, the further the best of the wrong ones gets by chance, as √(2 ln n), so the
 * bar rises with them, up to where right pages would go too. With few pages none can get further
 * than √(n-1).
 */
export const floorFor = (pages: number) => Math.min(4, 1.2 * Math.sqrt(2 * Math.log(pages)), 0.8 * Math.sqrt(pages - 1));

function nearness(a: ArrayLike<number>, b: ArrayLike<number>) {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

/** The pages nearest to a question, best first: few, and none when none stands out. */
export function rank(question: ArrayLike<number>, pages: KeptPage[], limit = 3, floor = floorFor): KeptPage[] {
  const scored = pages.filter((p) => p.vector?.length === question.length).map((page) => ({ page, score: nearness(question, page.vector!) }));
  if (scored.length < FEWEST) return [];
  const mean = scored.reduce((sum, s) => sum + s.score, 0) / scored.length;
  const spread = Math.sqrt(scored.reduce((sum, s) => sum + (s.score - mean) ** 2, 0) / scored.length);
  const enough = mean + spread * floor(scored.length);
  const seen = new Set<string>();
  return scored
    .filter((s) => spread > 0 && s.score >= enough)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.page)
    .filter((page) => {
      // One page under several addresses (tracking parameters, languages) shows once.
      const same = `${new URL(page.url).host} ${page.title}`;
      return !seen.has(same) && !!seen.add(same);
    })
    .slice(0, limit);
}
