/**
 * The durable queue of offline sales and the rules for sending them.
 *
 * A queued sale is the ONLY copy of that sale until the server has recorded it, so this
 * module never deletes one that has not been confirmed. States:
 *
 * - LOCAL_PENDING: made, waiting to be sent.
 * - SYNCING: being sent right now. If the page dies mid-send it is put back to
 *   LOCAL_PENDING on the next start; sending again is safe because every sale carries the
 *   same idempotency key, so the server records it once.
 * - SYNCED: the server has it (it may still be flagged for a manager's review).
 * - SYNC_FAILED: a temporary problem (no connection, server busy). Retried with backoff.
 * - REQUIRES_REVIEW: the server refused it for a reason a person must look at (for
 *   example the catalogue was too old, or no register was open). It is kept, with the
 *   reason, and can be tried again.
 *
 * This file knows nothing about IndexedDB or the network: both are passed in.
 *
 * @typedef {'LOCAL_PENDING' | 'SYNCING' | 'SYNCED' | 'SYNC_FAILED' | 'REQUIRES_REVIEW'} QueueState
 *
 * @typedef {{
 *   saleId: string, invoiceNumber: string, totalCents: number,
 *   status: 'synced' | 'needs_review' | 'reviewed',
 *   conflicts: Array<{ kind: string, description: string }>,
 * }} SyncResult
 *
 * @typedef {{
 *   localId: string,
 *   localRef: string,
 *   idempotencyKey: string,
 *   businessId: string,
 *   branchId: string,
 *   snapshotId: string,
 *   deviceId: string,
 *   soldAt: string,
 *   createdAt: number,
 *   items: Array<{ variantId: string, quantity: number }>,
 *   cashTenderedCents: number,
 *   preview: import('./offline-sale.js').SalePreview,
 *   status: QueueState,
 *   attempts: number,
 *   nextAttemptAt: number,
 *   lastError: string | null,
 *   result: SyncResult | null,
 *   syncedAt: number | null,
 * }} QueueRecord
 */

export const QUEUE_STATES = /** @type {const} */ ({
  PENDING: 'LOCAL_PENDING',
  SYNCING: 'SYNCING',
  SYNCED: 'SYNCED',
  FAILED: 'SYNC_FAILED',
  REVIEW: 'REQUIRES_REVIEW',
});

const SECOND = 1000;
const BACKOFF_STEPS_MS = [5 * SECOND, 15 * SECOND, 60 * SECOND, 5 * 60 * SECOND, 15 * 60 * SECOND];

/** How long to wait before attempt number `attempts + 1`: 5s, 15s, 1m, 5m, then 15m. @param {number} attempts */
export function backoffMs(attempts) {
  return BACKOFF_STEPS_MS[Math.min(Math.max(attempts - 1, 0), BACKOFF_STEPS_MS.length - 1)] ?? 0;
}

/** Synced sales are kept this long for the "Offline sales" screen, then tidied away. */
export const KEEP_SYNCED_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What to do with a failed send.
 * - `retry`: nothing is wrong with the sale; try again later.
 * - `auth`: the session needs signing in again; stop, change nothing.
 * - `review`: the server understood and refused; a person must look.
 *
 * @param {unknown} error
 * @returns {'retry' | 'auth' | 'review'}
 */
export function classifyError(error) {
  const status = /** @type {{ status?: unknown }} */ (error)?.status;
  if (typeof status !== 'number' || status === 0) return 'retry'; // no connection at all
  if (status === 401) return 'auth';
  if (status === 408 || status === 429 || status >= 500) return 'retry';
  return 'review';
}

/**
 * @param {{
 *   store: Pick<import('./offline-db.js').OfflineStore,
 *     'queueAdd' | 'queueGet' | 'queueUpdate' | 'queueList' | 'queueRemove'>,
 *   send: (record: QueueRecord) => Promise<SyncResult & { replayed?: boolean }>,
 *   now?: () => number,
 *   onChange?: () => void,
 * }} deps
 */
