/** Cookie banners: only refusals are clicked, platforms are told by their markup, and doubt leaves the banner alone. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findBanner, findPanelFrame, mustNotClick, nextInPanel, onlyNecessary, PLATFORMS, refuses, sellsRefusal, type Page } from '../lib/cookieBanner.ts';
import { CookieAnswers } from '../lib/cookieAnswers.ts';
import { El, parsePage } from './miniDom.ts';

/** The page as the content script describes it: `hidden` hides, and role="dialog" or class "fixed" lies over the page. */
function pageOf(html: string, whole = false) {
  const document = parsePage(html);
  const page = {
    document,
    whole,
    visible: (el: El) => el.shown && el.getAttribute('class') !== 'flat',
    overlay: (el: El) => el.getAttribute('role') === 'dialog' || /\bfixed\b/.test(el.getAttribute('class') ?? ''),
    shadowRoot: (el: El) => el.shadow,
  };
  return page as unknown as Page & { document: ReturnType<typeof parsePage> };
}

const found = (html: string, whole = false) => {
  const banner = findBanner(pageOf(html, whole));
  return banner && { platform: banner.platform?.name, step: banner.step, label: (banner.button as unknown as El).textContent.trim() };
};

const TEXT = 'We and our partners use cookies to measure our audience.';

/** A banner of the site's own, over the page unless told otherwise. */
const own = (inside: string, around = 'class="fixed bottom"') => `<main><p>News</p></main><div ${around}>${inside}</div>`;
const pair = '<button>Tout refuser</button><button>Tout accepter</button>';

// ---- labels -----------------------------------------------------------------

test('refusals in six languages are known, however they are typed', () => {
  for (const label of [
    'Tout refuser', 'TOUT REFUSER', '  Continuer sans accepter → ', 'Continuer\n sans  accepter', 'Rejeter tout',
    'Reject all', 'Decline', 'Reject non-essential cookies', 'Continue without accepting', '× Reject All',
    // Unmistakable, though they mention accepting: only as whole labels.
    'Je n’accepte rien', 'I do not accept', 'Nicht akzeptieren', 'Non accetto', 'No acepto', 'Não aceito',
    'Alle ablehnen', 'Ablehnen und schließen', 'Weiter ohne Einwilligung',
    'Rifiuta tutto', 'Continua senza accettare', 'Rechazar todas', 'Continuar sin aceptar', 'Rejeitar tudo', 'Continuar sem aceitar', 'Rejeitar cookies não essenciais',
  ]) {
    assert.equal(refuses(label), true, label);
    assert.equal(mustNotClick(label), false, label);
  }
});

test('a label that accepts, or pays, is never clicked', () => {
  for (const label of [
    'Tout accepter', 'Accepter', 'Accepter et fermer', 'Accepter et continuer gratuitement', 'J’accepte', 'OK', "D'accord", 'J’ai compris', 'Tout autoriser', 'Tout activer',
    'Accept all', 'Accept all cookies', 'I agree', 'Agree and close', 'Allow all', 'Allow selection', 'Got it', 'I consent', 'Consent', 'Okay', 'Enable all',
    'Alle akzeptieren', 'Akzeptieren und weiter', 'Zustimmen', 'Einverstanden', 'Alle Cookies zulassen', 'Auswahl erlauben', 'Verstanden',
    'Accetta tutto', 'Accetto', 'Acconsento', 'Ho capito', 'Aceptar todo', 'Permitir todas', 'Entendido', 'Aceitar todos', 'Permitir tudo',
    'Alles accepteren', 'Godkänn alla', 'Zaakceptuj wszystkie',
    // Not even a refusal in the same breath.
    'Accepter ou refuser', 'Accept or reject', 'Refuser et s’abonner', 'S’abonner pour refuser', 'Refuser pour 2 €', 'Reject and subscribe', 'Reject and pay', 'Ablehnen und Abo abschließen',
    'Rifiuta e abbonati', 'Rechazar y suscribirse', 'Rejeitar e assinar', 'Pur-Abo', 'Subscribe now', 'Refuse for €3.99 a month', 'Jetzt kaufen', 'Go ad-free', 'Sans publicité pour 1,99€',
    // More than the necessary, however it is put.
    'Accept necessary and analytics cookies', 'Accept only necessary and functional cookies', 'Accept selected cookies', 'Accept necessary cookies and continue', 'Accept recommended only',
    'Accepter uniquement les cookies nécessaires et statistiques', 'Accepter uniquement la sélection', 'Nur notwendige und Statistik akzeptieren', 'Nur ausgewählte akzeptieren', 'Accetta solo i selezionati', 'Aceptar solo las seleccionadas', 'Aceitar apenas os selecionados',
    // And never when it costs.
    'Accept only necessary cookies for €2', 'Accepter uniquement les cookies nécessaires et s’abonner',
    '', ' × ',
  ]) {
    assert.equal(mustNotClick(label), true, label);
    assert.equal(refuses(label), false, label);
  }
});

