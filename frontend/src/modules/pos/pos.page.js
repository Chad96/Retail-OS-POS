import { h } from '../../core/dom/h.js';
import { listStock, listTaxCategories } from '../../core/api/resources.js';
import { formatMoney } from '../../core/format/money.js';
import { createButton } from '../../components/button/button.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { toast } from '../../components/toast/toast.js';
import { createCartPanel } from './cart-panel.js';
import { createCartStore } from './cart-store.js';
import { createCatalogue } from './catalogue.js';
import { openDiscountDialog } from './discount-dialog.js';
import { openPayDialog, openSaleCompleteDialog } from './pay-dialog.js';
import './pos.css';

/**
 * The till.
 *
 * Scan or search, tap products into the sale, take payment. The numbers shown
 * are a preview: the server prices every sale itself (prices, VAT, discounts,
 * rounding) and the sale record, receipt and stock all come from that.
 *
 * Keyboard: F2 jumps to the scan box, F9 takes payment, and typing anywhere
 * (as a barcode scanner does) lands in the scan box.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canDiscount = workspace.can('sales.discount');
    const cart = createCartStore();
    /** VAT rate in force for each VAT category, for the price preview. */
    const rates = new Map();
    let destroyed = false;
    let busy = false;

    void listTaxCategories()
      .then((categories) => {
        for (const category of categories) rates.set(category.id, category.currentRateBps ?? 0);
      })
      .catch(() => {
        // The grid still works; items added by scanning carry their own rate.
      });

    const activeBranch = () => {
      const { branches, activeBranchId } = workspace.getState();
      return branches.find((b) => b.id === activeBranchId) ?? null;
    };

    /** How many the branch has counted, so the cart can warn (the sale is still allowed). */
    async function loadAvailability(/** @type {import('./cart-store.js').CartProduct} */ product) {
      const branch = activeBranch();
      if (!product.tracksStock || !branch) return;
      try {
        const stock = await listStock(branch.id, { query: product.sku, pageSize: 5 });
        const found = stock.items.find((item) => item.variantId === product.variantId);
        if (!destroyed) cart.setAvailable(product.variantId, found ? found.quantity : 0);
      } catch {
        // Availability is a courtesy; selling never depends on it.
      }
    }

    const catalogue = createCatalogue({
      rates,
      onAdd: (product) => {
        cart.add(product);
        void loadAvailability(product);
      },
    });

    const cartPanel = createCartPanel({
      cart,
      canDiscount,
      branchName: () => activeBranch()?.name ?? '',
      onCharge: () => void charge(),
      onClear: async () => {
        const confirmed = await confirmDialog({
          title: 'Clear this sale?',
          message: 'Every item is taken off the sale. This cannot be undone.',
          confirmLabel: 'Clear sale',
          tone: 'danger',
        });
        if (confirmed) {
          cart.clear();
          catalogue.focus();
        }
      },
      onLineDiscount: (item, grossCents) =>
        void openDiscountDialog({
          title: `Discount: ${item.name}`,
          description: 'Taken off this item only.',
          baseCents: grossCents,
          current: item.discount,
          askReason: false,
          onApply: (discount) => cart.setLineDiscount(item.variantId, discount),
        }),
      onSaleDiscount: (baseCents) =>
        void openDiscountDialog({
          title: 'Discount the whole sale',
          description: 'Shared across the items in proportion to their price.',
          baseCents,
          current: cart.saleDiscount,
          askReason: true,
          onApply: (discount) => cart.setSaleDiscount(discount),
        }),
    });

    async function charge() {
      if (busy || cart.size === 0) return;
      const branch = activeBranch();
      if (!branch) {
        toast.error('Choose a branch first', {
          message: 'A sale is recorded against a branch. Pick one in the top bar.',
        });
        return;
      }
      busy = true;
      try {
        await openPayDialog({
          cart,
          branch,
          onSold: (result) => {
            void openSaleCompleteDialog({
              result,
              onNewSale: () => {
                cart.clear();
                // On a phone, go back to the products for the next customer.
                root.classList.remove('pos--cart-open');
                catalogue.reload();
                catalogue.focus();
              },
            });
          },
        });
      } finally {
        busy = false;
      }
    }

    // ---- Small screens: the cart is a sheet opened from a bar at the bottom ---
    const viewCart = createButton({
      label: 'View sale',
      variant: 'primary',
      size: 'lg',
      block: true,
      icon: 'shopping-cart',
      className: 'pos__view-cart',
      onClick: () => root.classList.add('pos--cart-open'),
    });
    const closeCart = createButton({
      label: 'Keep selling',
      variant: 'ghost',
      size: 'sm',
      icon: 'arrow-left',
      className: 'pos__close-cart',
      onClick: () => root.classList.remove('pos--cart-open'),
    });
    const syncBar = () => {
      const { lines, totalCents } = cartPanel.summary();
      viewCart
        .querySelector('.btn__label')
        ?.replaceChildren(
          lines === 0 ? 'View sale' : `View sale (${lines}) - ${formatMoney(totalCents)}`,
        );
    };
    const unsubscribeBar = cart.subscribe(syncBar);
    syncBar();

    const root = h(
      'div',
      { class: 'pos' },
      h('h1', { class: 'sr-only', tabindex: '-1', 'data-page-heading': '' }, 'Point of Sale'),
      catalogue.el,
      h('div', { class: 'pos__cart-wrap' }, closeCart, cartPanel.el),
      h('div', { class: 'pos__bar' }, viewCart),
    );

    // ---- Keyboard ------------------------------------------------------------
    /** @param {EventTarget | null} target */
    const isTyping = (target) =>
      target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

    /** @param {KeyboardEvent} event */
    const onKeydown = (event) => {
      if (document.querySelector('dialog[open]')) return; // a dialog has its own keys
      if (event.key === 'F2') {
        event.preventDefault();
        catalogue.focus();
      } else if (event.key === 'F9') {
        event.preventDefault();
        void charge();
      } else if (
        // A barcode scanner types like a keyboard. Characters typed with nothing
        // focused go to the scan box, so the first digit is not lost.
        event.key.length === 1 &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isTyping(event.target) &&
        !(event.target instanceof HTMLButtonElement && event.key === ' ')
      ) {
        catalogue.focus();
      }
    };
    document.addEventListener('keydown', onKeydown);

    // Leaving with items in the basket would lose them: say so.
    const onBeforeUnload = (/** @type {BeforeUnloadEvent} */ event) => {
      if (cart.size > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    outlet.append(root);
    queueMicrotask(() => catalogue.focus());

    return () => {
      destroyed = true;
      document.removeEventListener('keydown', onKeydown);
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsubscribeBar();
      cartPanel.destroy();
      catalogue.destroy();
    };
  },
};
