/**
 * Handling of the invitation token carried by an invitation link.
 *
 * The link looks like `/accept-invite#token=...`. The token sits in the URL
 * FRAGMENT on purpose: fragments are never sent to servers, so the token does
 * not appear in access logs or Referer headers. It is moved into
 * sessionStorage (so it survives going through sign-in) and scrubbed from the
 * address bar. It is discarded as soon as it has been used.
 */

const STORAGE_KEY = 'retailos:pending-invite';

/** @param {string} hash e.g. "#token=abc" */
export function parseTokenFromHash(hash) {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const token = params.get('token')?.trim();
  return token && token.length >= 20 && token.length <= 200 ? token : null;
}

/**
 * Returns the invitation token for this visit (from the URL, else from an
 * earlier visit in this tab) and removes it from the address bar.
 *
 * @param {{ location: Location, history: History, sessionStorage: Storage }} [env]
 * @returns {string | null}
 */
export function consumeTokenFromUrl(env = window) {
  const fromUrl = parseTokenFromHash(env.location.hash);
  if (fromUrl) {
    safeStore(env.sessionStorage, fromUrl);
    env.history.replaceState(null, '', env.location.pathname + env.location.search);
    return fromUrl;
  }
  return readStoredToken(env.sessionStorage);
}

/** @param {Storage} [storage] */
export function clearStoredToken(storage = window.sessionStorage) {
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable; nothing to clear then.
  }
}

/** @param {Storage} storage */
function readStoredToken(storage) {
  try {
    return storage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * @param {Storage} storage
 * @param {string} token
 */
function safeStore(storage, token) {
  try {
    storage.setItem(STORAGE_KEY, token);
  } catch {
    // Without storage the token only survives while the URL keeps it.
  }
}