test('"only the necessary" is known in six languages, and is not a plain refusal', () => {
  for (const label of [
    'Uniquement les cookies nécessaires', 'Accepter uniquement les nécessaires', 'Accepter uniquement les cookies essentiels', 'N’accepter que les cookies nécessaires',
    'Only necessary cookies', 'Necessary cookies only', 'Accept only essential cookies', 'Allow necessary cookies only',
    'Nur notwendige', 'Nur notwendige Cookies akzeptieren', 'Nur erforderliche zulassen', 'Nur essenzielle Cookies akzeptieren',
    'Solo necessari', 'Accetta solo i cookie necessari', 'Sólo necesarias', 'Aceptar solo las cookies necesarias', 'Apenas necessários', 'Aceitar apenas os cookies necessários',
  ]) {
    assert.equal(onlyNecessary(label), true, label);
    assert.equal(refuses(label), false, label);
    assert.equal(mustNotClick(label), false, label);
  }
  for (const label of ['Necessary', 'Necessary cookies', 'Learn about necessary cookies only', 'Accept necessary and analytics cookies', 'Notwendige Cookies', 'Cookies nécessaires']) assert.equal(onlyNecessary(label), false, label);
});

test('only the whole label counts as a refusal', () => {
  for (const label of ['Comment tout refuser ?', 'Reject all applications', 'Decline the invitation', 'Paramétrer', 'Manage options', 'Fermer', 'Close', 'No thanks', 'Non merci', 'Refuser le paiement']) {
    assert.equal(refuses(label), false, label);
  }
});

test('a text that sells the refusal is told apart', () => {
  assert.equal(sellsRefusal('Acceptez les cookies ou abonnez-vous pour 2,99 € par mois.'), true);
  assert.equal(sellsRefusal('Mit Werbung weiterlesen, oder das Pur-Abo für 4,99 € im Monat.'), true);
  assert.equal(sellsRefusal('Accept cookies or subscribe to read without ads.'), true);
  assert.equal(sellsRefusal('Avec votre accord, nos 412 partenaires et nous utilisons des cookies.'), false);
  assert.equal(sellsRefusal(TEXT), false);
  // What the law calls you, quoted by every Complianz banner.
  for (const text of [
    'a specific service explicitly requested by the subscriber or user',
    'un service spécifique explicitement demandé par l’abonné ou l’internaute',
    'eines bestimmten Dienstes, der vom Teilnehmer oder Abonnenten ausdrücklich gewünscht wird',
    'un servizio specifico esplicitamente richiesto dall’abbonato o dall’utente',
    'un servicio específico explícitamente solicitado por el abonado o usuario',
    'um determinado serviço expressamente solicitado pelo assinante ou utilizador',
  ]) {
    assert.equal(sellsRefusal(text), false, text);
  }
});

// ---- platforms --------------------------------------------------------------

