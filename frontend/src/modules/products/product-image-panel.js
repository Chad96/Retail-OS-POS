import { h } from '../../core/dom/h.js';
import { removeProductImage, uploadProductImage } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { toast } from '../../components/toast/toast.js';
import { createProductThumb } from './product-thumb.js';
import './products.css';

const ACCEPT = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * The product's main picture, with upload, replace and remove for people who
 * manage products. The browser only does a quick check (type and size) to save
 * a round trip; the server checks and shrinks the picture itself.
 *
 * @param {{
 *   product: { id: string, name: string, imageUrl: string | null },
 *   canManage: boolean,
 *   onChanged: () => void,
 * }} options
 */
export function createProductImagePanel({ product, canManage, onChanged }) {
  const hasImage = product.imageUrl !== null;
  const status = h('p', { class: 'image-panel__status text-muted', 'aria-live': 'polite' });

  const input = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'file',
      class: 'sr-only',
      accept: ACCEPT.join(','),
      tabindex: '-1',
      'aria-label': `Choose a picture for ${product.name}`,
      onChange: () => void choose(),
    })
  );

  const upload = /** @type {HTMLButtonElement} */ (
    createButton({
      label: hasImage ? 'Replace picture' : 'Upload picture',
      icon: 'upload',
      onClick: () => input.click(),
    })
  );

  async function choose() {
    const file = input.files?.[0];
    input.value = ''; // so choosing the same file again still triggers a change
    if (!file) return;
    if (!ACCEPT.includes(file.type)) {
      status.textContent = 'Choose a JPEG, PNG or WebP picture.';
      return;
    }
    if (file.size > MAX_BYTES) {
      status.textContent = 'That picture is larger than 5 MB. Choose a smaller one.';
      return;
    }
    status.textContent = '';
    setButtonLoading(upload, true);
    try {
      await uploadProductImage(product.id, file);
      toast.success(hasImage ? 'Picture replaced' : 'Picture added', { duration: 2500 });
      onChanged();
    } catch (error) {
      setButtonLoading(upload, false);
      status.textContent = describeApiError(error);
    }
  }

  async function remove() {
    const confirmed = await confirmDialog({
      title: 'Remove this picture?',
      message: `${product.name} will show a placeholder instead. You can upload a new picture any time.`,
      confirmLabel: 'Remove picture',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await removeProductImage(product.id);
      toast.success('Picture removed', { duration: 2500 });
      onChanged();
    } catch (error) {
      toast.error('Could not remove the picture', { message: describeApiError(error) });
    }
  }

  return h(
    'div',
    { class: 'image-panel' },
    createProductThumb({
      imageUrl: product.imageUrl,
      size: 'lg',
      alt: hasImage ? `Picture of ${product.name}` : `No picture for ${product.name}`,
    }),
    canManage
      ? h(
          'div',
          { class: 'image-panel__actions' },
          upload,
          input,
          hasImage
            ? createButton({
                label: 'Remove picture',
                variant: 'ghost',
                onClick: () => void remove(),
              })
            : null,
          h('p', { class: 'image-panel__hint text-muted' }, 'JPEG, PNG or WebP, up to 5 MB.'),
          status,
        )
      : null,
  );
}
