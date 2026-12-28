/**
 * Other sites aren't told where you come from (features/privacy.ts): the header is dropped on
 * the way out, but Chromium still tells the page's scripts, so they get none either.
 */
import { siteOf } from '../../shared/connection';
{
  try {
    if (document.referrer && siteOf(new URL(document.referrer).hostname) !== siteOf(location.hostname)) {
      Object.defineProperty(document, 'referrer', { get: () => '', configurable: true });
    }
  } catch {
    // Not an address: nothing to hide.
  }
}