export function createOfflineQueue({ store, send, now = () => Date.now(), onChange = () => {} }) {
  let running = false;

  /** @param {string} localId @param {Partial<QueueRecord>} patch */
  async function update(localId, patch) {
    await store.queueUpdate(localId, patch);
    onChange();
  }

  /** @param {unknown} error */
  const messageOf = (error) =>
    error instanceof Error && error.message ? error.message : 'The sale could not be sent.';

  return {
    /**
     * Keeps a new sale on the device. Resolves only once it is safely stored.
     * @param {Omit<QueueRecord, 'status' | 'attempts' | 'nextAttemptAt' | 'lastError' | 'result' | 'syncedAt'>} draft
     * @returns {Promise<QueueRecord>}
     */
    async enqueue(draft) {
      /** @type {QueueRecord} */
      const record = {
        ...draft,
        status: QUEUE_STATES.PENDING,
        attempts: 0,
        nextAttemptAt: 0,
        lastError: null,
        result: null,
        syncedAt: null,
      };
      await store.queueAdd(record);
      onChange();
      return record;
    },

    list: () => store.queueList(),

    /** Sales not yet confirmed by the server (including those needing review). */
    async unsyncedCount() {
      return (await store.queueList()).filter((r) => r.status !== QUEUE_STATES.SYNCED).length;
    },

    /**
     * After a crash or refresh: a sale caught mid-send goes back to waiting. Safe to send
     * again, because the server recognises its idempotency key.
     */
    async recoverInterrupted() {
      for (const record of await store.queueList()) {
        if (record.status === QUEUE_STATES.SYNCING) {
          await update(record.localId, { status: QUEUE_STATES.PENDING });
        }
      }
    },

    /**
     * Sends every sale that is due, oldest first, one at a time.
     * @param {{ force?: boolean }} [options] `force` ignores the backoff wait (a person pressed "Sync now").
     * @returns {Promise<{ sent: number, stopped: 'auth' | null }>}
     */
    async sync({ force = false } = {}) {
      if (running) return { sent: 0, stopped: null };
      running = true;
      let sent = 0;
      try {
        for (const record of await store.queueList()) {
          const due =
            record.status === QUEUE_STATES.PENDING ||
            (record.status === QUEUE_STATES.FAILED && (force || record.nextAttemptAt <= now()));
          if (!due) continue;

          await update(record.localId, { status: QUEUE_STATES.SYNCING });
          try {
            const result = await send(record);
            await update(record.localId, {
              status: QUEUE_STATES.SYNCED,
              lastError: null,
              syncedAt: now(),
              result: {
                saleId: result.saleId,
                invoiceNumber: result.invoiceNumber,
                totalCents: result.totalCents,
                status: result.status,
                conflicts: result.conflicts ?? [],
              },
            });
            sent += 1;
          } catch (error) {
            const kind = classifyError(error);
            if (kind === 'auth') {
              await update(record.localId, { status: QUEUE_STATES.PENDING });
              return { sent, stopped: 'auth' };
            }
            if (kind === 'review') {
              await update(record.localId, {
                status: QUEUE_STATES.REVIEW,
                attempts: record.attempts + 1,
                lastError: messageOf(error),
              });
            } else {
              const attempts = record.attempts + 1;
              await update(record.localId, {
                status: QUEUE_STATES.FAILED,
                attempts,
                nextAttemptAt: now() + backoffMs(attempts),
                lastError: messageOf(error),
              });
              // No connection: the rest would fail the same way, so wait for the next try.
              if (!(typeof (/** @type {any} */ (error)?.status) === 'number')) {
                return { sent, stopped: null };
              }
            }
          }
        }
        return { sent, stopped: null };
      } finally {
        running = false;
      }
    },

    /**
     * A person asks for another attempt at a sale that failed or was refused.
     * @param {string} localId
     */
    async retry(localId) {
      const record = await store.queueGet(localId);
      if (!record) return;
      if (record.status === QUEUE_STATES.FAILED || record.status === QUEUE_STATES.REVIEW) {
        await update(localId, {
          status: QUEUE_STATES.PENDING,
          attempts: 0,
          nextAttemptAt: 0,
          lastError: null,
        });
      }
    },

    /** Tidies away old confirmed sales. Never touches one the server has not confirmed. */
    async pruneSynced() {
      const cutoff = now() - KEEP_SYNCED_MS;
      for (const record of await store.queueList()) {
        if (record.status === QUEUE_STATES.SYNCED && (record.syncedAt ?? 0) < cutoff) {
          await store.queueRemove(record.localId);
        }
      }
      onChange();
    },
  };
}
