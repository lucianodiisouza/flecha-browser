/** Which fields sign you in and which take a new password, and which site a page is. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeFields, maySignIn, ownFrame, passwordSite, signInFields, type FieldInfo } from '../lib/signInForms.ts';

const f = (type: string, words = '', autocomplete = '', form = 0): FieldInfo => ({ type, words, autocomplete, form });

test('sign-in: the accounts are listed on the username', () => {
  assert.deepEqual(signInFields([f('text', 'username', 'username'), f('password', 'password', 'current-password')]), { fill: 0, newPassword: [] });
  assert.deepEqual(signInFields([f('email', 'email'), f('password', 'pwd')]), { fill: 0, newPassword: [] });
  // A search box or a newsletter in another form isn't its username.
  assert.deepEqual(signInFields([f('search', 'q', '', 1), f('password', 'pin')]), { fill: 1, newPassword: [] });
});

test('sign-up: one new password or the same twice, nothing to fill', () => {
  assert.deepEqual(signInFields([f('email', 'email', 'email'), f('password', 'password', 'new-password')]), { newPassword: [1] });
  assert.deepEqual(signInFields([f('email', 'email'), f('password', 'password'), f('password', 'password2')]), { newPassword: [1, 2] });
  assert.deepEqual(signInFields([f('email', 'email'), f('password', 'createPassword')]), { newPassword: [1] });
});

test('changing a password: the current one first, then the new one twice', () => {
  const change = { fill: 0, newPassword: [1, 2] };
  assert.deepEqual(signInFields([f('password', '', 'current-password'), f('password', '', 'new-password'), f('password', '', 'new-password')]), change);
  assert.deepEqual(signInFields([f('password', 'a'), f('password', 'b'), f('password', 'c')]), change);
  assert.deepEqual(signInFields([f('password', 'old_password'), f('password', 'password')]), { fill: 0, newPassword: [] });
  assert.deepEqual(signInFields([f('password', 'Mot de passe actuel'), f('password', 'Nouveau mot de passe')]), { fill: 0, newPassword: [1] });
});

test('sign-in and sign-up side by side: each its own', () => {
  const fields = [f('email', 'email', '', 1), f('password', 'password', '', 1), f('email', 'email', '', 2), f('password', 'password', '', 2), f('password', 'confirm', '', 2)];
  assert.deepEqual(signInFields(fields), { fill: 1, newPassword: [3, 4] });
});

test('the username on a page of its own', () => {
  assert.deepEqual(signInFields([f('text', 'identifier', 'username')]), { fill: 0, newPassword: [] });
  assert.deepEqual(signInFields([f('email', 'email', 'username webauthn')]), { fill: 0, newPassword: [] });
  assert.deepEqual(signInFields([f('text', 'loginId')]), { fill: 0, newPassword: [] });
});

test('pages that sign nobody in', () => {
  assert.equal(signInFields([]), undefined);
  assert.equal(signInFields([f('search', 'q')]), undefined);
  assert.equal(signInFields([f('email', 'newsletter email', 'email')]), undefined);
  assert.equal(signInFields([f('text', 'code', 'one-time-code')]), undefined);
  assert.equal(signInFields([f('password', 'cvc', 'cc-csc')]), undefined);
});

test('where a one-time code goes: a field, or a box per digit', () => {
  const box = (autocomplete = '', form = 0): FieldInfo => ({ ...f('text', 'digit', autocomplete, form), maxLength: 1 });
  assert.deepEqual(codeFields([f('email', 'email'), f('text', 'code', 'one-time-code')]), [1]);
  assert.deepEqual(codeFields([f('search', 'q', '', 1), box('one-time-code'), box(), box(), box(), f('text', 'note')]), [1, 2, 3, 4]);
  assert.deepEqual(codeFields([box('one-time-code'), box(), box('', 1)]), [0, 1]);
  assert.deepEqual(codeFields([f('text', 'code'), f('password', 'password')]), []);
  assert.equal(signInFields([f('text', 'account code', 'one-time-code')]), undefined);
});

test('a field that rules itself out saves looking at which ones show', () => {
  for (const field of [f('search', 'q'), f('text', 'first name', 'given-name'), f('email', 'newsletter email', 'email'), f('tel', 'phone', 'tel')]) {
    assert.equal(maySignIn(field), false);
    assert.equal(signInFields([field, field]), undefined);
    assert.deepEqual(codeFields([field, field]), []);
  }
  for (const field of [f('password'), f('text', '', 'username'), f('email', '', 'email webauthn'), f('text', 'loginId'), f('text', '', 'one-time-code')]) assert.equal(maySignIn(field), true);
});

test('the site a page belongs to', () => {
  assert.equal(passwordSite('https://www.example.com/login?next=/'), 'example.com');
  assert.equal(passwordSite('http://127.0.0.1:8431/login'), '127.0.0.1');
  for (const url of ['chrome://password-manager/passwords', 'chrome-extension://abc/newtab.html', 'about:blank', 'file:///a.html', '', undefined]) assert.equal(passwordSite(url), undefined);
});

test('a frame is the page’s own by its origin alone', () => {
  const page = 'https://example.com/login';
  assert.equal(ownFrame(0, undefined, page), true);
  assert.equal(ownFrame(4, 'https://example.com', page), true);
  for (const origin of ['https://ad.example', 'http://example.com', 'https://example.com:8443', 'https://example.com.evil.test', 'https://login.example.com', 'null', '', undefined]) assert.equal(ownFrame(4, origin, page), false);
  // Nor when the page's own address says nothing.
  for (const url of [undefined, '', 'about:blank']) assert.equal(ownFrame(4, 'null', url), false);
});
