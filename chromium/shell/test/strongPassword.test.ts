/** Suggested passwords are strong, and keep to what the field accepts. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strongPassword } from '../lib/strongPassword.ts';

const many = (n: number, fn: () => void) => Array.from({ length: n }).forEach(fn);

test('three groups of six, with both cases and a digit, never the same twice', () => {
  const seen = new Set<string>();
  many(300, () => {
    const p = strongPassword();
    assert.match(p, /^[a-zA-Z2-9]{6}-[a-zA-Z2-9]{6}-[a-zA-Z2-9]{6}$/);
    assert.match(p, /[a-z]/);
    assert.match(p, /[A-Z]/);
    assert.match(p, /\d/);
    assert.doesNotMatch(p, /[0Oo1lI]/);
    seen.add(p);
  });
  assert.equal(seen.size, 300);
});

test('a short field gets letters and digits that fit', () => {
  many(100, () => {
    const p = strongPassword({ maxLength: 12 });
    assert.match(p, /^[a-zA-Z2-9]{12}$/);
    assert.ok(/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p));
  });
  assert.equal(strongPassword({ minLength: 32 }).length, 32);
  // -1: no limit, as an input without maxlength says.
  assert.equal(strongPassword({ minLength: -1, maxLength: -1 }).length, 20);
});

test('passwordrules', () => {
  many(100, () => {
    const p = strongPassword({ rules: 'minlength: 8; maxlength: 16; required: lower; required: upper; required: digit; required: [-;_!]; max-consecutive: 1' });
    assert.match(p, /^[a-zA-Z2-9\-;_!]{16}$/);
    assert.ok(/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p) && /[-;_!]/.test(p));
    assert.doesNotMatch(p, /(.)\1/);
    assert.match(strongPassword({ rules: 'required: digit; maxlength: 6' }), /^\d{6}$/);
    assert.match(strongPassword({ rules: 'required: lower, upper; allowed: digit; minlength: 24' }), /^[a-zA-Z\d]{24}$/);
  });
  // Rules that say nothing about characters keep the usual shape.
  assert.match(strongPassword({ rules: 'minlength: 10; nonsense' }), /^\w{6}-\w{6}-\w{6}$/);
});

test('a page can’t ask for one too long to make', () => {
  const huge = 2 ** 31 - 1;
  assert.equal(strongPassword({ minLength: huge, maxLength: huge, rules: `minlength: ${huge}; maxlength: ${huge}` }).length, 128);
  // Rules without end are read up to a point, and those before it count.
  const started = Date.now();
  assert.match(strongPassword({ rules: `required: digit; maxlength: 6; ${'a:['.repeat(300_000)}` }), /^\d{6}$/);
  assert.ok(Date.now() - started < 1000);
});
