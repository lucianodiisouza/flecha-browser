/**
 * Cookie banners: which button refuses. Used by the content script (features/cookieBanner.ts),
 * and kept apart from it so the rules can be tested without a browser.
 *
 * The rules only ever refuse. The common consent platforms are found by their own markup; any
 * other banner needs a button whose whole label is a known refusal, inside something that is
 * clearly a cookie banner. Whatever button is found, one that mentions paying, or accepting more
 * than the necessary cookies, is never clicked, and a banner that sells the refusal is left alone. When in doubt, the banner
 * stays on screen.
 *
 * Why not a published rule set: DuckDuckGo's autoconsent is MPL-2.0, over 2 MB of rules, and
 * runs snippets in the page; Consent-O-Matic is MIT, but downloads its rules as it runs, and
 * some of them accept when they can't refuse.
 */

// ---- labels -----------------------------------------------------------------

/** A label as the rules compare it: lower case, no accents, no arrows or crosses around it. */
export function plain(label: string) {
  return label
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u200b-\u200d\u00ad]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[’‘ʼ]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/** A set of whole labels, as plain() leaves them, written as lines of `one|another`. */
const labels = (text: string) =>
  new Set(
    text
      .split(/[|\n]/)
      .map((label) => label.trim())
      .filter(Boolean),
  );

/** Whole labels that refuse. */
const REFUSALS = labels(`
  tout refuser|refuser tout|refuser|je refuse|refuser les cookies|refuser tous les cookies|refuser et fermer|refuser et continuer
  tout rejeter|rejeter tout|rejeter|rejeter les cookies|rejeter tous les cookies|interdire tous les cookies|non, tout refuser
  refuser les cookies optionnels|refuser les cookies non essentiels|refuser les cookies non necessaires|refuser les cookies facultatifs
  continuer sans accepter|poursuivre sans accepter|naviguer sans accepter|continuer sans consentir|fermer et continuer sans accepter
  je n'accepte rien|je n'accepte pas|ne rien accepter|ne pas accepter

  reject all|reject|reject cookies|reject all cookies|reject and close|reject and continue|reject all and close|no, reject all
  reject non-essential|reject non-essential cookies|reject nonessential cookies|reject optional cookies|reject additional cookies|reject unnecessary cookies
  decline|decline all|decline cookies|decline all cookies|decline optional cookies|decline non-essential cookies|deny|deny all|deny cookies|deny all cookies
  refuse|refuse all|refuse cookies|refuse all cookies|refuse non-essential cookies|i refuse|disagree|i disagree|disagree and close
  i do not accept|i don't accept|do not accept|don't accept|i do not accept cookies|i do not accept the use of cookies
  continue without accepting|continue without agreeing|continue without consent|continue without consenting

  alle ablehnen|alles ablehnen|ablehnen|ich lehne ab|cookies ablehnen|alle cookies ablehnen|ablehnen und schliessen|verweigern|alle verweigern
  nicht akzeptieren|nicht zustimmen|ich stimme nicht zu
  optionale cookies ablehnen|nicht notwendige ablehnen|nicht notwendige cookies ablehnen|nicht erforderliche cookies ablehnen
  weiter ohne einwilligung|weiter ohne zustimmung|weiter ohne zu akzeptieren|ohne einwilligung fortfahren|ohne zustimmung fortfahren|fortfahren ohne zu akzeptieren

  rifiuta tutto|rifiuta tutti|rifiuta|rifiuto|rifiuta i cookie|rifiuta cookie|rifiuta tutti i cookie|rifiuta e chiudi|rifiuta e continua|nega|nega tutti
  rifiuta non necessari|rifiuta i cookie non necessari|rifiuta cookie non necessari|rifiuta i cookie opzionali
  non accetto|non accettare|continua senza accettare|prosegui senza accettare|continua senza consenso

  rechazar todo|rechazar todas|rechazar todos|rechazar|rechazar cookies|rechazar las cookies|rechazar todas las cookies|rechazar y cerrar|rechazar y continuar
  denegar|denegar todo|denegar todas|rechazar cookies opcionales|rechazar cookies no esenciales|rechazar no esenciales|rechazar cookies no necesarias
  no acepto|no aceptar|continuar sin aceptar|seguir sin aceptar|navegar sin aceptar|continuar sin consentir

  rejeitar tudo|rejeitar todos|rejeitar todas|rejeitar|rejeitar cookies|rejeitar todos os cookies|recusar tudo|recusar todos|recusar|recusar cookies|recusar todos os cookies
  negar|negar tudo|negar todos|rejeitar cookies opcionais|rejeitar cookies nao essenciais|recusar cookies opcionais|recusar cookies nao essenciais
  nao aceito|nao aceitar|continuar sem aceitar|prosseguir sem aceitar|navegar sem aceitar
`);

