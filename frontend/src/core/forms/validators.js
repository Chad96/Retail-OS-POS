/**
 * Client-side form checks. They give instant feedback only; the backend
 * validates everything again and is the authority.
 *
 * Each validator returns an error message, or null when the value is fine.
 */

export const MIN_PASSWORD_LENGTH = 8;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BRANCH_CODE_PATTERN = /^[A-Za-z0-9-]{2,12}$/;

/**
 * @param {string} value
 * @param {string} label
 * @param {{ min?: number, max?: number }} [limits]
 */
export function validateText(value, label, { min = 1, max = 120 } = {}) {
  const trimmed = value.trim();
  if (trimmed.length === 0) return `Enter ${label}.`;
  if (trimmed.length < min) return `${capitalise(label)} must be at least ${min} characters.`;
  if (trimmed.length > max) return `${capitalise(label)} must be at most ${max} characters.`;
  return null;
}

/** @param {string} value */
export function validateEmail(value) {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter your email address.';
  if (!EMAIL_PATTERN.test(trimmed) || trimmed.length > 254) return 'Enter a valid email address.';
  return null;
}

/** @param {string} value */
export function validateNewPassword(value) {
  if (!value) return 'Choose a password.';
  if (value.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

/** @param {string} value */
export function validateBranchCode(value) {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter a short branch code.';
  if (!BRANCH_CODE_PATTERN.test(trimmed)) return 'Use 2-12 letters, numbers or dashes.';
  return null;
}

const SKU_PATTERN = /^[A-Za-z0-9._/-]{1,40}$/;
const BARCODE_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;

/** @param {string} value */
export function validateSku(value) {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter a SKU: your own short code for this item.';
  if (!SKU_PATTERN.test(trimmed)) {
    return 'Use up to 40 letters, numbers or . _ / - (no spaces).';
  }
  return null;
}

/**
 * Barcodes are optional: empty is fine, otherwise 3-64 letters, numbers or . _ -
 * @param {string} value
 */
export function validateBarcode(value) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!BARCODE_PATTERN.test(trimmed)) {
    return 'Use 3-64 letters, numbers or . _ - (no spaces).';
  }
  return null;
}

/** Optional VAT number: empty is fine, otherwise 4-20 characters. */
export function validateOptionalVat(/** @type {string} */ value) {
  const trimmed = value.trim();
  if (trimmed && (trimmed.length < 4 || trimmed.length > 20)) {
    return 'A VAT number is 4-20 characters. Leave it empty if you are not registered.';
  }
  return null;
}

/**
 * Applies validation results to fields and focuses the first invalid one.
 *
 * @param {Array<{ setError: (message: string | null) => void, focus?: () => void, error: string | null }>} checks
 * @returns {boolean} true when everything is valid
 */
export function applyValidation(checks) {
  let firstInvalid = null;
  for (const check of checks) {
    check.setError(check.error);
    if (check.error && !firstInvalid) firstInvalid = check;
  }
  firstInvalid?.focus?.();
  return firstInvalid === null;
}

/** @param {string} text */
function capitalise(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
