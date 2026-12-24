/**
 * Runs before a page's own scripts where pages go through Tor (connection.ts): no WebRTC, as in
 * Tor Browser. It finds this computer's address by itself and tells the page. Chromium's
 * setting against that is on too, but for an onion page left from before Tor was turned off.
 * An onion site gets no workers either that would outlive its page: once Tor is left, one of
 * them can still have Chromium report directly.
 */
const onion = /\.onion\.?(:\d+)?$/i.test(window.origin);
if (onion) delete (Navigator.prototype as { serviceWorker?: unknown }).serviceWorker;
for (const name of [...(onion ? ['SharedWorker'] : []), 'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceCandidate', 'RTCSessionDescription']) {
  try {
    delete (window as unknown as Record<string, unknown>)[name];
  } catch {
    // Not there, or not ours to take away.
  }
}
