import Dexie from 'dexie';

/**
 * The on-device store for offline selling (Dexie over IndexedDB). It is the only file that
 * touches IndexedDB. One database per business AND signed-in user, so one person's data is
 * never mixed with another's on a shared device. It holds only what the server sent for
 * offline use: no cost prices, card data, passwords or keys.
 *
 * Phase 9a stores the catalogue snapshot. The queue of offline sales arrives in 9b.
 *
 * @typedef {import('./catalogue-cache.js').Snapshot} Snapshot
 * @typedef {import('./catalogue-cache.js').SnapshotItem} SnapshotItem
 * @typedef {import('./catalogue-cache.js').SnapshotInfo} SnapshotInfo
 *
 * @typedef {{
 *   saveSnapshot: (snapshot: Snapshot) => Promise<SnapshotInfo>,
 *   getSnapshotInfo: () => Promise<SnapshotInfo | null>,
 *   findByCode: (code: string) => Promise<SnapshotItem | null>,
 *   search: (text: string, limit?: number) => Promise<SnapshotItem[]>,
 *   clear: () => Promise<void>,
 *   close: () => void,
 *   destroy: () => Promise<void>,
 * }} OfflineStore
 */

/** @param {{ businessId: string, userId: string }} scope */
export const offlineDbName = ({ businessId, userId }) => `retailos-offline-${businessId}-${userId}`;

/** @returns {boolean} */
export const isOfflineStorageSupported = () => typeof indexedDB !== 'undefined';

/**
 * @param {{ businessId: string, userId: string }} scope
 * @returns {OfflineStore}
 */
export function openOfflineStore(scope) {
  const name = offlineDbName(scope);
  const db = new Dexie(name);
  db.version(1).stores({
    meta: 'key',
    // `*barcodes` indexes every barcode of an item, so a scan is one lookup.
    catalogue: 'variantId, sku, *barcodes',
  });

  return {
    async saveSnapshot(snapshot) {
      /** @type {SnapshotInfo} */
      const info = {
        snapshotId: snapshot.snapshotId,
        takenAt: snapshot.takenAt,
        contentHash: snapshot.contentHash,
        businessId: snapshot.businessId,
        timezone: snapshot.timezone,
        rateAsOf: snapshot.rateAsOf,
        maxAgeDays: snapshot.maxAgeDays,
        itemCount: snapshot.itemCount,
      };
      // One transaction: a failure part-way leaves the previous snapshot untouched.
      await db.transaction('rw', db.table('catalogue'), db.table('meta'), async () => {
        await db.table('catalogue').clear();
        await db.table('catalogue').bulkPut(snapshot.items);
        await db.table('meta').put({ key: 'snapshot', value: info });
      });
      return info;
    },

    async getSnapshotInfo() {
      const row = await db.table('meta').get('snapshot');
      return row?.value ?? null;
    },

    async findByCode(code) {
      const wanted = code.trim();
      if (!wanted) return null;
      const byBarcode = await db.table('catalogue').where('barcodes').equals(wanted).first();
      if (byBarcode) return byBarcode;
      const bySku = await db.table('catalogue').where('sku').equalsIgnoreCase(wanted).first();
      return bySku ?? null;
    },

    async search(text, limit = 30) {
      const needle = text.trim().toLowerCase();
      if (!needle) return [];
      return db
        .table('catalogue')
        .filter((item) =>
          `${item.name} ${item.variantName} ${item.sku}`.toLowerCase().includes(needle),
        )
        .limit(limit)
        .toArray();
    },

    async clear() {
      await db.transaction('rw', db.table('catalogue'), db.table('meta'), async () => {
        await db.table('catalogue').clear();
        await db.table('meta').clear();
      });
    },

    close: () => db.close(),
    destroy: () => db.delete(),
  };
}
