import { h, uniqueId } from '../../core/dom/h.js';
import { cancelTransfer, getTransfer, receiveTransfer } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatQuantity, parseQuantity, quantityForInput } from '../../core/format/quantity.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { createModal } from '../../components/overlay/modal.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createTable } from '../../components/table/table.js';
import { icon } from '../../components/icon/icon.js';
import { toast } from '../../components/toast/toast.js';
import '../products/products.css';
import { unitLabel } from '../products/catalogue-options.js';
import { itemName } from './stock-options.js';
import { transferStatusBadge } from './transfers.page.js';
import './inventory.css';

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * One transfer: what was sent, and (once received) what arrived. The other
 * branch confirms receipt here; anything short is recorded, not lost silently.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canAdjust = workspace.can('inventory.adjust');
    const transferId = ctx.params.transferId;
    let destroyed = false;

    const root = h('div', { class: 'page' });
    outlet.append(root);

    const backLink = h(
      'a',
      { class: 'back-link', href: '/inventory/transfers' },
      icon('arrow-left', { size: 14 }),
      'All transfers',
    );

    async function load() {
      root.replaceChildren(backLink, createLoadingRegion({ lines: 5, label: 'Loading transfer' }));
      try {
        const transfer = await getTransfer(transferId);
        if (destroyed) return;
        renderTransfer(transfer);
      } catch (error) {
        if (destroyed) return;
        const missing = error instanceof Error && 'status' in error && error.status === 404;
        root.replaceChildren(
          backLink,
          createErrorState({
            title: missing ? 'Transfer not found' : 'Could not load this transfer',
            description: missing
              ? 'It may belong to a branch you cannot use, or a different business.'
              : describeApiError(error),
            onRetry: missing ? undefined : () => void load(),
          }),
        );
      }
    }

    /** @param {import('../../core/api/resources.js').TransferDetail} transfer */
    function renderTransfer(transfer) {
      const inTransit = transfer.status === 'in_transit';
      const short = transfer.items.filter(
        (item) => item.quantityReceived !== null && item.quantityReceived < item.quantitySent,
      );

      const cancel = async () => {
        const confirmed = await confirmDialog({
          title: 'Cancel this transfer?',
          message: `The stock goes back to ${transfer.from.name}. This cannot be undone, but you can send a new transfer.`,
          confirmLabel: 'Cancel transfer',
          tone: 'danger',
        });
        if (!confirmed) return;
        try {
          await cancelTransfer(transfer.id);
          toast.success('Transfer cancelled', { duration: 2500 });
          void load();
        } catch (error) {
          toast.error('Could not cancel the transfer', { message: describeApiError(error) });
        }
      };

      const table = createTable({
        caption: `Items in the transfer from ${transfer.from.name} to ${transfer.to.name}`,
        rows: transfer.items,
        rowKey: (item) => item.variantId,
        columns: [
          {
            key: 'item',
            header: 'Item',
            render: (item) =>
              h(
                'div',
                { class: 'person' },
                h('span', { class: 'person__name' }, itemName(item)),
                h('span', { class: 'person__email' }, item.sku),
              ),
          },
          {
            key: 'sent',
            header: 'Sent',
            align: 'end',
            render: (item) =>
              `${formatQuantity(item.quantitySent)} ${unitLabel(item.unit).toLowerCase()}`,
          },
          {
            key: 'received',
            header: 'Received',
            align: 'end',
            render: (item) => {
              if (item.quantityReceived === null) return '-';
              const text = `${formatQuantity(item.quantityReceived)} ${unitLabel(item.unit).toLowerCase()}`;
              return item.quantityReceived < item.quantitySent
                ? h('span', { class: 'qty qty--out' }, text)
                : text;
            },
          },
        ],
      });

      const fact = (
        /** @type {string} */ term,
        /** @type {import('../../core/dom/h.js').Child} */ value,
      ) => h('div', { class: 'detail-summary__item' }, h('dt', null, term), h('dd', null, value));

      root.replaceChildren(
        backLink,
        createPageHeader({
          title: `${transfer.from.name} to ${transfer.to.name}`,
          description: transfer.note ?? undefined,
          actions:
            inTransit && canAdjust
              ? [
                  createButton({
                    label: 'Receive stock',
                    icon: 'check',
                    variant: 'primary',
                    onClick: () =>
                      void openReceiveDialog({ transfer, onReceived: () => void load() }),
                  }),
                  createButton({
                    label: 'Cancel transfer',
                    variant: 'danger',
                    onClick: () => void cancel(),
                  }),
                ]
              : null,
        }),
        h(
          'div',
          { class: 'detail-stack' },
          short.length > 0
            ? createAlert({
                tone: 'warning',
                message: `${short.length} ${short.length === 1 ? 'item arrived' : 'items arrived'} short. The missing stock is not added to ${transfer.to.name}.`,
              })
            : null,
          h(
            'section',
            { class: 'surface', 'aria-labelledby': 'transfer-details' },
            h(
              'div',
              { class: 'surface__header' },
              h('h2', { class: 'surface__title', id: 'transfer-details' }, 'Details'),
              transferStatusBadge(transfer.status),
            ),
            h(
              'div',
              { class: 'surface__body' },
              h(
                'dl',
                { class: 'detail-summary' },
                fact('Sent', when.format(new Date(transfer.createdAt))),
                fact('Sent by', transfer.createdByName ?? '-'),
                fact(
                  transfer.status === 'cancelled' ? 'Cancelled' : 'Received',
                  transfer.receivedAt
                    ? when.format(new Date(transfer.receivedAt))
                    : transfer.cancelledAt
                      ? when.format(new Date(transfer.cancelledAt))
                      : 'Not yet',
                ),
                fact('Received by', transfer.receivedByName ?? '-'),
              ),
            ),
          ),
          h(
            'section',
            { class: 'surface', 'aria-labelledby': 'transfer-items' },
            h(
              'div',
              { class: 'surface__header' },
              h('h2', { class: 'surface__title', id: 'transfer-items' }, 'Items'),
            ),
            h('div', { class: 'surface__body' }, table.el),
          ),
        ),
      );
    }

    void load();
    return () => {
      destroyed = true;
    };
  },
};