/**
 * Whole labels that keep to the cookies a site can't do without: a refusal in fact, and on many
 * banners the only one, though half of them say "accept". Clicked only where no plain refusal
 * is. Written out one by one: "necessary" next to anything else may accept more.
 */
const ONLY_NECESSARY = labels(`
  uniquement necessaires|uniquement les necessaires|uniquement les essentiels|necessaires uniquement|essentiels uniquement|strictement necessaires uniquement
  cookies necessaires uniquement|cookies essentiels uniquement|cookies strictement necessaires uniquement|cookies obligatoires uniquement
  uniquement les cookies necessaires|uniquement les cookies essentiels|uniquement les cookies strictement necessaires|uniquement les cookies obligatoires
  seulement les cookies necessaires|seulement les cookies essentiels|cookies necessaires seulement|cookies essentiels seulement
  accepter uniquement les necessaires|accepter uniquement les essentiels|accepter uniquement le necessaire|accepter uniquement l'essentiel
  accepter uniquement les cookies necessaires|accepter uniquement les cookies essentiels|accepter uniquement les cookies strictement necessaires|accepter uniquement les cookies obligatoires
  accepter seulement les necessaires|accepter seulement les cookies necessaires|accepter seulement les cookies essentiels
  accepter les necessaires uniquement|accepter les cookies necessaires uniquement|accepter les cookies essentiels uniquement
  n'accepter que les necessaires|n'accepter que les cookies necessaires|n'accepter que les cookies essentiels|n'accepter que le necessaire|n'accepter que l'essentiel
  autoriser uniquement les cookies necessaires|autoriser uniquement les cookies essentiels|autoriser seulement les cookies necessaires
  utiliser uniquement les cookies necessaires|utiliser uniquement les cookies essentiels

  necessary only|only necessary|necessary cookies only|only necessary cookies|use necessary cookies only|use only necessary cookies|only use necessary cookies
  essential only|only essential|essential cookies only|only essential cookies|use essential cookies only|use only essential cookies|only use essential cookies
  strictly necessary only|only strictly necessary|strictly necessary cookies only|only strictly necessary cookies|required only|only required|required cookies only|only required cookies
  accept only necessary|accept necessary only|only accept necessary|accept only necessary cookies|accept necessary cookies only|only accept necessary cookies
  accept only essential|accept essential only|only accept essential|accept only essential cookies|accept essential cookies only|only accept essential cookies
  accept only strictly necessary|accept strictly necessary only|accept only strictly necessary cookies|accept strictly necessary cookies only
  accept only required|accept required only|accept only required cookies|accept required cookies only|only accept required cookies
  allow only necessary|allow necessary only|allow only necessary cookies|allow necessary cookies only|only allow necessary cookies
  allow only essential|allow essential only|allow only essential cookies|allow essential cookies only|only allow essential cookies

  nur notwendige|nur notwendige cookies|nur notwendige cookies verwenden|nur notwendige verwenden|nur erforderliche|nur erforderliche cookies|nur erforderliche cookies verwenden
  nur essenzielle|nur essenzielle cookies|nur essentielle|nur essentielle cookies|nur unbedingt notwendige cookies|nur unbedingt erforderliche cookies
  nur technisch notwendige|nur technisch notwendige cookies|nur technisch erforderliche|nur technisch erforderliche cookies
  nur notwendige akzeptieren|nur notwendige cookies akzeptieren|nur notwendige zulassen|nur notwendige cookies zulassen|nur notwendige erlauben|nur notwendige cookies erlauben
  nur erforderliche akzeptieren|nur erforderliche cookies akzeptieren|nur erforderliche zulassen|nur erforderliche cookies zulassen|nur erforderliche cookies erlauben
  nur essenzielle akzeptieren|nur essenzielle cookies akzeptieren|nur essentielle akzeptieren|nur essentielle cookies akzeptieren|nur essenzielle cookies zulassen
  nur technisch notwendige akzeptieren|nur technisch notwendige cookies akzeptieren|nur technisch notwendige cookies zulassen|nur technisch erforderliche cookies akzeptieren

  solo necessari|solo i necessari|solo cookie necessari|solo i cookie necessari|usa solo cookie necessari|usa solo i cookie necessari
  solo tecnici|solo cookie tecnici|solo i cookie tecnici|solo essenziali|solo cookie essenziali|solo i cookie essenziali
  accetta solo necessari|accetta solo i necessari|accetta solo cookie necessari|accetta solo i cookie necessari|accetta solo quelli necessari
  accetta solo tecnici|accetta solo i tecnici|accetta solo cookie tecnici|accetta solo i cookie tecnici|accetta solo essenziali|accetta solo cookie essenziali|accetta solo i cookie essenziali
  consenti solo necessari|consenti solo cookie necessari|consenti solo i cookie necessari

  solo necesarias|solo las necesarias|solo cookies necesarias|solo las cookies necesarias|usar solo cookies necesarias|usar solo las cookies necesarias
  solo esenciales|solo las esenciales|solo cookies esenciales|solo cookies tecnicas|solo las cookies tecnicas
  aceptar solo necesarias|aceptar solo las necesarias|aceptar solo cookies necesarias|aceptar solo las cookies necesarias|aceptar solo lo necesario
  aceptar unicamente las necesarias|aceptar unicamente las cookies necesarias|aceptar solo esenciales|aceptar solo las esenciales|aceptar solo cookies esenciales|aceptar solo las cookies esenciales
  permitir solo necesarias|permitir solo las necesarias|permitir solo cookies necesarias|permitir solo las cookies necesarias

  apenas necessarios|apenas os necessarios|apenas cookies necessarios|apenas os cookies necessarios|usar apenas cookies necessarios
  somente necessarios|somente os necessarios|somente cookies necessarios|somente os cookies necessarios
  apenas essenciais|apenas os essenciais|apenas cookies essenciais|apenas os cookies essenciais|somente essenciais|somente cookies essenciais
  aceitar apenas necessarios|aceitar apenas os necessarios|aceitar apenas cookies necessarios|aceitar apenas os cookies necessarios
  aceitar apenas essenciais|aceitar apenas os essenciais|aceitar apenas cookies essenciais|aceitar apenas os cookies essenciais
  aceitar somente necessarios|aceitar somente os necessarios|aceitar somente cookies necessarios|aceitar somente os cookies necessarios|aceitar somente essenciais|aceitar somente cookies essenciais
  permitir apenas necessarios|permitir apenas cookies necessarios|permitir apenas os cookies necessarios|permitir somente cookies necessarios
`);

