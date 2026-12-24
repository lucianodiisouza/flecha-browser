/** Global Privacy Control for scripts, as the Sec-GPC header is for servers (features/privacy.ts). */
if (!('globalPrivacyControl' in navigator)) {
  Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true, enumerable: true });
}
