import Dexie from 'dexie';

/**
 * The on-device store for offline selling (Dexie over IndexedDB). It is the only file that
 * touches IndexedDB. One database per business AND signed-in user, so one person's data is
 * never mixed with another's on a shared device. It holds only what the server sent for
 * offline use: no cost prices, card data, passwords or keys.
 *
 * It holds the catalogue snapshot (9a) and the durable queue of offline sales (9b). The queue
 * is the only copy of a sale until the server has it, so nothing here deletes a queued sale
 * except after the server has confirmed it, and clearing the catalogue never touches it.
 *
 * @typedef {import('./catalogue-cache.js').Snapshot} Snapshot
 * @typedef {import('./catalogue-cache.js').SnapshotItem} SnapshotItem
 * @typedef {import('./catalogue-cache.js').SnapshotInfo} SnapshotInfo
 *
 * @typedef {{
 *   deviceId: () => Promise<string>,
 *   nextLocalSeq: () => Promise<number>,
 *   queueAdd: (record: import('./offline-queue.js').QueueRecord) => Promise<void>,
 *   queueGet: (localId: string) => Promise<import('./offline-queue.js').QueueRecord | null>,
 *   queueUpdate: (localId: string, patch: Partial<import('./offline-queue.js').QueueRecord>) => Promise<void>,
 *   queueList: () => Promise<import('./offline-queue.js').QueueRecord[]>,
 *   queueRemove: (localId: string) => Promise<void>,
 *   saveSnapshot: (snapshot: Snapshot) => Promise<SnapshotInfo>,
 *   getSnapshotInfo: () => Promise<SnapshotInfo | null>,
 *   findByCode: (code: string) => Promise<SnapshotItem | null>,
 *   search: (text: string, limit?: number) => Promise<SnapshotItem[]>,
 *   list: (limit?: number, category?: string) => Promise<SnapshotItem[]>,
 *   categories: () => Promise<string[]>,
 *   clear: () => Promise<void>,
 *   clearCatalogue: () => Promise<void>,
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
  // 9b: the queue of offline sales, oldest first.
  db.version(2).stores({
    meta: 'key',
    catalogue: 'variantId, sku, *barcodes',
    queue: 'localId, status, createdAt',
  });

  return {
    async deviceId() {
      const row = await db.table('meta').get('deviceId');
      if (row) return row.value;
      const value = `dev_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
      // Another tab may have made one first: keep whichever was stored.
      return db.transaction('rw', db.table('meta'), async () => {
        const again = await db.table('meta').get('deviceId');
        if (again) return again.value;
        await db.table('meta').put({ key: 'deviceId', value });
        return value;
      });
    },

    nextLocalSeq() {
      return db.transaction('rw', db.table('meta'), async () => {
        const row = await db.table('meta').get('localSeq');
        const next = (row?.value ?? 0) + 1;
        await db.table('meta').put({ key: 'localSeq', value: next });
        return next;
      });
    },

    async queueAdd(record) {
      await db.table('queue').add(record);
    },
    async queueGet(localId) {
      return (await db.table('queue').get(localId)) ?? null;
    },
    async queueUpdate(localId, patch) {
      await db.table('queue').update(localId, patch);
    },
    queueList() {
      return db.table('queue').orderBy('createdAt').toArray();
    },
    async queueRemove(localId) {
      await db.table('queue').delete(localId);
    },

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

    /** Removes the downloaded catalogue only. Queued sales and the device id stay. */
    async clearCatalogue() {
      await db.transaction('rw', db.table('catalogue'), db.table('meta'), async () => {
        await db.table('catalogue').clear();
        await db.table('meta').delete('snapshot');
      });
    },

    async clear() {
      await this.clearCatalogue();
    },

    /** Lists items for the offline till, optionally within a category, by name. */
    async list(limit = 60, category = '') {
      const rows = await db
        .table('catalogue')
        .filter((item) => category === '' || item.category === category)
        .toArray();
      rows.sort(
        (a, b) => a.name.localeCompare(b.name) || a.variantName.localeCompare(b.variantName),
      );
      return rows.slice(0, limit);
    },

    async categories() {
      const names = new Set();
      await db.table('catalogue').each((item) => {
        if (item.category) names.add(item.category);
      });
      return [...names].sort((a, b) => a.localeCompare(b));
    },

    close: () => db.close(),
    destroy: () => db.delete(),
  };
}
