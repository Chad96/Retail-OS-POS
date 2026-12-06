import { h } from '../../core/dom/h.js';
import {
  getProduct,
  listCategories,
  listTaxCategories,
  updateProduct,
  updateVariant,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { formatBps } from '../../core/format/percent.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createTable } from '../../components/table/table.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { icon } from '../../components/icon/icon.js';
import { toast } from '../../components/toast/toast.js';
import { unitLabel } from './catalogue-options.js';
import { openCostHistoryDialog } from './cost-history-dialog.js';
import { openEditProductDialog } from './product-dialog.js';
import { createProductImagePanel } from './product-image-panel.js';
import { openVariantDialog } from './variant-dialog.js';
import './products.css';

/**
 * One product: its details, variants, prices, VAT and barcodes.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const productId = ctx.params.productId;
    const canManage = workspace.can('products.manage');
    const canViewCosts = workspace.can('products.view_costs');
    let destroyed = false;

    const root = h('div', { class: 'page' });
    outlet.append(root);

    const backLink = h(
      'a',
      { class: 'back-link', href: '/products' },
      icon('arrow-left', { size: 14 }),
      'All products',
    );

    async function load() {
      root.replaceChildren(backLink, createLoadingRegion({ lines: 5, label: 'Loading product' }));
      try {
        const product = await getProduct(productId);
        if (destroyed) return;
        renderProduct(product);
      } catch (error) {
        if (destroyed) return;
        const missing = error instanceof Error && 'status' in error && error.status === 404;
        root.replaceChildren(
          backLink,
          createErrorState({
            title: missing ? 'Product not found' : 'Could not load this product',
            description: missing
              ? 'It may have been removed, or it belongs to a different business.'
              : describeApiError(error),
            onRetry: missing ? undefined : () => void load(),
          }),
        );
      }
    }

    /** @param {import('../../core/api/resources.js').ProductDetail} product */
    function renderProduct(product) {
      const edit = async () => {
        const [categories, taxCategories] = await Promise.all([
          listCategories(true).catch(() => []),
          listTaxCategories().catch(() => []),
        ]);
        void openEditProductDialog({
          product,
          categories,
          taxCategories,
          onSaved: () => void load(),
        });
      };

      const toggleArchive = async () => {
        if (product.isActive) {
          const ok = await confirmDialog({
            title: `Archive ${product.name}?`,
            message:
              'It will no longer appear at the till or in searches. Its history is kept and you can restore it any time.',
            confirmLabel: 'Archive product',
            tone: 'danger',
          });
          if (!ok) return;
        }
        try {
          await updateProduct(product.id, { isActive: !product.isActive });
          toast.success(product.isActive ? 'Product archived' : 'Product restored', {
            duration: 2500,
          });
          void load();
        } catch (error) {
          toast.error('Could not update the product', { message: describeApiError(error) });
        }
      };

      /** @param {import('../../core/api/resources.js').Variant} variant */
      const toggleVariant = async (variant) => {
        try {
          await updateVariant(variant.id, { isActive: !variant.isActive });
          void load();
        } catch (error) {
          toast.error('Could not update the variant', { message: describeApiError(error) });
        }
      };

      const addVariantButton = () =>
        createButton({
          label: 'Add variant',
          icon: 'plus',
          onClick: () =>
            void openVariantDialog({
              product,
              canViewCosts,
              onChanged: () => void load(),
            }),
        });

      /** @type {import('../../components/table/table.js').Column<import('../../core/api/resources.js').Variant>[]} */
      const columns = [
        {
          key: 'name',
          header: 'Variant',
          render: (variant) =>
            h(
              'div',
              { class: 'person' },
              h('span', { class: 'person__name' }, variant.name || product.name),
              h('span', { class: 'person__email' }, variant.sku),
            ),
        },
        {
          key: 'barcodes',
          header: 'Barcodes',
          render: (variant) =>
            variant.barcodes.length === 0
              ? '-'
              : h(
                  'div',
                  { class: 'barcode-chips' },
                  variant.barcodes.map((barcode) => h('code', null, barcode.code)),
                ),
        },
        {
          key: 'price',
          header: 'Price (incl. VAT)',
          align: 'end',
          render: (variant) => formatMoney(variant.sellingPriceCents),
        },
        {
          key: 'vat',
          header: 'VAT in price',
          align: 'end',
          render: (variant) => formatMoney(variant.vat.amountCents),
        },
      ];
      if (canViewCosts) {
        columns.push({
          key: 'cost',
          header: 'Cost',
          align: 'end',
          render: (variant) =>
            variant.costPriceCents === null ? '-' : formatMoney(variant.costPriceCents),
        });
      }
      columns.push({
        key: 'status',
        header: 'Status',
        render: (variant) => {
          const badges = [
            variant.isActive
              ? createBadge({ label: 'Active', tone: 'success', dot: true })
              : createBadge({ label: 'Inactive', tone: 'neutral', dot: true }),
          ];
          if (variant.isDefault) badges.push(createBadge({ label: 'Default', tone: 'neutral' }));
          return h('div', { class: 'badge-row' }, badges);
        },
      });
      if (canViewCosts) {
        columns.push({
          key: 'history',
          header: 'Cost history',
          hideHeader: true,
          align: 'end',
          render: (variant) =>
            createButton({
              label: `Cost history for ${variant.name || variant.sku}`,
              icon: 'clock',
              iconOnly: true,
              variant: 'ghost',
              size: 'sm',
              onClick: () =>
                void openCostHistoryDialog({
                  variantId: variant.id,
                  name: variant.name || variant.sku,
                }),
            }),
        });
      }
      if (canManage) {
        columns.push({
          key: 'actions',
          header: 'Actions',
          hideHeader: true,
          align: 'end',
          render: (variant) =>
            h(
              'div',
              { class: 'badge-row' },
              createButton({
                label: `Edit ${variant.name || variant.sku}`,
                icon: 'pencil',
                iconOnly: true,
                variant: 'ghost',
                size: 'sm',
                onClick: () =>
                  void openVariantDialog({
                    product,
                    variant,
                    canViewCosts,
                    onChanged: () => void load(),
                  }),
              }),
              variant.isDefault
                ? null
                : createButton({
                    label: variant.isActive
                      ? `Deactivate ${variant.name || variant.sku}`
                      : `Activate ${variant.name || variant.sku}`,
                    variant: 'ghost',
                    size: 'sm',
                    onClick: () => void toggleVariant(variant),
                  }),
            ),
        });
      }

      const table = createTable({
        caption: `Variants of ${product.name}`,
        columns,
        rows: product.variants,
        rowKey: (variant) => variant.id,
        empty: { title: 'No variants', icon: 'package' },
      });

      const summaryItem = (
        /** @type {string} */ term,
        /** @type {import('../../core/dom/h.js').Child} */ value,
      ) => h('div', { class: 'detail-summary__item' }, h('dt', null, term), h('dd', null, value));

      const vat = product.taxCategory;
      const vatText =
        vat.currentRateBps === null ? vat.name : `${vat.name} (${formatBps(vat.currentRateBps)})`;

      root.replaceChildren(
        backLink,
        createPageHeader({
          title: product.name,
          description: product.isActive ? undefined : 'This product is archived.',
          actions: canManage
            ? [
                createButton({ label: 'Edit product', icon: 'pencil', onClick: () => void edit() }),
                createButton({
                  label: product.isActive ? 'Archive' : 'Restore',
                  variant: product.isActive ? 'danger' : 'primary',
                  onClick: () => void toggleArchive(),
                }),
              ]
            : null,
        }),
        h(
          'div',
          { class: 'detail-stack' },
          h(
            'section',
            { class: 'surface', 'aria-labelledby': 'details-title' },
            h(
              'div',
              { class: 'surface__header' },
              h('h2', { class: 'surface__title', id: 'details-title' }, 'Details'),
            ),
            h(
              'div',
              { class: 'surface__body detail-with-image' },
              createProductImagePanel({ product, canManage, onChanged: () => void load() }),
              h(
                'div',
                { class: 'detail-with-image__text' },
                h(
                  'dl',
                  { class: 'detail-summary' },
                  summaryItem('Category', product.category?.name ?? 'No category'),
                  summaryItem('VAT category', vatText),
                  summaryItem('Sold by', unitLabel(product.unit)),
                  summaryItem('Stock', product.trackStock ? 'Tracked' : 'Not tracked'),
                ),
                product.description
                  ? h('p', { class: 'detail-description' }, product.description)
                  : null,
              ),
            ),
          ),
          h(
            'section',
            { class: 'surface', 'aria-labelledby': 'variants-title' },
            h(
              'div',
              { class: 'surface__header' },
              h('h2', { class: 'surface__title', id: 'variants-title' }, 'Variants and prices'),
              canManage ? addVariantButton() : null,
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
