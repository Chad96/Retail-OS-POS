import { getSale } from '../../core/api/resources.js';
import { h, replaceChildren } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createButton } from '../../components/button/button.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createModal } from '../../components/overlay/modal.js';
import { openCreditNoteDialog } from './credit-note-dialog.js';
import { createReceiptViewer } from './receipt.js';
import { openRefundDialog } from './refund-dialog.js';

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Opens a completed sale's receipt, reading it from the server (so a reprint
 * shows exactly what was recorded, not what the till remembers). Used right
 * after a sale and from the sales history. People allowed to refund also get a
 * "Refund or exchange" button and see the credit notes already issued.
 *
 * @param {{
 *   saleId: string,
 *   invoiceNumber?: string,
 *   canRefund?: boolean,
 *   branch?: { id: string, name: string } | null,
 *   onChanged?: () => void,
 *   onExchange?: (note: import('../../core/api/resources.js').RefundDetail) => void,
 * }} options
 * @returns {Promise<string>} Resolves when the dialog closes.
 */
export function openSaleReceiptDialog({
  saleId,
  invoiceNumber,
  canRefund = false,
  branch = null,
  onChanged,
  onExchange,
}) {
  const body = h('div', { class: 'dialog-form' }, createLoadingRegion({ lines: 8 }));
  const close = createButton({ label: 'Close', onClick: () => modal.close('close') });
  const modal = createModal({
    title: invoiceNumber ? `Receipt ${invoiceNumber}` : 'Receipt',
    description: 'Print it, or hand over the paper copy.',
    size: 'md',
    content: body,
    footer: close,
    initialFocus: close,
  });

  void load();
  return modal.open();

  async function load() {
    try {
      const sale = await getSale(saleId);
      if (!modal.isOpen()) return;
      const viewer = createReceiptViewer(sale);
      // The null-safe helper: with no refunds there is no list, and the native method would
      // print the word "null" under every receipt.
      replaceChildren(body, viewer.el, createCreditNotes(sale));

      const anythingLeft = sale.items.some((item) => item.quantity - item.refundedQuantity > 0);
      modal.setFooter(
        canRefund && branch && anythingLeft
          ? [
              close,
              createButton({
                label: 'Refund or exchange',
                icon: 'rotate-ccw',
                onClick: () =>
                  void openRefundDialog({
                    sale,
                    branch,
                    onRefunded: (result) => {
                      onChanged?.();
                      void openCreditNoteDialog({
                        refundId: result.refundId,
                        creditNumber: result.creditNumber,
                        onExchange: (note) => {
                          modal.close('exchange');
                          onExchange?.(note);
                        },
                      }).then(() => {
                        if (modal.isOpen()) void load();
                      });
                    },
                  }),
              }),
            ]
          : close,
      );
      viewer.printButton.focus();
    } catch (error) {
      if (!modal.isOpen()) return;
      body.replaceChildren(
        createErrorState({
          title: 'We could not load this receipt',
          description: describeApiError(error, 'Check your connection and try again.'),
          onRetry: () => {
            body.replaceChildren(createLoadingRegion({ lines: 8 }));
            void load();
          },
          compact: true,
        }),
      );
    }
  }

  /** The credit notes already issued against this sale, each one openable. */
  function createCreditNotes(/** @type {import('../../core/api/resources.js').SaleDetail} */ sale) {
    if (sale.refunds.length === 0) return null;
    return h(
      'section',
      { class: 'credit-notes' },
      h('h3', { class: 'credit-notes__title' }, 'Refunds on this sale'),
      h(
        'ul',
        { class: 'credit-notes__list' },
        sale.refunds.map((refund) =>
          h(
            'li',
            { class: 'credit-notes__row' },
            h(
              'div',
              null,
              h(
                'strong',
                null,
                `${refund.creditNumber}${refund.kind === 'exchange' ? ' (exchange)' : ''}`,
              ),
              h(
                'span',
                { class: 'text-muted credit-notes__meta' },
                `${formatMoney(refund.totalCents)} - ${when.format(new Date(refund.createdAt))}${refund.processedByName ? ` by ${refund.processedByName}` : ''} - ${refund.reason}`,
              ),
            ),
            createButton({
              label: 'View',
              size: 'sm',
              onClick: () =>
                void openCreditNoteDialog({
                  refundId: refund.id,
                  creditNumber: refund.creditNumber,
                }),
            }),
          ),
        ),
      ),
    );
  }
}
