import { getRefund } from '../../core/api/resources.js';
import { h } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton } from '../../components/button/button.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createModal } from '../../components/overlay/modal.js';
import { createCreditNoteViewer } from './receipt.js';

/**
 * Opens a credit note (the record of a refund), read from the server so it shows
 * exactly what was stored. For an exchange it offers to ring up the replacement.
 *
 * @param {{
 *   refundId: string,
 *   creditNumber?: string,
 *   onExchange?: (note: import('../../core/api/resources.js').RefundDetail) => void,
 * }} options
 * @returns {Promise<string>} Resolves when the dialog closes.
 */
export function openCreditNoteDialog({ refundId, creditNumber, onExchange }) {
  const body = h('div', { class: 'dialog-form' }, createLoadingRegion({ lines: 8 }));
  const close = createButton({ label: 'Close', onClick: () => modal.close('close') });
  const modal = createModal({
    title: creditNumber ? `Credit note ${creditNumber}` : 'Credit note',
    description: 'Print it for the customer, or file the paper copy.',
    size: 'md',
    content: body,
    footer: close,
    initialFocus: close,
  });

  void load();
  return modal.open();

  async function load() {
    try {
      const note = await getRefund(refundId);
      if (!modal.isOpen()) return;
      const viewer = createCreditNoteViewer(note);
      body.replaceChildren(viewer.el);
      if (note.kind === 'exchange' && onExchange) {
        modal.setFooter([
          close,
          createButton({
            label: 'Ring up the replacement',
            icon: 'shopping-cart',
            variant: 'primary',
            onClick: () => {
              modal.close('exchange');
              onExchange(note);
            },
          }),
        ]);
      }
      viewer.printButton.focus();
    } catch (error) {
      if (!modal.isOpen()) return;
      body.replaceChildren(
        createErrorState({
          title: 'We could not load this credit note',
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
}
