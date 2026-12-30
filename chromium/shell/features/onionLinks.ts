/**
 * Runs in every page: says when it shows links to onion sites, so that Chromium doesn't connect
 * ahead meanwhile (connection.ts): it looks a link up in the DNS as it is pressed, and on an
 * http page as soon as the pointer is on it, which is too soon to be told only then.
 */
const LINKS = 'a[href*=".onion" i], area[href*=".onion" i]';
/** Looks at most this often while a page changes. */
const LOOK_EVERY = 500;
/** Says it again this often: the shell forgets it after 15 seconds. */
const SAY_EVERY = 10_000;

const say = () => {
  if (document.visibilityState === 'visible') chrome.runtime.sendMessage({ type: 'flecha:onionLink' }).catch(() => undefined);
};
function found() {
  observer.disconnect();
  // The page's own switch for the pointer's part. Once read it stays, also without the element.
  const off = document.createElement('meta');
  off.httpEquiv = 'x-dns-prefetch-control';
  off.content = 'off';
  document.head?.append(off);
  off.remove();
  say();
  setInterval(say, SAY_EVERY);
  document.addEventListener('visibilitychange', say);
}

let looking: ReturnType<typeof setTimeout> | undefined;
let next = 0;
const observer = new MutationObserver(() => {
  looking ??= setTimeout(() => {
    looking = undefined;
    next = Date.now() + LOOK_EVERY;
    if (document.querySelector(LINKS)) found();
  }, Math.max(0, next - Date.now()));
});

if (/\.onion\.?$/i.test(location.hostname)) found();
else observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
