import { getSale } from '../../core/api/resources.js';
import { h } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton } from '../../components/button/button.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createModal } from '../../components/overlay/modal.js';
import { createReceiptViewer } from './receipt.js';

/**
 * Opens a completed sale's receipt, reading it from the server (so a reprint
 * shows exactly what was recorded, not what the till remembers). Used right
 * after a sale and from the sales history.
 *
 * @param {{ saleId: string, invoiceNumber?: string }} options
 * @returns {Promise<string>} Resolves when the dialog closes.
 */
export function openSaleReceiptDialog({ saleId, invoiceNumber }) {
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
      body.replaceChildren(viewer.el);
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
}
