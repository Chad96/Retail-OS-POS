import { ApiError } from '../api/client.js';

/**
 * Shows the backend's field-level validation errors on the matching form
 * fields. The API reports Zod's flattened shape: `details.fieldErrors` maps
 * each rejected property to its messages.
 *
 * @param {unknown} error
 * @param {Record<string, { setError: (message: string | null) => void, focus?: () => void }>} fields
 *   form fields keyed by API property name
 * @returns {boolean} true when at least one field was marked
 */
export function applyApiFieldErrors(error, fields) {
  if (!(error instanceof ApiError) || error.status !== 400) return false;
  const fieldErrors = /** @type {{ fieldErrors?: Record<string, string[]> }} */ (error.details)
    ?.fieldErrors;
  if (!fieldErrors) return false;

  let firstMarked = null;
  for (const [name, messages] of Object.entries(fieldErrors)) {
    const field = fields[name];
    const message = messages?.[0];
    if (field && message) {
      field.setError(message);
      firstMarked ??= field;
    }
  }
  firstMarked?.focus?.();
  return firstMarked !== null;
}

/**
 * A message suitable for showing to the user for any API failure.
 * Network failures and 5xx responses get a generic message; our own 4xx
 * messages were written to be shown.
 *
 * @param {unknown} error
 * @param {string} [fallback]
 */
export function describeApiError(error, fallback = 'Something went wrong. Please try again.') {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'Too many requests. Please wait a moment and try again.';
    if (error.status >= 500) return fallback;
    return error.message;
  }
  if (error instanceof TypeError) {
    return 'Could not reach the server. Check your internet connection and try again.';
  }
  return fallback;
}
