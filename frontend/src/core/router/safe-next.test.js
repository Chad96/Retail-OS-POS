import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next.js';

describe('safeNext() - open redirect protection', () => {
  it.each([
    ['/', '/'],
    ['/employees', '/employees'],
    ['/settings?tab=business', '/settings?tab=business'],
    ['/accept-invite', '/accept-invite'],
  ])('allows the same-site path %s', (input, expected) => {
    expect(safeNext(input)).toBe(expected);
  });

  it.each([
    ['another origin', 'https://evil.example/phish'],
    ['protocol-relative', '//evil.example'],
    ['protocol-relative with backslash', '/\\evil.example'],
    ['backslash trick', '\\\\evil.example'],
    ['javascript url', 'javascript:alert(1)'],
    ['data url', 'data:text/html,<script>alert(1)</script>'],
    ['relative path', 'employees'],
    ['embedded tab', '/\t/evil.example'],
    ['embedded newline', '/ok\n//evil.example'],
    ['scheme with a single slash', 'http:/evil.example'],
    ['empty', ''],
    ['whitespace', '   '],
  ])('rejects %s', (_label, input) => {
    expect(safeNext(input)).toBeNull();
  });

  it('rejects non-strings and missing values', () => {
    expect(safeNext(null)).toBeNull();
    expect(safeNext(undefined)).toBeNull();
    expect(safeNext(/** @type {any} */ (42))).toBeNull();
  });

  it('never redirects back into the sign-in or sign-up screens (no loops)', () => {
    expect(safeNext('/login')).toBeNull();
    expect(safeNext('/signup?next=/')).toBeNull();
    expect(safeNext('/login/')).toBeNull();
    expect(safeNext('/loginhelp')).toBe('/loginhelp');
  });
});