/** Each platform's first layer, with its own markup: [name, html, the button's text]. */
const BANNERS: Array<[string, string, string]> = [
  ['OneTrust', `<div id="onetrust-banner-sdk" role="dialog"><p>${TEXT}</p><button id="onetrust-pc-btn-handler">Settings</button><button id="onetrust-reject-all-handler">Reject Optional</button><button id="onetrust-accept-btn-handler">Accept All</button></div>`, 'Reject Optional'],
  ['Cookiebot', `<div id="CybotCookiebotDialog"><p>${TEXT}</p><button id="CybotCookiebotDialogBodyButtonDecline">Use necessary cookies only</button><button id="CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll">Allow all cookies</button></div>`, 'Use necessary cookies only'],
  ['Didomi', `<div id="didomi-host"><div id="didomi-notice"><span class="didomi-continue-without-agreeing" role="button">Continuer sans accepter →</span><p>${TEXT}</p><button id="didomi-notice-learn-more-button">Paramétrer</button><button id="didomi-notice-agree-button">Accepter &amp; Fermer</button></div></div>`, 'Continuer sans accepter →'],
  ['Usercentrics', `<div id="usercentrics-root"><template shadowrootmode="open"><div data-testid="uc-default-banner"><p>${TEXT}</p><button data-testid="uc-more-button">Mehr</button><button data-testid="uc-deny-all-button">Verweigern</button><button data-testid="uc-accept-all-button">Alle akzeptieren</button></div></template></div>`, 'Verweigern'],
  ['Quantcast', `<div id="qc-cmp2-container"><p>${TEXT}</p><button mode="secondary" id="more-options-btn">MORE OPTIONS</button><button mode="secondary" id="disagree-btn">DISAGREE</button><button mode="primary" id="accept-btn">AGREE</button></div>`, 'DISAGREE'],
  ['TrustArc', `<div id="truste-consent-track"><div id="truste-consent-content"><p>${TEXT}</p><button id="truste-show-consent">Manage</button><button id="truste-consent-required">Required only</button><button id="truste-consent-button">Agree and proceed</button></div></div>`, 'Required only'],
  ['Axeptio', `<div id="axeptio_overlay"><template shadowrootmode="open"><div class="Widget__Desktop"><p>${TEXT}</p><button id="axeptio_btn_dismiss">Non merci</button><button id="axeptio_btn_configure">Je choisis</button><button id="axeptio_btn_acceptAll">OK pour moi</button></div></template></div>`, 'Non merci'],
  ['Tarteaucitron', `<div id="tarteaucitronRoot"><div id="tarteaucitronAlertBig"><span>${TEXT}</span><button id="tarteaucitronPersonalize2">OK, tout accepter</button><button id="tarteaucitronAllDenied2">Interdire tous les cookies</button><button id="tarteaucitronCloseAlert">Personnaliser</button></div></div>`, 'Interdire tous les cookies'],
  ['Complianz', `<div id="cmplz-cookiebanner-container"><div class="cmplz-cookiebanner cmplz-show"><p>${TEXT}</p><button class="cmplz-btn cmplz-accept">Accepter</button><button class="cmplz-btn cmplz-deny">Refuser</button></div></div>`, 'Refuser'],
  ['CookieYes', `<div class="cky-consent-container"><p>${TEXT}</p><button class="cky-btn cky-btn-customize">Customise</button><button class="cky-btn cky-btn-reject">Reject All</button><button class="cky-btn cky-btn-accept">Accept All</button></div>`, 'Reject All'],
  ['Iubenda', `<div id="iubenda-cs-banner" role="dialog"><p>${TEXT}</p><button class="iubenda-cs-customize-btn">Personalizza</button><button class="iubenda-cs-reject-btn iubenda-cs-btn-primary">Rifiuta</button><button class="iubenda-cs-accept-btn iubenda-cs-btn-primary">Accetta</button></div>`, 'Rifiuta'],
  ['Osano', `<div class="osano-cm-window"><div class="osano-cm-dialog" role="dialog"><p>${TEXT}</p><button class="osano-cm-denyAll">Reject Non-Essential</button><button class="osano-cm-accept-all">Accept All</button></div></div>`, 'Reject Non-Essential'],
  ['Google', `<div id="CXQnmb" role="dialog"><p>${TEXT}</p><button id="W0wltc">Tout refuser</button><button id="L2AGLb">Tout accepter</button></div>`, 'Tout refuser'],
];

