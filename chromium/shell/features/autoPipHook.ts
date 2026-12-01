/**
 * Content script in the page's own world, from document_start, active while
 * Settings -> Tabs -> "Automatic Picture-in-Picture" is turned off.
 *
 * Blocks site-triggered automatic Picture-in-Picture (MediaSession's
 * `enterpictureinpicture` action and `<video autoPictureInPicture>`), while
 * leaving manual Picture-in-Picture (`requestPictureInPicture()`) untouched.
 */
(() => {
  const FLAG = '__flechaAutoPipBlocked';
  if ((window as unknown as Record<string, unknown>)[FLAG]) return;
  (window as unknown as Record<string, unknown>)[FLAG] = true;

  const ENTER_PIP = 'enterpictureinpicture' as MediaSessionAction;

  if (typeof MediaSession !== 'undefined') {
    const origSetAction = MediaSession.prototype.setActionHandler;
    MediaSession.prototype.setActionHandler = function (action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
      if (action === ENTER_PIP && handler) return;
      return origSetAction.call(this, action, handler);
    };
    try {
      navigator.mediaSession?.setActionHandler?.(ENTER_PIP, null);
    } catch {
      // Ignore if MediaSession isn't available in this context.
    }
  }

  if (typeof HTMLVideoElement !== 'undefined') {
    Object.defineProperty(HTMLVideoElement.prototype, 'autoPictureInPicture', {
      configurable: true,
      get: () => false,
      set: () => {},
    });
    const origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name: string, value: string) {
      if (this instanceof HTMLVideoElement && name.toLowerCase() === 'autopictureinpicture') return;
      return origSetAttr.call(this, name, value);
    };
    for (const video of document.querySelectorAll('video[autopictureinpicture]')) {
      video.removeAttribute('autopictureinpicture');
    }
  }
})();
