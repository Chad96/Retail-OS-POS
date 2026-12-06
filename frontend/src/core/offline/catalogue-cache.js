/**
 * The rules for the offline catalogue, kept free of IndexedDB so they can be tested alone.
 *
 * A downloaded snapshot is trusted for offline selling for a limited time, set by the owner
 * (1 to 30 days). The till refreshes it quietly well before that.
 *
 * @typedef {{
 *   variantId: string, productId: string, name: string, variantName: string, sku: string,
 *   barcodes: string[], unit: string, tracksStock: boolean, priceCents: number,
 *   taxCategory: string, taxTreatment: 'standard' | 'zero_rated' | 'exempt',
 *   rateBps: number, category: string,
 * }} SnapshotItem
 * @typedef {{
 *   snapshotId: string, takenAt: string, contentHash: string, businessId: string,
 *   timezone: string, rateAsOf: string, maxAgeDays: number, itemCount: number,
 * }} SnapshotInfo
 * @typedef {SnapshotInfo & { items: SnapshotItem[] }} Snapshot
 *
 * @typedef {'none' | 'fresh' | 'stale' | 'expired'} Freshness
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A snapshot older than this is refreshed whenever the till is online. */
export const REFRESH_AFTER_MS = 12 * HOUR_MS;

/**
 * - `none`: nothing downloaded.
 * - `fresh`: recent, no action needed.
 * - `stale`: usable, but due a refresh.
 * - `expired`: older than the owner allows; offline selling is not safe until it is refreshed.
 *
 * @param {SnapshotInfo | null} info
 * @param {number} maxAgeDays
 * @param {number} [now]
 * @returns {Freshness}
 */
export function freshnessOf(info, maxAgeDays, now = Date.now()) {
  if (!info) return 'none';
  const taken = Date.parse(info.takenAt);
  if (Number.isNaN(taken)) return 'expired';
  const age = Math.max(0, now - taken);
  if (age >= maxAgeDays * DAY_MS) return 'expired';
  return age >= REFRESH_AFTER_MS ? 'stale' : 'fresh';
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago". @param {string} takenAt @param {number} [now] */
export function describeAge(takenAt, now = Date.now()) {
  const taken = Date.parse(takenAt);
  if (Number.isNaN(taken)) return 'at an unknown time';
  const minutes = Math.floor(Math.max(0, now - taken) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} days ago`;
}

/**
 * Checks a downloaded snapshot before it is stored. Anything that does not belong to this
 * business, or is malformed, is refused rather than kept.
 *
 * @param {unknown} value
 * @param {string} expectedBusinessId
 * @returns {Snapshot}
 */
export function validateSnapshot(value, expectedBusinessId) {
  const s = /** @type {Partial<Snapshot> | null} */ (value);
  if (!s || typeof s !== 'object') throw new Error('The catalogue did not download properly.');
  if (s.businessId !== expectedBusinessId) {
    throw new Error('That catalogue belongs to a different business and was not saved.');
  }
  if (
    typeof s.snapshotId !== 'string' ||
    typeof s.takenAt !== 'string' ||
    !Array.isArray(s.items)
  ) {
    throw new Error('The catalogue did not download properly.');
  }
  for (const item of s.items) {
    if (
      typeof item?.variantId !== 'string' ||
      !Number.isInteger(item.priceCents) ||
      !Number.isInteger(item.rateBps) ||
      !Array.isArray(item.barcodes)
    ) {
      throw new Error('The catalogue contained an item that could not be read.');
    }
  }
  return /** @type {Snapshot} */ (s);
}

/**
 * Downloads a snapshot and replaces the one on the device. If anything fails the previous
 * snapshot is left exactly as it was.
 *
 * @param {{
 *   fetchSnapshot: () => Promise<unknown>,
 *   store: Pick<import('./offline-db.js').OfflineStore, 'saveSnapshot'>,
 *   businessId: string,
 * }} deps
 * @returns {Promise<SnapshotInfo>}
 */
export async function refreshCatalogue({ fetchSnapshot, store, businessId }) {
  const snapshot = validateSnapshot(await fetchSnapshot(), businessId);
  return store.saveSnapshot(snapshot);
}