for (const [name, html, label] of BANNERS) {
  test(`${name}: refused in one click`, () => assert.deepEqual(found(`<main>Page</main>${html}`), { platform: name, step: 'refuse', label }));
}

test("Iubenda's web components, one shadow root inside another", () => {
  const button = (kind: string, label: string) => `<tb-action-button><template shadowrootmode="open"><button class="action-button ${kind}-button">${label}</button></template></tb-action-button>`;
  const banner = (text: string) => `<tb-banner-wrapper><template shadowrootmode="open"><tb-banner-content><template shadowrootmode="open"><p>${text}</p></template></tb-banner-content><tb-banner-footer><template shadowrootmode="open">${button('reject', 'Refuser')}${button('accept', 'Accepter')}</template></tb-banner-footer></template></tb-banner-wrapper>`;
  assert.deepEqual(found(banner(TEXT)), { platform: 'Iubenda', step: 'refuse', label: 'Refuser' });
  assert.equal(found(banner(`${TEXT} Ou abonnez-vous.`)), undefined);
  // The same, from a platform the rules don't know.
  const other = banner(TEXT).replaceAll('tb-banner-wrapper', 'my-consent').replace('<my-consent>', '<my-consent class="fixed">');
  assert.deepEqual(found(other), { platform: undefined, step: 'refuse', label: 'Refuser' });
});

test("TrustArc's newer dialog, in a shadow root", () => {
  const dialog = `<div class="trustarc_newcm_container truste_popframe"><template shadowrootmode="open"><p>${TEXT}</p><a data-button-key="accept_all" href="#" role="button">Tout accepter</a><a data-button-key="decline_all" href="#" role="button">Refuser tout</a></template></div>`;
  assert.deepEqual(found(dialog), { platform: 'TrustArc', step: 'refuse', label: 'Refuser tout' });
});

test('Sourcepoint: refused in its frame, not from the page around it', () => {
  const message = `<div class="message-container"><div class="message type-modal"><p>${TEXT}</p><button class="message-button sp_choice_type_12">Options</button><button class="message-button sp_choice_type_13">Reject all</button><button class="message-button sp_choice_type_11">Accept all</button></div></div>`;
  assert.deepEqual(found(message, true), { platform: 'Sourcepoint', step: 'refuse', label: 'Reject all' });
  assert.equal(found('<div id="sp_message_container_123"><iframe id="sp_message_iframe_123"></iframe></div>'), undefined);
});

test('every platform the settings promise has a fixture', () => {
  assert.deepEqual(PLATFORMS.map((p) => p.name).filter((name) => name !== 'Sourcepoint').sort(), ['Iubenda', 'TrustArc', ...BANNERS.map(([name]) => name)].sort());
});

test('a banner in a box of no size of its own still shows', () => {
  const box = (hidden: string) => `<div id="qc-cmp2-container" class="flat"><div role="dialog" ${hidden}><p>${TEXT}</p><button id="more-options-btn">MORE OPTIONS</button><button id="accept-btn">AGREE</button></div></div>`;
  assert.equal(found(box(''))?.label, 'MORE OPTIONS');
  assert.equal(found(box('hidden')), undefined);
});

test('styles in a banner are not its words', () => {
  const css = '.price::before { content: subscribe; width: $1 } '.repeat(200);
  assert.equal(found(own(`<style>${css}</style><p>${TEXT}</p>${pair}`))?.label, 'Tout refuser');
  assert.equal(found(`<div id="qc-cmp2-container"><style>${css}</style><p>${TEXT}</p><button id="more-options-btn">MORE OPTIONS</button></div>`)?.label, 'MORE OPTIONS');
});

test('a platform banner answered earlier, still in the page but hidden, is left alone', () => {
  for (const [name, html] of BANNERS) assert.equal(found(`<div hidden>${html}</div>`), undefined, name);
});

test("a platform's refuse button that says it accepts isn't clicked", () => {
  const banner = (label: string) => `<div id="onetrust-banner-sdk"><p>${TEXT}</p><button id="onetrust-reject-all-handler">${label}</button><button id="onetrust-accept-btn-handler">Accept All</button></div>`;
  assert.equal(found(banner('Accept only necessary and functional')), undefined);
  assert.equal(found(banner('Subscribe instead')), undefined);
  assert.equal(found(banner('')), undefined);
  assert.equal(found(banner('Reject')) !== undefined, true);
});