/** Mentions of accepting, in the languages above and a few whose platforms are told by their markup. */
const ACCEPTS =
  /accept|akzept|akcept|accett|acept|aceit|zustimm|einverstanden|\bagree|\ballow|\benable|autoris|autoriz|activer|aktivier|erlaub|zulass|gestatt|permit|permett|acconsent|consiento|consentir|\bi consent|^consent$|^ok(ay)?\b|got it|understand|compris|d'accord|verstanden|ho capito|entendido|toestaan|akkoord|zgadzam|godkann|godkend|godta|tillat|tillad|souhlas/;

const WITHOUT_ACCEPTING = /\b(sans|without|ohne( zu)?|senza|sin|sem) (accept|agree|akzept|zustimm|accett|acept|aceit)\w*/g;

/** Mentions of paying or subscribing: the other half of a "pay or accept" wall. */
const PAYS =
  /abonn|\babos?\b|subscri|suscri|sottoscri|abbona|\bassin|\bpay|\bpaga|zahl|kauf|achet|\bbuy\b|\bpur\b|premium|ad[- ]?free|werbefrei|sans pub|senza pubblicita|sin publicidad|sin anuncios|sem anuncios/;
/** Looked for in the text as it is: plain() drops a € at the end. */
const PRICE = /(€|£|\$|\bchf|\beur)\s?\d|\d\s?(€|£|\$|chf\b|euros?\b|eur\b)/i;