/**
 * Confirm what arrived. Quantities start at what was sent; change any that
 * came up short. Whatever is entered is recorded and added to the receiving branch.
 *
 * @param {{
 *   transfer: import('../../core/api/resources.js').TransferDetail,
 *   onReceived: () => void,
 * }} options
 */
function openReceiveDialog({ transfer, onReceived }) {
  const formId = uniqueId('receive-form');
  const rows = transfer.items.map((item) => ({
    item,
    input: createInput({
      label: `Received of ${itemName(item)}`,
      hideLabel: true,
      inputMode: 'decimal',
      autocomplete: 'off',
      value: quantityForInput(item.quantitySent),
    }),
  }));
  const alertSlot = h('div');
  const save = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Confirm received', variant: 'primary', type: 'submit' })
  );

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();

        /** @type {Array<{ variantId: string, quantity: number }>} */
        const shortItems = [];
        let firstBad = null;
        for (const { item, input } of rows) {
          const parsed = parseQuantity(input.getValue());
          if (!parsed.ok) {
            input.setError(parsed.message);
            firstBad ??= input;
          } else if (parsed.quantity > item.quantitySent) {
            input.setError(`Only ${formatQuantity(item.quantitySent)} was sent.`);
            firstBad ??= input;
          } else {
            input.setError(null);
            if (parsed.quantity < item.quantitySent) {
              shortItems.push({ variantId: item.variantId, quantity: parsed.quantity });
            }
          }
        }
        if (firstBad) {
          firstBad.focus();
          return;
        }

        setButtonLoading(save, true);
        try {
          const result = await receiveTransfer(transfer.id, shortItems);
          toast.success('Stock received', {
            message:
              result.shortItems > 0
                ? `${result.shortItems} ${result.shortItems === 1 ? 'item' : 'items'} arrived short.`
                : `Added to ${transfer.to.name}.`,
            duration: 3500,
          });
          modal.close('received');
          onReceived();
        } catch (error) {
          setButtonLoading(save, false);
          alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
        }
      },
    },
    alertSlot,
    h(
      'ul',
      { class: 'picker-selected', 'aria-label': 'Items received' },
      rows.map(({ item, input }) =>
        h(
          'li',
          { class: 'picker-selected__item' },
          h(
            'div',
            { class: 'picker-selected__name' },
            h('span', { class: 'person__name' }, itemName(item)),
            h(
              'span',
              { class: 'person__email' },
              `${item.sku} - ${formatQuantity(item.quantitySent)} ${unitLabel(item.unit).toLowerCase()} sent`,
            ),
          ),
          h('div', { class: 'picker-selected__qty' }, input.el),
        ),
      ),
    ),
  );

  const modal = createModal({
    title: 'Receive stock',
    description: `Confirm what arrived at ${transfer.to.name}. Change any quantity that came up short.`,
    size: 'lg',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
  });
  save.setAttribute('form', formId);
  return modal.open();
}