test('a platform banner that sells the refusal is left alone', () => {
  assert.equal(found(`<div id="didomi-notice"><p>${TEXT} Ou abonnez-vous pour 2 € par mois.</p><button id="didomi-notice-disagree-button">Refuser</button><button id="didomi-notice-agree-button">Accepter</button></div>`), undefined);
  assert.equal(found(`<div id="didomi-notice"><p>${TEXT}</p><button id="didomi-notice-disagree-button">Refuser</button><button>S’abonner</button></div>`), undefined);
});

test('a banner that can only be accepted stays on screen', () => {
  assert.equal(found(`<div id="CybotCookiebotDialog"><p>${TEXT}</p><button id="CybotCookiebotDialogBodyLevelButtonAccept">OK</button></div>`), undefined);
  assert.equal(found(`<div class="cky-consent-container"><p>${TEXT}</p><button class="cky-btn-accept">Accept All</button></div>`), undefined);
  assert.equal(found(`<div class="cookie-banner fixed"><p>${TEXT}</p><button>Accept</button><a href="/cookies">Learn more</a></div>`), undefined);
});

// ---- two steps --------------------------------------------------------------

const platform = (name: string) => PLATFORMS.find((p) => p.name === name)!;
const next = (html: string, name: string) => {
  const step = nextInPanel(pageOf(html), platform(name));
  return step && { button: (step.button as unknown as El).id || (step.button as unknown as El).textContent, last: step.last };
};

test('without a refusal, the banner goes to its choices', () => {
  const html = `<div id="onetrust-banner-sdk"><p>${TEXT}</p><button id="onetrust-pc-btn-handler">Cookies Settings</button><button id="onetrust-accept-btn-handler">Accept All</button></div>`;
  assert.deepEqual(found(html), { platform: 'OneTrust', step: 'settings', label: 'Cookies Settings' });
});

test('in the choices, "reject all" comes first', () => {
  const html = `<div id="onetrust-pc-sdk"><input id="a" class="category-switch-handler" type="checkbox" checked><button id="allow" class="ot-pc-accept-all-handler">Allow All</button><button id="none" class="ot-pc-refuse-all-handler">Reject All</button><button id="save" class="save-preference-btn-handler">Confirm My Choices</button></div>`;
  assert.deepEqual(next(html, 'OneTrust'), { button: 'none', last: true });
});

test('a "reject all" that leaves the choices open is saved, unless something is still on', () => {
  const panel = (on: string) => pageOf(`<div id="iubenda-iframe"><button class="purposes-btn-reject">Reject all</button><button class="purposes-btn-accept">Accept all</button><input type="checkbox" ${on}><button id="iubFooterBtn">Save and continue</button></div>`);
  const step = (on: string, refused: boolean) => (nextInPanel(panel(on), platform('Iubenda'), refused)?.button as unknown as El | undefined)?.textContent;
  assert.equal(step('checked', false), 'Reject all');
  assert.equal(step('', true), 'Save and continue');
  assert.equal(nextInPanel(panel('checked'), platform('Iubenda'), true)?.last, false);
});

test("TrustArc's choices open in a shadow root of their own", () => {
  const html = `<div id="truste-consent-track"><button id="truste-show-consent">Cookie Preferences</button></div><div class="trustarc_newcm_container flat"><template shadowrootmode="open"><a href="#">PayPartner Ads</a><button class="saveAndExit">Confirm My Choices</button><button class="rejectAll">Accept Only Necessary</button><button class="acceptAll">Accept All and Continue</button></template></div>`;
  assert.deepEqual(next(html, 'TrustArc'), { button: 'Accept Only Necessary', last: true });
});

