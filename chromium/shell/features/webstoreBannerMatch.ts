/** The Web Store's Get Chrome button, in the languages Flecha's users are likeliest to have. */
const GET_CHROME = /^(Get Chrome|Installer Chrome|Chrome herunterladen|Chrome installieren|Descargar Chrome|Instalar Chrome|Scarica Chrome|Installa Chrome|Baixar o Chrome|Chrome downloaden)$/i;
/** Longer than this, a block holds more of the page than the banner. */
const BANNER_TEXT = 200;

interface Node {
  textContent: string | null;
  parentElement: Node | null;
}

/** The banner a Get Chrome button sits in, or undefined when `button` isn't one. */
export function bannerFor(button: Node & { innerText?: string }): Node | undefined {
  const label = (button.innerText ?? button.textContent ?? '').trim();
  if (!GET_CHROME.test(label)) return undefined;
  let banner: Node = button;
  while (banner.parentElement && (banner.parentElement.textContent ?? '').trim().length <= BANNER_TEXT) banner = banner.parentElement;
  return banner === button ? undefined : banner;
}
