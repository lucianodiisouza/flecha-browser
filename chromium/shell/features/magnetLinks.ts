/**
 * Content script, there only while a torrent app is chosen in Settings (torrents.ts): a magnet
 * link you click goes to Flecha, which asks before handing it to the app, instead of to
 * whatever app macOS would open. A page can't do it on its own: it takes a real click.
 */
import { isMagnet } from '../lib/magnet';

const send = (link: string) => void chrome.runtime.sendMessage({ flecha: 'magnet', link }).catch(() => undefined);

declare global {
  var flechaMagnetLinks: boolean | undefined;
}

// Incognito windows have no torrents. A page that was open when the app was chosen may be given this twice.
if (!chrome.extension.inIncognitoContext && !globalThis.flechaMagnetLinks) {
  globalThis.flechaMagnetLinks = true;
  // After the page's own handlers, which may have a use for the click themselves.
  const onClick = (e: MouseEvent) => {
    // auxclick is the middle button's (a new tab), and the right one's, which opens the menu.
    if (!e.isTrusted || e.defaultPrevented || e.button > 1) return;
    const link = e.composedPath().find((el): el is HTMLAnchorElement => el instanceof HTMLAnchorElement && isMagnet(el.href));
    if (!link) return;
    e.preventDefault();
    send(link.href);
  };
  addEventListener('click', onClick);
  addEventListener('auxclick', onClick);
  // Buttons whose script goes to the link, and links whose click the page kept to itself.
  (window as { navigation?: EventTarget }).navigation?.addEventListener('navigate', (e) => {
    const { destination, cancelable } = e as Event & { destination: { url: string } };
    if (!cancelable || !navigator.userActivation.isActive || !isMagnet(destination.url)) return;
    e.preventDefault();
    send(destination.url);
  });
}