const LONGEST_LABEL = 80;

/** Whether the whole label is a refusal the rules know. */
export const refuses = (label: string) => label.length <= LONGEST_LABEL && REFUSALS.has(plain(label));

/** Whether the whole label keeps to the necessary cookies. */
export const onlyNecessary = (label: string) => label.length <= LONGEST_LABEL && ONLY_NECESSARY.has(plain(label));

/** In a list of choices, "Refuse" may be about one of them only: there it has to say "all". */
const refusesAll = (label: string) => refuses(label) && /\b(all|tout|tous|rien|alle|alles|tutt[oi]|tod[oa]s?|tudo)\b/.test(plain(label));

/** Whether a button accepts, as the one next to a refusal does. */
const accepts = (label: string) => label.length <= LONGEST_LABEL && ACCEPTS.test(plain(label)) && !refuses(label) && !onlyNecessary(label);

/** Whether a button must be left alone, whatever its markup says: it accepts more than the necessary, or pays. */
export function mustNotClick(label: string) {
  const text = plain(label);
  if (!text) return true;
  return PAYS.test(text) || PRICE.test(label) || (ACCEPTS.test(text) && !REFUSALS.has(text) && !ONLY_NECESSARY.has(text));
}

/** Not "subscriber": the law's own words, which many banners quote, speak of "the subscriber or user" (l'abonné, l'abbonato…). */
const SELLS = /s'abonner|\babonnez|\babonnements?\b|\babonnieren|\babos?\b|\bsubscribe\b|\bsubscriptions?\b|\bsuscrib|\bsuscripcion|\babbonati\b|\babbonarsi|\babbonament|\bassine\b|\bassinar|\bassinatura/;

/** Whether a banner's text sells the refusal. */
export const sellsRefusal = (text: string) => PRICE.test(text) || SELLS.test(plain(text));

// ---- platforms --------------------------------------------------------------

export interface Platform {
  name: string;
  /** The element that holds everything it adds, in a shadow root or not, when that says more than the banner does. */
  host?: string;
  /** The banner; all of the host unless given. */
  banner?: string;
  /** Its refusal. Without one, or when it isn't there, a known refusal label anywhere in the banner. */
  refuse?: string;
  /** The way to the choices, for a banner that can't be refused in one click. */
  settings?: string;
  /** Where the choices show; the banner itself unless given. */
  panel?: string;
  panelRefuse?: string;
  /** The choices that can be switched off, and what saves them once they all are. */
  choices?: string;
  save?: string;
}

