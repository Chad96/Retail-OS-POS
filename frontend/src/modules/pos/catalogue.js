import { h } from '../../core/dom/h.js';
import { listCategories, listProducts, lookupVariant } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createEmptyState, createErrorState } from '../../components/feedback/empty-state.js';
import { createInput } from '../../components/form/input.js';
import { createSkeleton } from '../../components/feedback/skeleton.js';
import { toast } from '../../components/toast/toast.js';
import { createProductThumb } from '../products/product-thumb.js';
import { openVariantPicker } from './variant-picker.js';
import './pos.css';

const PAGE_SIZE = 30;
const SEARCH_DELAY_MS = 250;

/**
 * The product grid and the scan/search box.
 *
 * A keyboard-wedge barcode scanner types the code like a keyboard and presses
 * Enter, so the box handles scanning and searching the same way: Enter looks
 * for an exact barcode or SKU first and adds that item; otherwise it searches
 * by name.
 *
 * @param {{
 *   rates: Map<string, number>,
 *   onAdd: (product: import('./cart-store.js').CartProduct) => void,
 * }} options
 */
export function createCatalogue({ rates, onAdd }) {
  let query = '';
  let categoryId = '';
  let requestId = 0;
  let destroyed = false;
  /**
   * Set while the till is offline: the items come from the catalogue kept on this device.
   * @type {import('../../core/offline/offline-service.js').OfflineService | null}
   */
  let offlineSource = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  const search = createInput({
    label: 'Scan or search products',
    hideLabel: true,
    type: 'search',
    icon: 'scan-barcode',
    size: 'lg',
    placeholder: 'Scan a barcode or search products',
    autocomplete: 'off',
    attrs: { enterkeyhint: 'search' },
  });
  const chips = h('div', { class: 'pos__chips', role: 'group', 'aria-label': 'Categories' });
  const grid = h('div', { class: 'pos__grid', 'aria-live': 'polite', 'aria-busy': 'false' });

  /** @param {import('../../core/api/resources.js').ProductSummary} product */
  function addSummary(product) {
    if (!product.defaultVariant) {
      toast.error('Nothing to sell', { message: `${product.name} has no variants.` });
      return;
    }
    if (product.variantCount > 1) {
      void openVariantPicker({
        productId: product.id,
        productName: product.name,
        onPick: ({ product: full, variant }) =>
          onAdd({
            variantId: variant.id,
            productId: full.id,
            name: variant.name ? `${full.name} - ${variant.name}` : full.name,
            sku: variant.sku,
            unit: full.unit,
            unitPriceCents: variant.sellingPriceCents,
            rateBps: full.taxCategory.currentRateBps ?? 0,
            tracksStock: full.trackStock,
            imageUrl: full.imageUrl,
          }),
      });
      return;
    }
    onAdd({
      variantId: product.defaultVariant.id,
      productId: product.id,
      name: product.name,
      sku: product.defaultVariant.sku,
      unit: product.unit,
      unitPriceCents: product.defaultVariant.sellingPriceCents,
      rateBps: rates.get(product.taxCategory.id) ?? 0,
      tracksStock: product.trackStock,
      imageUrl: product.imageUrl,
    });
  }

  /** @param {import('../../core/api/resources.js').ProductSummary} product */
  const tile = (product) => {
    const price =
      product.priceFromCents === null
        ? '-'
        : product.priceToCents !== null && product.priceToCents !== product.priceFromCents
          ? `From ${formatMoney(product.priceFromCents)}`
          : formatMoney(product.priceFromCents);
    return h(
      'button',
      {
        type: 'button',
        class: 'pos-tile',
        'aria-label': `Add ${product.name}, ${price}`,
        disabled: !product.defaultVariant,
        onClick: () => addSummary(product),
      },
      createProductThumb({ imageUrl: product.imageUrl, size: 'md' }),
      h('span', { class: 'pos-tile__name' }, product.name),
      h('span', { class: 'pos-tile__price tabular-nums' }, price),
      product.variantCount > 1
        ? h('span', { class: 'pos-tile__more text-muted' }, `${product.variantCount} options`)
        : null,
    );
  };

  /** @param {import('../../core/offline/catalogue-cache.js').SnapshotItem} item */
  const toCartProduct = (item) => ({
    variantId: item.variantId,
    productId: item.productId,
    name: item.variantName ? `${item.name} - ${item.variantName}` : item.name,
    sku: item.sku,
    unit: item.unit,
    unitPriceCents: item.priceCents,
    rateBps: item.rateBps,
    tracksStock: item.tracksStock,
  });

  /** @param {import('../../core/offline/catalogue-cache.js').SnapshotItem} item */
  const offlineTile = (item) => {
    const product = toCartProduct(item);
    return h(
      'button',
      {
        type: 'button',
        class: 'pos-tile',
        'aria-label': `Add ${product.name}, ${formatMoney(item.priceCents)}`,
        onClick: () => onAdd(product),
      },
      createProductThumb({ imageUrl: undefined, size: 'md' }),
      h('span', { class: 'pos-tile__name' }, product.name),
      h('span', { class: 'pos-tile__price tabular-nums' }, formatMoney(item.priceCents)),
    );
  };

  /** The grid while offline, from the catalogue kept on this device. @param {number} id */
  async function loadOffline(id) {
    const source = offlineSource;
    if (!source) return;
    const items = query
      ? await source.search(query, PAGE_SIZE)
      : await source.list(PAGE_SIZE, categoryId);
    if (destroyed || id !== requestId) return;
    grid.setAttribute('aria-busy', 'false');
    if (items.length === 0) {
      grid.className = 'pos__grid pos__grid--empty';
      grid.replaceChildren(
        createEmptyState({
          icon: 'search-x',
          title: 'No products match',
          description: query
            ? `Nothing found for "${query}" in the catalogue on this device.`
            : 'The catalogue on this device has no products here.',
          headingLevel: 'h2',
        }),
      );
      return;
    }
    grid.className = 'pos__grid';
    grid.replaceChildren(...items.map(offlineTile));
  }

  async function load() {
    const id = ++requestId;
    if (offlineSource) {
      grid.setAttribute('aria-busy', 'true');
      await loadOffline(id);
      return;
    }
    grid.setAttribute('aria-busy', 'true');
    grid.className = 'pos__grid pos__grid--loading';
    grid.replaceChildren(
      ...Array.from({ length: 8 }, () =>
        h('div', { class: 'pos-tile pos-tile--skeleton' }, createSkeleton({ width: '100%' })),
      ),
    );
    try {
      const result = await listProducts({
        query,
        categoryId,
        status: 'active',
        pageSize: PAGE_SIZE,
      });
      if (destroyed || id !== requestId) return;
      grid.setAttribute('aria-busy', 'false');
      if (result.items.length === 0) {
        grid.className = 'pos__grid pos__grid--empty';
        grid.replaceChildren(
          query || categoryId
            ? createEmptyState({
                icon: 'search-x',
                title: 'No products match',
                description: query
                  ? `Nothing found for "${query}". Check the spelling, or scan the barcode.`
                  : 'There are no products in this category.',
                headingLevel: 'h2',
              })
            : createEmptyState({
                icon: 'package',
                title: 'No products to sell yet',
                description: 'Add products under Products, and they appear here ready to sell.',
                headingLevel: 'h2',
              }),
        );
        return;
      }
      grid.className = 'pos__grid';
      grid.replaceChildren(...result.items.map(tile));
    } catch (error) {
      if (destroyed || id !== requestId) return;
      grid.setAttribute('aria-busy', 'false');
      grid.className = 'pos__grid pos__grid--empty';
      grid.replaceChildren(
        createErrorState({
          title: 'Could not load products',
          description: describeApiError(error),
          onRetry: () => void load(),
          compact: true,
        }),
      );
    }
  }

  function renderChips(/** @type {import('../../core/api/resources.js').Category[]} */ categories) {
    const chip = (/** @type {string} */ id, /** @type {string} */ label) =>
      h(
        'button',
        {
          type: 'button',
          class: ['pos-chip', { 'is-active': id === categoryId }],
          'aria-pressed': String(id === categoryId),
          onClick: () => {
            categoryId = id;
            renderChips(categories);
            void load();
          },
        },
        label,
      );
    chips.replaceChildren(chip('', 'All'), ...categories.map((c) => chip(c.id, c.name)));
  }

  /**
   * Enter: an exact barcode or SKU adds that item; anything else searches by name.
   *
   * The code is taken and the box cleared straight away, BEFORE the lookup. A
   * scanner types the next code long before this lookup returns; clearing the
   * box afterwards would wipe that next code and the scan would be lost. Every
   * Enter therefore handles exactly the code it was pressed for.
   */
  async function submit() {
    clearTimeout(timer);
    const code = search.getValue().trim();
    if (code === '') return;
    search.setValue('');
    const hadSearch = query !== '';
    query = '';
    if (hadSearch) void load(); // back to the full grid, since the box is empty

    if (offlineSource) {
      const item = await offlineSource.findByCode(code);
      if (item) {
        onAdd(toCartProduct(item));
        return;
      }
    } else {
      try {
        const found = await lookupVariant(code);
        if (found) {
          if (!found.variant.isActive || !found.product.isActive) {
            toast.error('Not for sale', {
              message: `${found.product.name} can no longer be sold.`,
            });
          } else {
            onAdd({
              variantId: found.variant.id,
              productId: found.product.id,
              name: found.variant.name
                ? `${found.product.name} - ${found.variant.name}`
                : found.product.name,
              sku: found.variant.sku,
              unit: found.product.unit,
              unitPriceCents: found.variant.sellingPriceCents,
              rateBps: found.variant.vat.rateBps ?? 0,
              tracksStock: found.product.trackStock,
            });
          }
          return;
        }
      } catch (error) {
        toast.error('Could not look that up', { message: describeApiError(error) });
        return;
      }
    }

    // Nothing has this barcode or SKU: show matching names instead, unless the
    // person has already started typing something else.
    if (search.getValue().trim() === '') {
      search.setValue(code);
      query = code;
      void load();
    }
  }

  search.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
  });
  search.input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      query = search.getValue().trim();
      void load();
    }, SEARCH_DELAY_MS);
  });

  // Categories are a convenience: the grid works without them.
  void listCategories()
    .then((categories) => {
      if (!destroyed) renderChips(categories);
    })
    .catch(() => {
      if (!destroyed) renderChips([]);
    });
  renderChips([]);
  void load();

  return {
    el: h(
      'section',
      { class: 'pos__catalogue', 'aria-label': 'Products' },
      h('div', { class: 'pos__search' }, search.el),
      chips,
      grid,
    ),
    focus: () => search.focus(),
    /**
     * Switches between the live catalogue and the one kept on this device (while offline).
     * @param {import('../../core/offline/offline-service.js').OfflineService | null} source
     */
    async setOffline(source) {
      if (source === offlineSource) return;
      offlineSource = source;
      categoryId = '';
      if (source) {
        const names = await source.categories();
        renderChips(names.map((name) => ({ id: name, name })));
      } else {
        try {
          renderChips(await listCategories());
        } catch {
          renderChips([]);
        }
      }
      void load();
    },
    /** Reloads the grid (after a sale, prices or stock may have changed). */
    reload: () => void load(),
    destroy() {
      destroyed = true;
      clearTimeout(timer);
    },
  };
}
