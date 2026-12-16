/**
 * Content script on the Chrome Web Store: hides the "Switch to Chrome to install extensions"
 * banner, which the store shows to any browser that isn't branded Google Chrome even though
 * Flecha installs extensions from it like Chrome does. The store's class names are generated,
 * so the banner is found by its Get Chrome button and hidden up to the smallest block that
 * holds only the banner.
 */
import { bannerFor } from './webstoreBannerMatch';

function hide() {
  for (const button of document.querySelectorAll('button')) {
    const banner = bannerFor(button);
    if (banner) (banner as HTMLElement).style.display = 'none';
  }
}

new MutationObserver(hide).observe(document.documentElement, { childList: true, subtree: true });
hide();
