/**
 * The key on a page that asks for a one-time code: types the one in what you copied. Runs in
 * the window's own page, since the background has no document to read the clipboard from, only
 * when you ask, and nothing but the code's digits goes any further.
 */
import { cmd } from './client';
import { codeIn } from './lib/oneTimeCode';

/**
 * Asked for on each use and given back after it: while an extension with scripts in every page
 * has it, Chromium guards the clipboard less in all those pages.
 */
const READ: chrome.permissions.Permissions = { permissions: ['clipboardRead'] };

function copied(): string {
  const field = document.createElement('textarea');
  field.style.cssText = 'position: fixed; opacity: 0';
  document.body.append(field);
  field.focus();
  document.execCommand('paste');
  field.remove();
  return field.value;
}

export async function pasteCode(flash: (message: string) => void, tabId?: number) {
  if (!(await chrome.permissions.request(READ).catch(() => false))) return flash('Flecha can’t read what you copied');
  let code: string | undefined;
  try {
    code = codeIn(copied());
  } finally {
    void chrome.permissions.remove(READ);
  }
  if (code) cmd('fillCode')(code, tabId);
  else flash('No code in what you copied');
}
