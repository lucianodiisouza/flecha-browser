/**
 * The Settings page in the Chromium shell: Electron's Settings renderer as is, with
 * `window.settings` provided over the hub. Imports run in order, so the API is in place
 * before ui/settings.ts reads it.
 */
import './pageLanguage';
import './noPageMenu';
import './settingsApi';
import './ui/settings';
import './connectionPane';
import './tailscalePane';
import { showKeys } from './lib/shortcuts';

showKeys();
