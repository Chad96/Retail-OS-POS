import { h } from '../../core/dom/h.js';
import {
  exportProductsCsv,
  listCategories,
  listProducts,
  listTaxCategories,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { toast } from '../../components/toast/toast.js';
import { openCategoriesDialog } from './categories-dialog.js';
import { openCsvImportDialog } from './csv-import-dialog.js';
import { createProductThumb } from './product-thumb.js';
import { openCreateProductDialog } from './product-dialog.js';
import { unitLabel } from './catalogue-options.js';
import './products.css';

const PAGE_SIZE = 25;
const STATUSES = /** @type {const} */ (['active', 'archived', 'all']);
const SEARCH_DELAY_MS = 300;

/**
 * The product catalogue: search, filter, page through, and open a product.
 * The search term, filters and page live in the address bar, so a list can be
 * bookmarked and the back button returns to it exactly as it was.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canManage = workspace.can('products.manage');
    const canViewCosts = workspace.can('products.view_costs');

    const initialStatus = ctx.query.get('status');
    const state = {
      query: ctx.query.get('q') ?? '',
      categoryId: ctx.query.get('category') ?? '',
      status: /** @type {'active' | 'archived' | 'all'} */ (
        STATUSES.includes(/** @type {any} */ (initialStatus)) ? initialStatus : 'active'
      ),
      page: Math.max(1, Number(ctx.query.get('page')) || 1),
    };

    let destroyed = false;
    let requestId = 0;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let searchTimer;
    /** @type {import('../../core/api/resources.js').Category[]} */
    let categories = [];
    /** @type {import('../../core/api/resources.js').TaxCategory[]} */
    let taxCategories = [];

    // ---- Controls ---------------------------------------------------------
    const search = createInput({
      label: 'Search products',
      hideLabel: true,
      type: 'search',
      icon: 'search',
      placeholder: 'Search by name, SKU or barcode',
      value: state.query,
      autocomplete: 'off',
    });
    const categoryFilter = createSelect({
      label: 'Category',
      hideLabel: true,
      options: [{ value: '', label: 'All categories' }],
      value: state.categoryId,
      onChange: (value) => {
        state.categoryId = value;
        state.page = 1;
        void load();
      },
    });
    const statusFilter = createSelect({
      label: 'Status',
      hideLabel: true,
      options: [
        { value: 'active', label: 'Active products' },
        { value: 'archived', label: 'Archived products' },
        { value: 'all', label: 'All products' },
      ],
      value: state.status,
      onChange: (value) => {
        state.status = /** @type {typeof state.status} */ (value);
        state.page = 1;
        void load();
      },
    });

    search.input.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = search.getValue().trim();
        state.page = 1;
        void load();
      }, SEARCH_DELAY_MS);
    });
    search.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        clearTimeout(searchTimer);
        state.query = search.getValue().trim();
        state.page = 1;
        void load();
      }
    });

    // ---- Results ----------------------------------------------------------
    const table = createTable({
      caption: 'Products',
      loading: true,
      rowKey: (product) => product.id,
      onRowClick: (product) => void ctx.router.navigate(`/products/${product.id}`),
      columns: [
        {
          key: 'name',
          header: 'Product',
          render: (product) =>
            h(
              'div',
              { class: 'product-cell' },
              createProductThumb({ imageUrl: product.imageUrl, size: 'sm' }),
              h(
                'div',
                { class: 'person' },
                h('a', { class: 'person__name', href: `/products/${product.id}` }, product.name),
                h(
                  'span',
                  { class: 'person__email' },
                  product.defaultVariant?.sku ?? 'No variants',
                  product.variantCount > 1 ? ` + ${product.variantCount - 1} more variants` : '',
                ),
              ),
            ),
        },
        { key: 'category', header: 'Category', render: (product) => product.category?.name ?? '-' },
        {
          key: 'price',
          header: 'Price (incl. VAT)',
          align: 'end',
          render: (product) => priceLabel(product),
        },
        { key: 'vat', header: 'VAT', render: (product) => product.taxCategory.name },
        {
          key: 'status',
          header: 'Status',
          render: (product) => {
            const badges = [
              product.isActive
                ? createBadge({ label: 'Active', tone: 'success', dot: true })
                : createBadge({ label: 'Archived', tone: 'neutral', dot: true }),
            ];
            if (!product.trackStock) {
              badges.push(createBadge({ label: 'Stock not tracked', tone: 'neutral' }));
            } else if (product.unit !== 'each') {
              badges.push(createBadge({ label: unitLabel(product.unit), tone: 'neutral' }));
            }
            return h('div', { class: 'badge-row' }, badges);
          },
        },
      ],
    });

    const pagination = createPagination({
      page: state.page,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Products pages',
      onChange: (page) => {
        state.page = page;
        void load();
        document.getElementById('main')?.focus({ preventScroll: false });
      },
    });
    pagination.el.hidden = true;

    const newProductButton = canManage
      ? createButton({
          label: 'New product',
          icon: 'plus',
          variant: 'primary',
          onClick: () => void createProduct(),
        })
      : null;

    // ---- Behaviour --------------------------------------------------------
    const filtersActive = () =>
      state.query !== '' || state.categoryId !== '' || state.status !== 'active';

    const syncUrl = () => {
      const url = new URL(window.location.href);
      const set = (/** @type {string} */ key, /** @type {string} */ value, fallback = '') => {
        if (value && value !== fallback) url.searchParams.set(key, value);
        else url.searchParams.delete(key);
      };
      set('q', state.query);
      set('category', state.categoryId);
      set('status', state.status, 'active');
      set('page', String(state.page), '1');
      window.history.replaceState(null, '', url);
    };

    async function load() {
      const id = ++requestId;
      syncUrl();
      table.setLoading(true);
      table.setEmpty(
        filtersActive()
          ? {
              title: 'No products match',
              description: 'Try a different search, category or status.',
              icon: 'search-x',
            }
          : {
              title: 'No products yet',
              description: canManage
                ? 'Add your first product to start building your catalogue.'
                : 'Products added by your managers will appear here.',
              icon: 'package',
              actions: newProductButton
                ? createButton({
                    label: 'New product',
                    icon: 'plus',
                    variant: 'primary',
                    onClick: () => void createProduct(),
                  })
                : undefined,
            },
      );
      try {
        const result = await listProducts({
          query: state.query,
          categoryId: state.categoryId,
          status: state.status,
          page: state.page,
          pageSize: PAGE_SIZE,
        });
        // A newer request was started while this one was in flight: ignore it.
        if (destroyed || id !== requestId) return;

        // The last page may have emptied (e.g. after archiving): step back.
        if (result.items.length === 0 && result.total > 0 && state.page > 1) {
          state.page = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
          void load();
          return;
        }
        table.setRows(result.items);
        pagination.update({ page: result.page, total: result.total, pageSize: PAGE_SIZE });
        pagination.el.hidden = result.total === 0;
      } catch (error) {
        if (destroyed || id !== requestId) return;
        pagination.el.hidden = true;
        table.setError({
          description: describeApiError(error, 'We could not load your products.'),
          onRetry: () => void load(),
        });
      }
    }

    async function loadReferenceData() {
      try {
        [categories, taxCategories] = await Promise.all([listCategories(), listTaxCategories()]);
      } catch {
        // The list still works without them; dialogs show the problem if it persists.
      }
      if (destroyed) return;
      categoryFilter.select.replaceChildren(
        ...[
          { value: '', label: 'All categories' },
          ...categories.map((c) => ({ value: c.id, label: c.name })),
        ].map((option) => h('option', { value: option.value }, option.label)),
      );
      categoryFilter.setValue(state.categoryId);
    }

    /** Downloads the products matching the status and category filters as a CSV file. */
    async function downloadExport() {
      try {
        const { blob, filename } = await exportProductsCsv({
          status: state.status,
          categoryId: state.categoryId,
        });
        const url = URL.createObjectURL(blob);
        const link = h('a', { href: url, download: filename });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast.success('Export ready', { message: filename, duration: 3000 });
      } catch (error) {
        toast.error('Could not export', { message: describeApiError(error) });
      }
    }

    async function createProduct() {
      if (taxCategories.length === 0) await loadReferenceData();
      void openCreateProductDialog({
        categories,
        taxCategories,
        canViewCosts,
        onCreated: (result) => void ctx.router.navigate(`/products/${result.productId}`),
      });
    }

    outlet.append(
      h(
        'div',
        { class: 'page' },
        createPageHeader({
          title: 'Products',
          description: 'Everything you sell, with prices, VAT and barcodes.',
          actions: [
            createButton({
              label: 'Export CSV',
              icon: 'download',
              onClick: () => void downloadExport(),
            }),
            ...(canManage
              ? [
                  createButton({
                    label: 'Import CSV',
                    icon: 'upload',
                    onClick: () => void openCsvImportDialog({ onImported: () => void load() }),
                  }),
                  createButton({
                    label: 'Categories',
                    icon: 'boxes',
                    onClick: () =>
                      void openCategoriesDialog({ onChanged: () => void loadReferenceData() }),
                  }),
                  newProductButton,
                ]
              : []),
          ],
        }),
        h(
          'div',
          { class: 'toolbar', role: 'search' },
          h('div', { class: 'toolbar__search' }, search.el),
          categoryFilter.el,
          statusFilter.el,
        ),
        table.el,
        pagination.el,
      ),
    );

    void loadReferenceData();
    void load();

    return () => {
      destroyed = true;
      clearTimeout(searchTimer);
    };
  },
};

/** "R 49,99", or "From R 49,99" when variants have different prices. */
function priceLabel(/** @type {import('../../core/api/resources.js').ProductSummary} */ product) {
  if (product.priceFromCents === null) return '-';
  if (product.priceToCents !== null && product.priceToCents !== product.priceFromCents) {
    return `From ${formatMoney(product.priceFromCents)}`;
  }
  return formatMoney(product.priceFromCents);
}