export const PLATFORMS: Platform[] = [
  {
    name: 'OneTrust',
    banner: '#onetrust-banner-sdk',
    refuse: '#onetrust-reject-all-handler',
    settings: '#onetrust-pc-btn-handler',
    panel: '#onetrust-pc-sdk',
    panelRefuse: '.ot-pc-refuse-all-handler',
    choices: 'input.category-switch-handler',
    save: '.save-preference-btn-handler',
  },
  { name: 'Cookiebot', banner: '#CybotCookiebotDialog', refuse: '#CybotCookiebotDialogBodyButtonDecline, #CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll' },
  {
    name: 'Didomi',
    banner: '#didomi-notice, .didomi-popup-notice',
    refuse: '#didomi-notice-disagree-button, .didomi-continue-without-agreeing',
    settings: '#didomi-notice-learn-more-button',
    panel: '.didomi-consent-popup-preferences',
    panelRefuse: '#btn-toggle-disagree',
  },
  {
    name: 'Usercentrics',
    host: '#usercentrics-root, #usercentrics-cmp-ui',
    banner: '[data-testid="uc-default-banner"], [data-testid="uc-default-wall"], [data-testid="uc-container"], #uc-main-dialog, .cmp-wrapper',
    refuse: '[data-testid="uc-deny-all-button"], #deny, [data-action-type="deny"]',
    settings: '[data-testid="uc-more-button"], [data-testid="uc-customize-button"], #more, [data-action-type="more"]',
    choices: 'button[role="switch"], input[type="checkbox"]',
    save: '[data-testid="uc-save-button"], #save, [data-action-type="save"]',
  },
  // Now InMobi's. Older versions, still about, have no ids on their buttons.
  {
    name: 'Quantcast',
    banner: '#qc-cmp2-container, .qc-cmp2-container, #qc-cmp2-ui',
    refuse: '#disagree-btn',
    settings: '#more-options-btn, .qc-cmp2-summary-buttons button[mode="secondary"]',
    panelRefuse: '#reject-all-btn',
    choices: '[role="switch"]',
    save: '#save-and-exit, .qc-cmp2-footer button[mode="primary"]',
  },
  {
    name: 'TrustArc',
    banner: '#truste-consent-track, #truste-consent-content, #consent_blackbar',
    refuse: '#truste-consent-required',
    settings: '#truste-show-consent',
    panel: '.trustarc_newcm_container',
    panelRefuse: '.rejectAll',
  },
  // TrustArc's newer dialog.
  { name: 'TrustArc', host: '.trustarc_newcm_container', refuse: '[data-button-key="decline_all"]' },
  {
    name: 'Sourcepoint',
    banner: '.message-container, [id^="sp_message_container"]',
    refuse: '.sp_choice_type_13, .sp_choice_type_REJECT_ALL',
    settings: '.sp_choice_type_12',
  },
  { name: 'Axeptio', host: '#axeptio_overlay', refuse: '#axeptio_btn_dismiss' },
  {
    name: 'Tarteaucitron',
    banner: '#tarteaucitronAlertBig',
    refuse: '#tarteaucitronAllDenied2',
    settings: '#tarteaucitronCloseAlert',
    panel: '#tarteaucitron',
    panelRefuse: '#tarteaucitronAllDenied',
  },
  {
    name: 'Complianz',
    banner: '.cmplz-cookiebanner',
    refuse: '.cmplz-deny',
    settings: '.cmplz-view-preferences',
    choices: 'input.cmplz-consent-checkbox',
    save: '.cmplz-save-preferences',
  },
  {
    name: 'CookieYes',
    banner: '.cky-consent-container, #cookie-law-info-bar',
    refuse: '.cky-btn-reject, #cookie_action_close_header_reject, #wt-cli-reject-btn',
    settings: '.cky-btn-customize',
    panel: '.cky-modal, .cky-preference-center',
    panelRefuse: '.cky-btn-reject',
    choices: '.cky-switch input',
    save: '.cky-btn-preferences',
  },
  {
    name: 'Iubenda',
    banner: '#iubenda-cs-banner',
    refuse: '.iubenda-cs-reject-btn',
    settings: '.iubenda-cs-customize-btn',
    panel: '#iubenda-iframe',
    panelRefuse: '.purposes-btn-reject',
    choices: 'input[type="checkbox"]',
    save: '#iubFooterBtn',
  },
  // Iubenda's newer banner, made of web components.
  { name: 'Iubenda', host: 'tb-banner-wrapper', refuse: '.reject-button' },
  {
    name: 'Osano',
    banner: '.osano-cm-dialog',
    refuse: '.osano-cm-denyAll, .osano-cm-deny',
    settings: '.osano-cm-manage, .osano-cm-customize',
    panel: '.osano-cm-info, .osano-cm-dialog',
    panelRefuse: '.osano-cm-denyAll, .osano-cm-deny',
    choices: 'input.osano-cm-toggle__input',
    save: '.osano-cm-save',
  },
  // The dialog on Google's own pages, and the page google.com and youtube.com send you to first.
  { name: 'Google', banner: '#CXQnmb, ytd-consent-bump-v2-lightbox', refuse: '#W0wltc' },
];

