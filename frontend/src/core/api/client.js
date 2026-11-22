const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   * @param {unknown} [details]
   * @param {string} [code]
   */
  constructor(message, status, details, code) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.code = code;
  }
}

/**
 * @typedef {{
 *   getAccessToken: () => Promise<string | null>,
 *   getBusinessId: () => string | null,
 *   onUnauthorized: () => void,
 * }} ApiAuthHooks
 */

/** @type {ApiAuthHooks} */
let hooks = {
  getAccessToken: async () => null,
  getBusinessId: () => null,
  onUnauthorized: () => {},
};

/**
 * Connects the API client to the session. Called once at start-up so this
 * module stays independent of the auth and workspace stores.
 *
 * @param {Partial<ApiAuthHooks>} next
 */
export function configureApi(next) {
  hooks = { ...hooks, ...next };
}

/**
 * Thin fetch wrapper.
 *
 *  - `auth: true`     sends the signed-in user's access token.
 *  - `business: true` also names the business being worked in (X-Business-Id).
 *    That header is only a request: the server verifies membership and
 *    permissions itself, so it is never relied on for security.
 *  - `json`           is serialised as the request body.
 *
 * A 401 on an authenticated call means the session is no longer valid; the
 * `onUnauthorized` hook (sign out) is invoked once.
 *
 * @param {string} path
 * @param {RequestInit & { auth?: boolean, business?: boolean, json?: unknown }} [options]
 */
export async function apiRequest(path, options = {}) {
  const { auth = false, business = false, json, headers, body, ...init } = options;

  /** @type {Record<string, string>} */
  const requestHeaders = { Accept: 'application/json' };
  if (json !== undefined || body) requestHeaders['Content-Type'] = 'application/json';

  if (auth || business) {
    const token = await hooks.getAccessToken();
    if (token) requestHeaders.Authorization = `Bearer ${token}`;
  }
  if (business) {
    const businessId = hooks.getBusinessId();
    if (businessId) requestHeaders['X-Business-Id'] = businessId;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { ...requestHeaders, ...headers },
    body: json !== undefined ? JSON.stringify(json) : body,
  });

  const isJson = response.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await response.json() : undefined;

  if (!response.ok) {
    if (response.status === 401 && (auth || business)) hooks.onUnauthorized();
    const message = payload?.error?.message ?? `Request to ${path} failed with ${response.status}`;
    throw new ApiError(message, response.status, payload?.error?.details, payload?.error?.code);
  }

  return payload;
}

/**
 * Downloads a file (for example a CSV export) with the signed-in user's token.
 * The server names the file; `fallbackName` is used if it does not.
 *
 * @param {string} path
 * @param {{ business?: boolean, fallbackName?: string }} [options]
 * @returns {Promise<{ blob: Blob, filename: string }>}
 */
export async function apiDownload(path, options = {}) {
  const { business = true, fallbackName = 'download' } = options;

  /** @type {Record<string, string>} */
  const requestHeaders = {};
  const token = await hooks.getAccessToken();
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  if (business) {
    const businessId = hooks.getBusinessId();
    if (businessId) requestHeaders['X-Business-Id'] = businessId;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, { headers: requestHeaders });
  if (!response.ok) {
    if (response.status === 401) hooks.onUnauthorized();
    const isJson = response.headers.get('content-type')?.includes('application/json');
    const payload = isJson ? await response.json() : undefined;
    throw new ApiError(
      payload?.error?.message ?? `Download failed with ${response.status}`,
      response.status,
      payload?.error?.details,
      payload?.error?.code,
    );
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? fallbackName;
  return { blob: await response.blob(), filename };
}

export function getHealth() {
  return apiRequest('/health');
}