test('Quantcast: an older version, without ids', () => {
  const html = `<div id="qc-cmp2-container"><p>${TEXT}</p><div class="qc-cmp2-summary-buttons"><button mode="secondary">MORE OPTIONS</button><button mode="primary">AGREE</button></div></div>`;
  assert.deepEqual(found(html), { platform: 'Quantcast', step: 'settings', label: 'MORE OPTIONS' });
  // Some sites hold its dialog in a box of their own.
  assert.equal(found(html.replace('qc-cmp2-container', 'qc-cmp2-ui'))?.platform, 'Quantcast');
  assert.deepEqual(found(html.replace('MORE OPTIONS', 'DISAGREE')), { platform: 'Quantcast', step: 'refuse', label: 'DISAGREE' });
});

test('Quantcast: "reject all" in its options is then saved', () => {
  const options = (on: boolean) => `<div id="qc-cmp2-container"><button id="reject-all-btn">REJECT ALL</button><button id="accept-all-btn">ACCEPT ALL</button><button role="switch" aria-checked="${on}">Ads</button><button id="save-and-exit">SAVE &amp; EXIT</button></div>`;
  assert.deepEqual(next(options(true), 'Quantcast'), { button: 'reject-all-btn', last: true });
  assert.equal((nextInPanel(pageOf(options(false)), platform('Quantcast'), true)?.button as unknown as El).id, 'save-and-exit');
  assert.equal(nextInPanel(pageOf(options(true)), platform('Quantcast'), true)?.last, false);
  // Its groups fold their switches away: "reject all" is known to have turned them off, nothing else is.
  const folded = options(false).replace(/<button role="switch".*?<\/button>/, '<p>OFF</p>');
  assert.equal((nextInPanel(pageOf(folded), platform('Quantcast'), true)?.button as unknown as El).id, 'save-and-exit');
  assert.equal(nextInPanel(pageOf(folded.replace('REJECT ALL', 'ACCEPT NONE')), platform('Quantcast')), undefined);
});

test('in the choices, "refuse" may be about one of them only', () => {
  assert.equal(next('<div class="didomi-consent-popup-preferences"><span>Marketing</span><button>Refuser</button><button>Accepter</button></div>', 'Didomi'), undefined);
  assert.deepEqual(next('<div class="didomi-consent-popup-preferences"><button>Refuser tout</button><button>Accepter tout</button></div>', 'Didomi'), { button: 'Refuser tout', last: true });
});

test('otherwise every choice is switched off before saving', () => {
  const panel = (on: string) => `<div id="onetrust-pc-sdk"><input id="needed" class="category-switch-handler" type="checkbox" checked disabled><input id="ads" class="category-switch-handler" type="checkbox" ${on}><button id="save" class="save-preference-btn-handler">Confirm My Choices</button></div>`;
  assert.deepEqual(next(panel('checked'), 'OneTrust'), { button: 'ads', last: false });
  assert.deepEqual(next(panel(''), 'OneTrust'), { button: 'save', last: true });
});

test('choices the rules cannot see to be off are not saved', () => {
  assert.equal(next('<div id="onetrust-pc-sdk"><button id="save" class="save-preference-btn-handler">Confirm My Choices</button></div>', 'OneTrust'), undefined);
  assert.equal(next('<div id="onetrust-pc-sdk"><input class="category-switch-handler" type="checkbox"><button class="save-preference-btn-handler">Accept selection</button></div>', 'OneTrust'), undefined);
  assert.equal(next('<div id="onetrust-pc-sdk" hidden><input class="category-switch-handler" type="checkbox"><button class="save-preference-btn-handler">Confirm</button></div>', 'OneTrust'), undefined);
});

test('choices in a frame of their own are only known inside a frame', () => {
  const html = '<div class="pm-main"><button role="switch" aria-checked="true">Ads</button><button class="sp_choice_type_ACCEPT_ALL">Accept all</button><button class="sp_choice_type_SAVE_AND_EXIT">Save &amp; Exit</button></div>';
  assert.equal(findPanelFrame(pageOf(html)), undefined);
  const page = pageOf(html, true);
  const frame = findPanelFrame(page);
  assert.equal(frame?.name, 'Sourcepoint');
  assert.equal(nextInPanel(page, frame!)?.last, false);
  page.document.querySelector('[role="switch"]')!.attributes['aria-checked'] = 'false';
  assert.equal((nextInPanel(page, frame!)?.button as unknown as El).textContent, 'Save & Exit');
});

