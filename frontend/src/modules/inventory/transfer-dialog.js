import { h, uniqueId } from '../../core/dom/h.js';
import { createTransfer, listStock } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatQuantity, parseQuantity } from '../../core/format/quantity.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import { unitLabel } from '../products/catalogue-options.js';
import { itemName } from './stock-options.js';
import './inventory.css';

const SEARCH_DELAY_MS = 250;

/**
 * Send stock from the current branch to another one. The stock leaves this
 * branch straight away and shows as "in transit" until the other branch
 * confirms what arrived.
 *
 * @param {{
 *   from: { id: string, name: string },
 *   destinations: Array<{ id: string, name: string }>,
 *   onCreated: (transferId: string) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openTransferDialog({ from, destinations, onCreated }) {
  const formId = uniqueId('transfer-form');

  /** @type {Map<string, { item: import('../../core/api/resources.js').StockItem, input: ReturnType<typeof createInput> }>} */
  const chosen = new Map();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let searchTimer;
  let searchId = 0;

  const destination = createSelect({
    label: 'Send to',
    placeholder: 'Choose a branch',
    options: destinations.map((branch) => ({ value: branch.id, label: branch.name })),
  });
  const note = createInput({
    label: 'Note (optional)',
    placeholder: 'e.g. Weekly restock',
    autocomplete: 'off',
  });

  const search = createInput({
    label: 'Find items to send',
    type: 'search',
    icon: 'search',
    placeholder: 'Search by name, SKU or barcode',
    autocomplete: 'off',
    hint: `Showing what is in stock at ${from.name}.`,
  });
  const results = h('ul', { class: 'picker-results', 'aria-label': 'Search results' });
  const selectedList = h('ul', { class: 'picker-selected', 'aria-label': 'Items to send' });
  const selectedHeading = h('h3', { class: 'picker-heading' }, 'Items to send');
  const alertSlot = h('div');
  const save = /** @type {HTMLButtonElement} */ (
    createButton({ label: 'Send stock', variant: 'primary', type: 'submit' })
  );

  const renderSelected = () => {
    selectedHeading.hidden = chosen.size === 0;
    if (chosen.size === 0) {
      selectedList.replaceChildren(
        h(
          'li',
          { class: 'picker-empty text-muted' },
          'No items added yet. Search above and add some.',
        ),
      );
      return;
    }
    selectedList.replaceChildren(
      ...[...chosen.values()].map(({ item, input }) =>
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
              `${item.sku} - ${formatQuantity(item.quantity)} ${unitLabel(item.unit).toLowerCase()} available`,
            ),
          ),
          h('div', { class: 'picker-selected__qty' }, input.el),
          createButton({
            label: `Remove ${itemName(item)}`,
            icon: 'trash-2',
            iconOnly: true,
            variant: 'ghost',
            size: 'sm',
            onClick: () => {
              chosen.delete(item.variantId);
              renderSelected();
            },
          }),
        ),
      ),
    );
  };

  /** @param {import('../../core/api/resources.js').StockItem} item */
  const add = (item) => {
    if (chosen.has(item.variantId)) return;
    const input = createInput({
      label: `Quantity of ${itemName(item)}`,
      hideLabel: true,
      inputMode: 'decimal',
      autocomplete: 'off',
      placeholder: '0',
    });
    chosen.set(item.variantId, { item, input });
    renderSelected();
    input.focus();
  };

  async function runSearch() {
    const id = ++searchId;
    const text = search.getValue().trim();
    if (text === '') {
      results.replaceChildren();
      return;
    }
    try {
      const found = await listStock(from.id, { query: text, pageSize: 8 });
      if (id !== searchId) return;
      results.replaceChildren(
        ...(found.items.length === 0
          ? [h('li', { class: 'picker-empty text-muted' }, 'No items match.')]
          : found.items.map((item) => {
              const available = item.quantity > 0;
              return h(
                'li',
                { class: 'picker-results__item' },
                h(
                  'div',
                  { class: 'picker-selected__name' },
                  h('span', { class: 'person__name' }, itemName(item)),
                  h(
                    'span',
                    { class: 'person__email' },
                    `${item.sku} - ${
                      available
                        ? `${formatQuantity(item.quantity)} ${unitLabel(item.unit).toLowerCase()} available`
                        : 'none in stock'
                    }`,
                  ),
                ),
                createButton({
                  label: chosen.has(item.variantId) ? 'Added' : `Add ${itemName(item)}`,
                  size: 'sm',
                  disabled: !available || chosen.has(item.variantId),
                  onClick: () => {
                    add(item);
                    void runSearch();
                  },
                }),
              );
            })),
      );
    } catch (error) {
      if (id !== searchId) return;
      results.replaceChildren(
        h('li', { class: 'picker-empty' }, describeApiError(error, 'Could not search.')),
      );
    }
  }

  search.input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void runSearch(), SEARCH_DELAY_MS);
  });
  search.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault(); // do not submit the transfer
      clearTimeout(searchTimer);
      void runSearch();
    }
  });

  const form = h(
    'form',
    {
      id: formId,
      class: 'dialog-form',
      novalidate: true,
      onSubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        alertSlot.replaceChildren();

        destination.setError(
          destination.getValue() === '' ? 'Choose where to send the stock.' : null,
        );
        if (destination.getValue() === '') {
          destination.select.focus();
          return;
        }
        if (chosen.size === 0) {
          alertSlot.append(
            createAlert({ tone: 'danger', message: 'Add at least one item to send.' }),
          );
          return;
        }

        /** @type {Array<{ variantId: string, quantity: number }>} */
        const items = [];
        let firstBad = null;
        for (const { item, input } of chosen.values()) {
          const parsed = parseQuantity(input.getValue());
          if (!parsed.ok) {
            input.setError(parsed.message);
            firstBad ??= input;
          } else if (parsed.quantity === 0) {
            input.setError('Enter a quantity above zero.');
            firstBad ??= input;
          } else if (parsed.quantity > item.quantity) {
            input.setError(`Only ${formatQuantity(item.quantity)} available.`);
            firstBad ??= input;
          } else {
            input.setError(null);
            items.push({ variantId: item.variantId, quantity: parsed.quantity });
          }
        }
        if (firstBad) {
          firstBad.focus();
          return;
        }

        setButtonLoading(save, true);
        try {
          const created = await createTransfer({
            fromBranchId: from.id,
            toBranchId: destination.getValue(),
            ...(note.getValue().trim() ? { note: note.getValue().trim() } : {}),
            items,
          });
          toast.success('Stock sent', {
            message: 'It is in transit until the other branch receives it.',
            duration: 3500,
          });
          modal.close('created');
          onCreated(created.id);
        } catch (error) {
          setButtonLoading(save, false);
          alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
        }
      },
    },
    alertSlot,
    destination.el,
    note.el,
    search.el,
    results,
    selectedHeading,
    selectedList,
  );

  const modal = createModal({
    title: 'New transfer',
    description: `Send stock from ${from.name}`,
    size: 'lg',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
    initialFocus: destination.select,
    onClose: () => clearTimeout(searchTimer),
  });
  save.setAttribute('form', formId);
  renderSelected();

  return modal.open();
}
