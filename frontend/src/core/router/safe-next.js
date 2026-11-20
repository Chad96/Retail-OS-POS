/**
 * Validates a post-login redirect target (`?next=...`).
 *
 * Only same-site, absolute-path URLs are accepted. Anything else (another
 * origin, protocol-relative `//evil.com`, backslash tricks, `javascript:`)
 * is rejected, so a crafted login link can never bounce a user to a
 * phishing site (open-redirect protection).
 *
 * @param {string | null | undefined} value
 * @returns {string | null} the safe path, or null
 */
export function safeNext(value) {
  if (!value || typeof value !== 'string') return null;
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  // Reject backslashes and control characters (browsers treat "/\evil.com" and
  // embedded tabs/newlines in surprising ways).
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (character === '\\' || code < 0x20 || code === 0x7f) return null;
  }
  try {
    const url = new URL(value, 'http://app.invalid');
    if (url.origin !== 'http://app.invalid') return null;
    // Never loop back into the auth screens.
    if (/^\/(login|signup)(\/|$)/.test(url.pathname)) return null;
    return url.pathname + url.search;
  } catch {
    return null;
  }
}