// ---- banners of the site's own ----------------------------------------------

test('an unknown banner is refused by its label', () => {
  const refused = { platform: undefined, step: 'refuse', label: 'Tout refuser' };
  assert.deepEqual(found(own(`<p>Nous utilisons des cookies pour mesurer notre audience.</p>${pair}`)), refused);
  assert.deepEqual(found(own(`<p>${TEXT}</p>${pair}`, 'id="cookie-notice"')), refused);
  assert.deepEqual(found(own(`<p>${TEXT}</p>${pair}`, 'role="dialog"')), refused);
  assert.deepEqual(found(own(`<p>${TEXT}</p><a href="#">Tout refuser</a><a href="#">Accepter</a>`)), refused);
});

test('"only the necessary" is clicked where there is no plain refusal', () => {
  const necessary = '<button>Accepter uniquement les nécessaires</button>';
  assert.equal(found(own(`<p>${TEXT}</p>${necessary}<button>Tout accepter</button>`))?.label, 'Accepter uniquement les nécessaires');
  assert.equal(found(own(`<p>${TEXT}</p>${necessary}${pair}`))?.label, 'Tout refuser');
  // It accepts nothing by itself, so it needs the button that does next to it.
  assert.equal(found(own(`<p>${TEXT}</p>${necessary}`)), undefined);
  // On a platform too, before its settings, and after its own way to refuse everything.
  const platform = (buttons: string) => found(`<div id="onetrust-banner-sdk"><p>${TEXT}</p><button id="onetrust-pc-btn-handler">Paramétrer</button>${buttons}<button id="onetrust-accept-btn-handler">Tout accepter</button></div>`);
  assert.deepEqual(platform(necessary), { platform: 'OneTrust', step: 'refuse', label: 'Accepter uniquement les nécessaires' });
  assert.equal(platform('<button id="onetrust-reject-all-handler">Accepter uniquement les nécessaires</button>')?.label, 'Accepter uniquement les nécessaires');
  assert.equal(platform('<button id="onetrust-reject-all-handler">Accepter uniquement les nécessaires</button><button>Continuer sans accepter</button>')?.label, 'Continuer sans accepter');
});

test('an unknown banner in a shadow root, or filling a frame, too', () => {
  assert.equal(found(`<my-consent id="consent"><template shadowrootmode="closed"><div class="fixed"><p>${TEXT}</p>${pair}</div></template></my-consent>`)?.label, 'Tout refuser');
  assert.equal(found(`<div><p>${TEXT}</p>${pair}</div>`, true)?.label, 'Tout refuser');
  assert.equal(found(`<main><div><shop-banner><template shadowrootmode="open"><div class="fixed"><p>${TEXT}</p>${pair}</div></template></shop-banner></div></main>`)?.label, 'Tout refuser');
  // Its accept button can be a web component too.
  assert.equal(found(`<x-consent><template shadowrootmode="open"><div class="fixed"><p>${TEXT}</p><button>Continuer sans accepter</button><x-button>Autoriser tous les cookies</x-button></div></template></x-consent>`)?.label, 'Continuer sans accepter');
  // The same, in the page itself, could be anything.
  assert.equal(found(`<div><p>${TEXT}</p>${pair}</div>`), undefined);
});

test('a refusal outside a cookie banner is left alone', () => {
  // Another question altogether.
  assert.equal(found(own('<p>Paul invites you to a meeting.</p><button>Decline</button><button>Accept</button>', 'role="dialog"')), undefined);
  // Cookies to eat.
  assert.equal(found(own('<p>Grandma sent you a cookie recipe.</p><button>Decline</button><button>Accept</button>', 'role="dialog"')), undefined);
  // Part of the page, not over it.
  assert.equal(found(own(`<p>${TEXT}</p>${pair}`, 'class="article"')), undefined);
  // Nothing next to it accepts.
  assert.equal(found(own(`<p>${TEXT}</p><button>Tout refuser</button>`)), undefined);
  // A whole page that talks about cookies.
  assert.equal(found(own(`<p>${`${TEXT} `.repeat(300)}</p>${pair}`)), undefined);
});

