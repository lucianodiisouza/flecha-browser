/** The background's language: the one Settings › General says, else the system's. Pages are told (pageLanguage.ts). */
import type { Store } from '../shared/store';
import { language, languageFor, setLanguage } from '../shared/i18n';
import { broadcast, onConnect } from './hub';

/** The language Chromium's own menus and dialogs are in, which is the system's. */
export const browserLanguage = () => languageFor(undefined, chrome.i18n.getUILanguage());

// Before the Store: a new profile's first Space gets its name as the Store is made.
setLanguage(browserLanguage());

/** Call this before anything else listens to the Store, so the rest is told once the language has changed. */
export function followLanguage(store: Store) {
  const tell = () => broadcast('language', language());
  const apply = () => setLanguage(languageFor(store.state.language, chrome.i18n.getUILanguage())) && tell();
  apply();
  store.onChange(apply);
  onConnect(tell);
}
