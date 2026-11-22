import { h } from '../../core/dom/h.js';
import { getProduct } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createButton } from '../../components/button/button.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createModal } from '../../components/overlay/modal.js';

/**
 * A product with several variants (sizes, colours): pick which one to sell.
 *
 * @param {{
 *   productId: string,
 *   productName: string,
 *   onPick: (choice: { product: import('../../core/api/resources.js').ProductDetail, variant: import('../../core/api/resources.js').Variant }) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openVariantPicker({ productId, productName, onPick }) {
  const body = h('div', { class: 'variant-picker' });

  async function load() {
    body.replaceChildren(createLoadingRegion({ lines: 3, label: 'Loading options' }));
    try {
      const product = await getProduct(productId);
      const variants = product.variants.filter((v) => v.isActive);
      body.replaceChildren(
        variants.length === 0
          ? h('p', { class: 'text-muted' }, 'None of the options of this product can be sold.')
          : h(
              'ul',
              { class: 'variant-picker__list' },
              variants.map((variant) =>
                h(
                  'li',
                  null,
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'variant-picker__option',
                      onClick: () => {
                        modal.close('picked');
                        onPick({ product, variant });
                      },
                    },
                    h('span', { class: 'variant-picker__name' }, variant.name || product.name),
                    h('span', { class: 'variant-picker__sku text-muted' }, variant.sku),
                    h(
                      'span',
                      { class: 'variant-picker__price tabular-nums' },
                      formatMoney(variant.sellingPriceCents),
                    ),
                  ),
                ),
              ),
            ),
      );
    } catch (error) {
      body.replaceChildren(
        createErrorState({
          title: 'Could not load the options',
          description: describeApiError(error),
          onRetry: () => void load(),
          compact: true,
        }),
      );
    }
  }
  void load();

  const modal = createModal({
    title: productName,
    description: 'Choose which one to add to the sale.',
    content: body,
    footer: createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }),
  });
  return modal.open();
}