test('an unknown banner is left alone when refusing leaves the page, or costs', () => {
  assert.equal(found(own(`<p>${TEXT}</p><a href="/refuse">Tout refuser</a><button>Tout accepter</button>`)), undefined);
  assert.equal(found(own(`<p>${TEXT}</p>${pair}<button>S’abonner</button>`)), undefined);
  assert.equal(found(own(`<p>${TEXT} Ou 1,99 € par mois.</p>${pair}`)), undefined);
});

test('a button that is greyed out, hidden or labelled otherwise for screen readers is left alone', () => {
  const banner = (attributes: string) => own(`<p>${TEXT}</p><button ${attributes}>Reject all</button><button>Accept all</button>`);
  assert.equal(found(banner(''))?.label, 'Reject all');
  assert.equal(found(banner('disabled')), undefined);
  assert.equal(found(banner('aria-disabled="true"')), undefined);
  assert.equal(found(banner('hidden')), undefined);
  assert.equal(found(banner('aria-label="Accept all"')), undefined);
  assert.equal(found(banner('aria-label="Continue without accepting: disagree to our data processing and close"'))?.label, 'Reject all');
  assert.equal(found(banner('aria-label="Reject all: accept the rest"')), undefined);
  assert.equal(found(own(`<p>${TEXT}</p><button aria-label="Je n'accepte rien: Refuser notre traitement des données et fermer">Je n’accepte rien</button><button>J’accepte tout</button>`))?.label, 'Je n’accepte rien');
});

// ---- once, not in a loop ----------------------------------------------------

test('a page that reloads without remembering the refusal is answered once', () => {
  const answers = new CookieAnswers();
  assert.equal(answers.mayAnswer(1, 'example.com', 'page 1', 0), true);
  assert.equal(answers.mayAnswer(1, 'example.com', 'page 2', 900), false);
  assert.equal(answers.mayAnswer(1, 'example.com', 'page 3', 1800), false);
  // Another tab, and another site, aren't held back by it.
  assert.equal(answers.mayAnswer(2, 'example.com', 'page 4', 2000), true);
  assert.equal(answers.mayAnswer(1, 'example.org', 'page 5', 2500), true);
});

test('a slow loop ends too', () => {
  const answers = new CookieAnswers();
  const answered = Array.from({ length: 20 }, (_, i) => answers.mayAnswer(1, 'example.com', `page ${i}`, i * 12_000));
  assert.equal(answered.filter(Boolean).length, 5);
});

test('the tab says so once a site was left alone for forgetting, and until it moves on', () => {
  const answers = new CookieAnswers();
  answers.mayAnswer(1, 'example.com', 'page 1', 0);
  assert.equal(answers.leftAloneOn(1), undefined);
  answers.mayAnswer(1, 'example.com', 'page 2', 900);
  assert.equal(answers.leftAloneOn(1), 'example.com');
  // A background that slept in between still knows.
  const woken = new CookieAnswers();
  woken.restore(JSON.parse(JSON.stringify(answers.entries())));
  assert.equal(woken.leftAloneOn(1), 'example.com');
  woken.mayAnswer(1, 'example.org', 'page 3', 2000);
  assert.equal(woken.leftAloneOn(1), undefined);
});

test('the frames of one page are answered, up to a point', () => {
  const answers = new CookieAnswers();
  assert.deepEqual([0, 1, 2, 3].map((i) => answers.mayAnswer(1, 'example.com', 'page', i * 100)), [true, true, true, false]);
});

test('choices in a frame are only answered as the second step', () => {
  const answers = new CookieAnswers();
  assert.equal(answers.mayAnswerPanel(1, 'page', 0), false);
  answers.mayAnswer(1, 'example.com', 'page', 1000);
  assert.equal(answers.mayAnswerPanel(1, 'page', 3000), true);
  assert.equal(answers.mayAnswerPanel(1, 'other page', 3000), false);
  assert.equal(answers.mayAnswerPanel(1, 'page', 60_000), false);
});
