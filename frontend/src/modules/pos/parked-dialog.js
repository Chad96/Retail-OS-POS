import {
  discardParkedSale,
  listParkedSales,
  parkSale,
  resumeParkedSale,
} from '../../core/api/resources.js';
import { h, replaceChildren } from '../../core/dom/h.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createEmptyState, createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createInput } from '../../components/form/input.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';

const relative = new Intl.RelativeTimeFormat('en-ZA', { numeric: 'auto' });

/** "5 minutes ago", "yesterday": how long a basket has been waiting. */
export function parkedAgo(/** @type {string} */ iso, now = Date.now()) {
  const minutes = Math.round((new Date(iso).getTime() - now) / 60_000);
  if (Math.abs(minutes) < 1) return 'just now';
  if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, 'hour');
  return relative.format(Math.round(hours / 24), 'day');
}

/**
 * Sets the current basket aside. Nothing is charged and no stock moves; it can
 * be picked up again on this till or another one at the same branch.
 *
 * @param {{
 *   cart: ReturnType<typeof import('./cart-store.js').createCartStore>,
 *   branch: { id: string, name: string },
 *   onParked: () => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openParkDialog({ cart, branch, onParked }) {
  const label = createInput({
    label: 'Name (optional)',
    hint: 'Something to recognise it by, for example "Lady in the blue coat".',
    placeholder: 'Lady in the blue coat',
    autocomplete: 'off',
    attrs: { maxlength: 60 },
  });
  const errorSlot = h('div', { 'aria-live': 'polite' });

  const formId = 'park-sale-form';
  const form = h(
    'form',
    { id: formId, class: 'dialog-form', novalidate: true },
    h(
      'p',
      { class: 'text-muted' },
      'The sale is set aside without charging anything. Items are not taken out of stock, and prices are checked again when it is picked up.',
    ),
    label.el,
    errorSlot,
  );

  const park = createButton({
    label: 'Park sale',
    variant: 'primary',
    type: 'submit',
    icon: 'pause',
  });
  park.setAttribute('form', formId);

  const modal = createModal({
    title: 'Park this sale',
    size: 'sm',
    content: form,
    footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), park],
    initialFocus: label.input,
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorSlot.replaceChildren();
    setButtonLoading(park, true);
    try {
      const name = label.getValue().trim();
      await parkSale({
        branchId: branch.id,
        ...(name ? { label: name } : {}),
        ...cart.toRequest(),
      });
      modal.close('parked');
      toast.success('Sale parked', { message: 'Pick it up again from "Parked sales".' });
      onParked();
    } catch (error) {
      setButtonLoading(park, false);
      errorSlot.replaceChildren(
        createAlert({
          tone: 'danger',
          message: describeApiError(error, 'We could not park this sale. Please try again.'),
        }),
      );
    }
  });

  return modal.open();
}

/**
 * The sales set aside at this branch: pick one up, or throw one away.
 *
 * Picking one up needs an empty till (finish or park the current sale first),
 * so nothing in progress is ever overwritten.
 *
 * @param {{
 *   branch: { id: string, name: string },
 *   basketIsEmpty: () => boolean,
 *   onResume: (sale: import('../../core/api/resources.js').ResumedSale, parked: import('../../core/api/resources.js').ParkedSale) => void,
 *   onChanged: (count: number) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openParkedSalesDialog({ branch, basketIsEmpty, onResume, onChanged }) {
  const body = h('div', { class: 'dialog-form' }, createLoadingRegion({ lines: 4 }));
  const close = createButton({ label: 'Close', onClick: () => modal.close('close') });
  const modal = createModal({
    title: 'Parked sales',
    description: `Sales set aside at ${branch.name}.`,
    size: 'md',
    content: body,
    footer: close,
    initialFocus: close,
  });

  /** @param {import('../../core/api/resources.js').ParkedSale} parked */
  const createRow = (parked) => {
    const resume = createButton({
      label: 'Pick up',
      variant: 'primary',
      size: 'sm',
      icon: 'shopping-cart',
      disabled: !basketIsEmpty(),
      onClick: async () => {
        setButtonLoading(resume, true);
        try {
          const sale = await resumeParkedSale(parked.id);
          modal.close('resumed');
          onResume(sale, parked);
        } catch (error) {
          setButtonLoading(resume, false);
          toast.error('Could not pick up this sale', {
            message: describeApiError(error, 'Someone may have picked it up already.'),
          });
          void load();
        }
      },
    });
    const discard = createButton({
      label: `Discard ${parked.label ?? 'this sale'}`,
      icon: 'trash-2',
      iconOnly: true,
      variant: 'ghost',
      size: 'sm',
      onClick: async () => {
        const confirmed = await confirmDialog({
          title: 'Discard this parked sale?',
          message: `${parked.summary}. It will be thrown away and cannot be brought back.`,
          confirmLabel: 'Discard',
          tone: 'danger',
        });
        if (!confirmed) return;
        try {
          await discardParkedSale(parked.id);
          void load();
        } catch (error) {
          toast.error('Could not discard it', {
            message: describeApiError(error, 'Please try again.'),
          });
        }
      },
    });
    return h(
      'li',
      { class: 'parked-row' },
      h(
        'div',
        { class: 'parked-row__info' },
        h('strong', null, parked.label ?? 'Unnamed sale'),
        h('span', { class: 'parked-row__summary' }, parked.summary),
        h(
          'span',
          { class: 'text-muted parked-row__meta' },
          `${parked.itemCount} ${parked.itemCount === 1 ? 'item' : 'items'} - ${parkedAgo(parked.createdAt)}${parked.parkedByName ? ` by ${parked.parkedByName}` : ''}`,
        ),
      ),
      h('div', { class: 'parked-row__actions' }, resume, discard),
    );
  };

  async function load() {
    try {
      const { items } = await listParkedSales(branch.id);
      if (!modal.isOpen()) return;
      onChanged(items.length);
      if (items.length === 0) {
        body.replaceChildren(
          createEmptyState({
            icon: 'shopping-cart',
            title: 'Nothing parked',
            description: 'Park a sale to set it aside while you serve someone else.',
            compact: true,
          }),
        );
        return;
      }
      // The null-safe helper: the native method would print the word "null" for the missing alert.
      replaceChildren(
        body,
        basketIsEmpty()
          ? null
          : createAlert({
              tone: 'info',
              message:
                'Finish or park the current sale before picking one up, so nothing in progress is lost.',
            }),
        h('ul', { class: 'parked-list', 'aria-label': 'Parked sales' }, items.map(createRow)),
      );
    } catch (error) {
      if (!modal.isOpen()) return;
      body.replaceChildren(
        createErrorState({
          title: 'We could not load parked sales',
          description: describeApiError(error, 'Check your connection and try again.'),
          onRetry: () => {
            body.replaceChildren(createLoadingRegion({ lines: 4 }));
            void load();
          },
          compact: true,
        }),
      );
    }
  }

  void load();
  return modal.open();
}