/** Choices opened in a frame of their own, by the banner's settings button. */
export const PANEL_FRAMES: Platform[] = [
  {
    name: 'Sourcepoint',
    banner: '.sp_choice_type_SAVE_AND_EXIT, .sp_choice_type_REJECT_ALL',
    panel: 'body',
    panelRefuse: '.sp_choice_type_REJECT_ALL',
    choices: '[role="switch"], input[type="checkbox"]',
    save: '.sp_choice_type_SAVE_AND_EXIT',
  },
  { name: 'TrustArc', banner: '.pdynamicbutton', panel: 'body', panelRefuse: '.rejectAll, .required' },
];

// ---- finding the button -----------------------------------------------------

/** What the rules ask of the page they run in. */
export interface Page {
  document: Document;
  /** An iframe's page, or a site's own consent page: the whole page can be the banner. */
  whole: boolean;
  /** Whether the element shows: a banner answered earlier often stays in the page, hidden. */
  visible(el: Element): boolean;
  /** Whether the element lies over the page (a dialog, or a fixed or sticky box). */
  overlay(el: Element): boolean;
  shadowRoot(el: Element): ShadowRoot | null;
}

export interface Found {
  /** The button to click: the refusal, or the way to the choices when `platform` has more to do. */
  button: HTMLElement;
  step: 'refuse' | 'settings';
  platform?: Platform;
}

const BUTTONS = 'button, a, [role="button"], input[type="button"], input[type="submit"]';
/** Places a site's own banner may have a shadow root, besides web components. */
const HOSTS = 'body > *, [id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [id*="gdpr" i], [id*="cmp" i]';
const NAMED = /cookie|consent|gdpr|rgpd|dsgvo|ccpa|\bcmp\b|tracking|privacy/i;
const COOKIES = /\bcookies?\b|\btraceurs?\b/;
/** What a banner says next to "cookies", and a page about biscuits doesn't. */
const PURPOSE = /consent|einwillig|privacy|confidential|datenschutz|privacidad|partner|partenaire|parceir|socios|terze parti|third.part|personali|persoenlich|audience|analy|statisti|statist|publicit|publicidad|advert|werbung|marketing|preferen|traff?ic|trafi[ck]|mesure|measure/;
/** A longer text is a page, not a banner. */
const LONGEST = 8000;

const webComponents = (root: ParentNode) => [...root.querySelectorAll('*')].filter((el) => el.tagName.includes('-'));

/** An element (or root) with the shadow roots in it: its own, and those of the web components inside. */
function within(page: Page, root: ParentNode): ParentNode[] {
  const own = 'tagName' in root ? page.shadowRoot(root as Element) : null;
  const inside = webComponents(root).map((el) => page.shadowRoot(el));
  return [root, ...[own, ...inside].flatMap((shadow) => (shadow ? within(page, shadow) : []))];
}
/** Its words, without the styles and scripts banners carry along. */
const textOf = (root: ParentNode) => [...root.querySelectorAll('style, script')].reduce((text, code) => text.replace(code.textContent ?? '', ' '), root.textContent ?? '');
const deepText = (page: Page, root: ParentNode) => within(page, root).map(textOf).join(' ');
const deepAll = (page: Page, root: ParentNode, selector: string) => within(page, root).flatMap((part) => [...part.querySelectorAll(selector)]);

