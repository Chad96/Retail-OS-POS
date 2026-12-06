import { h, replaceChildren } from '../../core/dom/h.js';
import { formatMoney } from '../../core/format/money.js';
import { QUEUE_STATES } from '../../core/offline/offline-queue.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createModal } from '../../components/overlay/modal.js';
import { createTable } from '../../components/table/table.js';
import { createProvisionalReceipt } from '../pos/offline-sale-dialogs.js';
import { openSaleReceiptDialog } from '../sales/sale-receipt-dialog.js';
import { preferredPaperWidth } from '../sales/receipt.js';
import './offline-sales.css';

/** @typedef {import('../../core/offline/offline-queue.js').QueueRecord} QueueRecord */

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * @param {QueueRecord} record
 * @returns {{ label: string, tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger', detail: string }}
 */
export function describeRecord(record) {
  switch (record.status) {
    case QUEUE_STATES.PENDING:
      return { label: 'Waiting to send', tone: 'warning', detail: 'Kept on this device.' };
    case QUEUE_STATES.SYNCING:
      return { label: 'Sending…', tone: 'info', detail: '' };
    case QUEUE_STATES.FAILED:
      return {
        label: 'Will try again',
        tone: 'warning',
        detail: record.lastError ?? 'The sale could not be sent yet.',
      };
    case QUEUE_STATES.REVIEW:
      return {
        label: 'Needs attention',
        tone: 'danger',
        detail: record.lastError ?? 'The server could not accept this sale.',
      };
    default:
      return record.result?.status === 'needs_review'
        ? {
            label: 'Sent, flagged for review',
            tone: 'warning',
            detail: 'The server recorded it; a manager will look at what differs.',
          }
        : { label: 'Sent', tone: 'success', detail: '' };
  }
}

/** "Price changed on Tea", for a flagged sale. @param {{ kind: string, description: string }} conflict */
const describeConflict = (conflict) =>
  ({
    price_changed: `Price changed since the catalogue was downloaded: ${conflict.description}`,
    rate_changed: `VAT rate changed: ${conflict.description}`,
    no_longer_for_sale: `No longer for sale: ${conflict.description}`,
    stock_recount: `Stock needs a recount: ${conflict.description}`,
  })[conflict.kind] ?? conflict.description;

/**
 * Every sale made offline on this device: what is waiting, what was sent, and what needs a
 * person. Nothing here is ever deleted until the server has confirmed it.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { offline } = ctx.services;
    let destroyed = false;

    const summary = h('div', { 'aria-live': 'polite' });
    const body = h('div', { class: 'surface' });

    /** @param {QueueRecord} record */
    function showProvisional(record) {
      const close = createButton({ label: 'Close', onClick: () => modal.close('close') });
      const modal = createModal({
        title: `Provisional receipt ${record.localRef}`,
        size: 'md',
        content: createProvisionalReceipt(record, { width: preferredPaperWidth() }),
        footer: close,
        initialFocus: close,
      });
      void modal.open();
    }

    /** @param {QueueRecord[]} records */
    function draw(records) {
      const state = offline.getState();
      const unsynced = records.filter((r) => r.status !== QUEUE_STATES.SYNCED);
      replaceChildren(
        summary,
        unsynced.length === 0
          ? createAlert({
              tone: 'success',
              message:
                records.length === 0
                  ? 'No offline sales on this device.'
                  : 'Every offline sale on this device has been sent.',
            })
          : createAlert({
              tone: unsynced.some((r) => r.status === QUEUE_STATES.REVIEW) ? 'danger' : 'warning',
              title: `${unsynced.length} ${unsynced.length === 1 ? 'sale has' : 'sales have'} not been confirmed by the server`,
              message:
                'They are safe on this device, but not in your sales, reports or stock yet. Keep this device and browser until they have been sent.',
            }),
      );

      replaceChildren(
        body,
        createTable({
          caption: 'Sales made offline on this device',
          rowKey: (/** @type {QueueRecord} */ r) => r.localId,
          rows: [...records].reverse(),
          empty: { title: 'No offline sales', icon: 'wifi-off' },
          columns: [
            {
              key: 'ref',
              header: 'Sale',
              render: (/** @type {QueueRecord} */ r) =>
                h(
                  'div',
                  { class: 'person' },
                  h('span', { class: 'person__name' }, r.localRef),
                  h('span', { class: 'person__email' }, when.format(new Date(r.soldAt))),
                ),
            },
            {
              key: 'total',
              header: 'Paid',
              align: 'end',
              render: (/** @type {QueueRecord} */ r) => formatMoney(r.preview.dueCents),
            },
            {
              key: 'invoice',
              header: 'Invoice',
              render: (/** @type {QueueRecord} */ r) => r.result?.invoiceNumber ?? 'Not yet given',
            },
            {
              key: 'state',
              header: 'State',
              render: (/** @type {QueueRecord} */ r) => {
                const d = describeRecord(r);
                return h(
                  'div',
                  { class: 'offline-state' },
                  createBadge({ label: d.label, tone: d.tone }),
                  d.detail ? h('span', { class: 'text-muted' }, d.detail) : null,
                  ...(r.result?.conflicts ?? []).map((c) =>
                    h('span', { class: 'text-muted' }, describeConflict(c)),
                  ),
                );
              },
            },
            {
              key: 'actions',
              header: '',
              render: (/** @type {QueueRecord} */ r) =>
                h(
                  'div',
                  { class: 'offline-actions-cell' },
                  r.status === QUEUE_STATES.FAILED || r.status === QUEUE_STATES.REVIEW
                    ? createButton({
                        label: 'Try again',
                        size: 'sm',
                        variant: 'secondary',
                        onClick: () => void offline.retrySale(r.localId),
                      })
                    : null,
                  r.status === QUEUE_STATES.SYNCED && r.result
                    ? createButton({
                        label: 'Receipt',
                        size: 'sm',
                        variant: 'ghost',
                        onClick: () =>
                          void openSaleReceiptDialog({
                            saleId: /** @type {NonNullable<typeof r.result>} */ (r.result).saleId,
                            invoiceNumber: /** @type {NonNullable<typeof r.result>} */ (r.result)
                              .invoiceNumber,
                          }),
                      })
                    : createButton({
                        label: 'Provisional receipt',
                        size: 'sm',
                        variant: 'ghost',
                        onClick: () => showProvisional(r),
                      }),
                ),
            },
          ],
        }).el,
        h(
          'p',
          { class: 'text-muted offline-note' },
          state.syncing
            ? 'Sending…'
            : 'Sales are sent automatically when the connection returns. Sent sales are listed here for a week.',
        ),
      );
    }

    async function reload() {
      const records = await offline.listQueue();
      if (!destroyed) draw(records);
    }

    const actions = createButton({
      label: 'Send now',
      icon: 'refresh-cw',
      onClick: () => void offline.syncNow(),
    });
    const unsubscribe = offline.subscribe(() => void reload());

    outlet.append(
      h(
        'div',
        { class: 'page' },
        createPageHeader({
          title: 'Offline sales',
          description: 'Sales made on this device without a connection.',
          actions,
        }),
        summary,
        body,
      ),
    );
    void reload();

    return () => {
      destroyed = true;
      unsubscribe();
    };
  },
};
