import { h } from '../../../core/dom/h.js';
import { createButton } from '../../../components/button/button.js';
import { createModal } from '../../../components/overlay/modal.js';
import { createDrawer } from '../../../components/overlay/drawer.js';
import { confirmDialog } from '../../../components/overlay/confirm.js';
import { createInput } from '../../../components/form/input.js';
import { toast } from '../../../components/toast/toast.js';

export function overlaySections() {
  return [
    {
      id: 'dialogs',
      title: 'Modals, drawers & confirmations',
      description:
        'Built on the native dialog element: focus is contained, the page behind is inert, Escape closes and focus returns to the trigger.',
      render: () => {
        const openModal = () => {
          const modal = createModal({
            title: 'Add note to sale',
            description: 'Notes are printed on the customer receipt.',
            content: createInput({ label: 'Note', placeholder: 'e.g. Gift wrap requested' }).el,
            footer: [
              createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }),
              createButton({
                label: 'Save note',
                variant: 'primary',
                onClick: () => modal.close('save'),
              }),
            ],
          });
          void modal.open().then((result) => {
            if (result === 'save') toast.success('Note saved', { message: 'Demo only.' });
          });
        };

        const openDrawer = () => {
          const drawer = createDrawer({
            title: 'Product details',
            description: 'Drawers suit detail and edit panels that keep the list visible.',
            content: h(
              'div',
              { class: 'gallery-stack' },
              createInput({ label: 'Name', value: 'Rooibos tea 80s' }).el,
              createInput({ label: 'Barcode', value: '6001234567890', icon: 'scan-barcode' }).el,
            ),
            footer: [
              createButton({ label: 'Close', onClick: () => drawer.close() }),
              createButton({
                label: 'Save',
                variant: 'primary',
                onClick: () => drawer.close('save'),
              }),
            ],
          });
          void drawer.open();
        };

        const openConfirm = async (/** @type {'default' | 'danger'} */ tone) => {
          const confirmed = await confirmDialog(
            tone === 'danger'
              ? {
                  title: 'Void this sale?',
                  message: 'All items will be removed from the cart. This cannot be undone.',
                  confirmLabel: 'Void sale',
                  tone: 'danger',
                }
              : {
                  title: 'Park this sale?',
                  message: 'You can resume it later from parked sales.',
                  confirmLabel: 'Park sale',
                },
          );
          toast.show({
            title: confirmed ? 'Confirmed' : 'Cancelled',
            tone: confirmed ? 'success' : 'info',
            duration: 2500,
          });
        };

        return h(
          'div',
          { class: 'gallery-row' },
          createButton({ label: 'Open modal', onClick: openModal }),
          createButton({ label: 'Open drawer', onClick: openDrawer }),
          createButton({ label: 'Confirm', onClick: () => void openConfirm('default') }),
          createButton({
            label: 'Destructive confirm',
            variant: 'danger',
            onClick: () => void openConfirm('danger'),
          }),
        );
      },
    },
    {
      id: 'toasts',
      title: 'Notifications',
      description:
        'Toasts pause while hovered or focused. Errors use role="alert"; others are polite status messages.',
      render: () =>
        h(
          'div',
          { class: 'gallery-row' },
          createButton({
            label: 'Info',
            onClick: () =>
              toast.info('Stock count scheduled', { message: 'Starts tomorrow at 07:00.' }),
          }),
          createButton({
            label: 'Success',
            onClick: () => toast.success('Sale completed', { message: 'Receipt sent to printer.' }),
          }),
          createButton({
            label: 'Warning',
            onClick: () =>
              toast.warning('Low stock', { message: '3 products are below their reorder level.' }),
          }),
          createButton({
            label: 'Error',
            onClick: () =>
              toast.error('Payment declined', {
                message: 'Ask the customer for another payment method.',
              }),
          }),
          createButton({
            label: 'Persistent with action',
            onClick: () =>
              toast.show({
                title: 'Update available',
                message: 'A new version is ready.',
                duration: 0,
                action: {
                  label: 'Reload now',
                  onClick: () => toast.info('Demo only — not reloading.'),
                },
              }),
          }),
        ),
    },
  ];
}