/** What a button says: its text, or what stands in for it. */
export function labelOf(el: Element) {
  const text = (el.textContent ?? '').trim();
  return text || el.getAttribute('aria-label') || (el as HTMLInputElement).value || el.getAttribute('value') || el.getAttribute('title') || '';
}

/** A button the rules may click: it shows, it isn't greyed out, and nothing it says forbids it. */
function clickable(page: Page, el: Element) {
  const label = labelOf(el);
  if (label.length > LONGEST_LABEL || mustNotClick(label)) return false;
  // A label for screen readers can say more than the text does ("Continue without accepting: refuse and close").
  const words = plain(label);
  let aria = plain(el.getAttribute('aria-label') ?? '');
  if (aria.startsWith(words)) aria = aria.slice(words.length);
  if (plain(aria) && mustNotClick(aria.replace(WITHOUT_ACCEPTING, 'refuse'))) return false;
  return !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true' && page.visible(el);
}

/** A link that would leave the page, unlike the "links" banners use as buttons. */
function leaves(el: Element) {
  const href = el.tagName === 'A' ? el.getAttribute('href') : null;
  return !!href && !/^(#|javascript:)/i.test(href);
}

const parentOf = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;

function firstClickable(page: Page, root: ParentNode, selector: string | undefined) {
  return selector ? deepAll(page, root, selector).find((el) => clickable(page, el)) : undefined;
}

/** A button in `root` whose whole label is known: a refusal, unless told otherwise. */
const refusalIn = (page: Page, root: ParentNode, known = refuses) => deepAll(page, root, BUTTONS).find((el) => known(labelOf(el)) && clickable(page, el) && !leaves(el));

/** Where a platform's elements are: the page, or its host's shadow root. */
function rootsOf(page: Page, platform: Platform): ParentNode[] {
  if (!platform.host) return [page.document];
  // Some versions of a platform use a shadow root and some don't.
  return [...page.document.querySelectorAll(platform.host)].map((host) => page.shadowRoot(host) ?? host);
}

/** Whether a button in it sells something. */
const buttonsPay = (page: Page, root: ParentNode) => deepAll(page, root, BUTTONS).some((el) => PAYS.test(plain(labelOf(el).slice(0, LONGEST_LABEL))));

/** Whether something with buttons shows: a box of no size of its own may hold a dialog that lies over the page. */
const shows = (page: Page, root: ParentNode) => ('tagName' in root && page.visible(root as Element)) || deepAll(page, root, BUTTONS).some((el) => page.visible(el));

/** The platform whose banner shows, and that banner. */
function platformBanner(page: Page, platforms: Platform[]): { platform: Platform; banner: ParentNode } | undefined {
  for (const platform of platforms) {
    for (const root of rootsOf(page, platform)) {
      const banner = platform.banner ? [...root.querySelectorAll(platform.banner)].find((el) => shows(page, el)) : shows(page, root) && root;
      if (banner) return { platform, banner };
    }
  }
  return undefined;
}

/** The banner around a refusal, if what surrounds it is clearly a cookie banner. */
function bannerAround(page: Page, button: Element): Element | undefined {
  let marked = false;
  for (let el = parentOf(button); el; el = parentOf(el)) {
    const top = el.tagName === 'BODY' || el.tagName === 'HTML';
    if (top && !page.whole) return undefined;
    if (textOf(el).length > LONGEST) return undefined;
    marked ||= top || page.overlay(el) || NAMED.test(`${el.id} ${el.getAttribute('class') ?? ''} ${el.getAttribute('aria-label') ?? ''}`);
    if (!marked) continue;
    const words = plain(deepText(page, el));
    if (!COOKIES.test(words) || !PURPOSE.test(words)) continue;
    // A refusal answers something: the button that accepts is next to it, a web component at times.
    const others = within(page, el).flatMap((part) => [...part.querySelectorAll(BUTTONS), ...webComponents(part)]);
    if (others.some((other) => accepts(labelOf(other)) && page.visible(other))) return el;
  }
  return undefined;
}

/** The button that answers the cookie banner on this page, if it has one the rules can refuse. */
export function findBanner(page: Page): Found | undefined {
  const known = platformBanner(page, PLATFORMS);
  if (known) {
    const { platform, banner } = known;
    if (sellsRefusal(deepText(page, banner)) || buttonsPay(page, banner)) return undefined;
    const own = firstClickable(page, banner, platform.refuse);
    const refusal = own && !onlyNecessary(labelOf(own)) ? own : (refusalIn(page, banner) ?? own ?? refusalIn(page, banner, onlyNecessary));
    if (refusal) return { button: refusal as HTMLElement, step: 'refuse', platform };
    const settings = firstClickable(page, banner, platform.settings);
    return settings && !leaves(settings) ? { button: settings as HTMLElement, step: 'settings', platform } : undefined;
  }
  const hosts = new Set([...page.document.querySelectorAll(HOSTS), ...webComponents(page.document)]);
  const shadows = [...hosts].map((host) => page.shadowRoot(host)).filter((root) => !!root);
  const buttons = [page.document, ...shadows.flatMap((shadow) => within(page, shadow))].flatMap((root) => [...root.querySelectorAll(BUTTONS)]);
  // Plain refusals first; "only necessary" where there is none.
  for (const known of [refuses, onlyNecessary]) {
    for (const button of buttons) {
      if (!known(labelOf(button)) || leaves(button) || !clickable(page, button)) continue;
      const banner = bannerAround(page, button);
      if (banner && !sellsRefusal(deepText(page, banner)) && !buttonsPay(page, banner)) return { button: button as HTMLElement, step: 'refuse' };
    }
  }
  return undefined;
}

/** The platform whose choices fill this frame, opened by its banner's settings button. */
export const findPanelFrame = (page: Page) => (page.whole ? platformBanner(page, PANEL_FRAMES)?.platform : undefined);

const isOn = (choice: Element) => (choice.getAttribute('role') === 'switch' && choice.tagName !== 'INPUT' ? choice.getAttribute('aria-checked') === 'true' : (choice as HTMLInputElement).checked);
const locked = (choice: Element) => !!(choice as HTMLInputElement).disabled || choice.getAttribute('aria-disabled') === 'true';

/**
 * What to click in a platform's choices: its "reject all", or else each choice still on and then,
 * with every one of them off, the button that saves. Undefined when the choices aren't there
 * (yet), or can't be seen to be off. `refused`: "reject all" was clicked, and may still need saving.
 */
export function nextInPanel(page: Page, platform: Platform, refused = false): { button: HTMLElement; last: boolean } | undefined {
  for (const root of rootsOf(page, platform)) {
    for (const panel of root.querySelectorAll(platform.panel ?? platform.banner ?? '*')) {
      // What it costs was settled on the banner; partners listed here can have any name.
      if (!shows(page, panel)) continue;
      const refusal = refused ? undefined : (firstClickable(page, panel, platform.panelRefuse) ?? refusalIn(page, panel, refusesAll) ?? refusalIn(page, panel, onlyNecessary));
      if (refusal) return { button: refusal as HTMLElement, last: true };
      if (!platform.choices) continue;
      const choices = [...panel.querySelectorAll(platform.choices)].filter((choice) => !locked(choice));
      const save = firstClickable(page, panel, platform.save);
      // After "reject all", choices folded out of sight are off; before it, unseen isn't off.
      if (!save || (!choices.length && !refused)) continue;
      const on = choices.find(isOn);
      return { button: (on ?? save) as HTMLElement, last: !on };
    }
  }
  return undefined;
}
