import { h } from '../../core/dom/h.js';
import {
  enrolCustomerInLoyalty,
  getCurrentShift,
  getLoyalty,
  listParkedSales,
  listRegisters,
  listStock,
  listTaxCategories,
} from '../../core/api/resources.js';
import { formatMoney } from '../../core/format/money.js';
import { createButton } from '../../components/button/button.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { toast } from '../../components/toast/toast.js';
import { createCartPanel } from './cart-panel.js';
import { createCartStore } from './cart-store.js';
import { createCatalogue } from './catalogue.js';
import { openDiscountDialog } from './discount-dialog.js';
import { openRewardPickerDialog } from './reward-picker-dialog.js';
import { openCustomerPickerDialog } from '../customers/customer-picker-dialog.js';
import { openCloseShiftDialog } from '../registers/close-shift-dialog.js';
import { openOpenShiftDialog } from '../registers/open-shift-dialog.js';
import { openParkDialog, openParkedSalesDialog } from './parked-dialog.js';
import { openOfflinePayDialog, openOfflineSaleCompleteDialog } from './offline-sale-dialogs.js';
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
    const { workspace, offline, status } = ctx.services;
    const canDiscount = workspace.can('sales.discount');
    const cart = createCartStore();
    /**
     * Set when the till was opened to ring up the replacement in an exchange: it is
     * kept on the sale so the two records can be matched up.
     * @type {string | null}
     */
    let exchangeNote = null;
    const exchangeFor = ctx.query.get('exchange');
    const exchangeInvoice = ctx.query.get('invoice');
    if (exchangeFor && /^[A-Za-z0-9-]{1,30}$/.test(exchangeFor)) {
      exchangeNote =
        exchangeInvoice && /^[A-Za-z0-9-]{1,30}$/.test(exchangeInvoice)
          ? `Exchange for ${exchangeInvoice} (credit note ${exchangeFor})`
          : `Exchange (credit note ${exchangeFor})`;
    }
    /**
     * Whether loyalty is on and its rewards, once known (null until loaded or when the person may not see it).
     * @type {import('../../core/api/resources.js').Loyalty | null}
     */
    let loyalty = null;
    /** VAT rate in force for each VAT category, for the price preview. */
    const rates = new Map();
    let destroyed = false;
    let busy = false;
    /** True while the till has no connection and may sell from the catalogue kept on this device. */
    let offlineMode = false;

    if (workspace.can('loyalty.view')) {
      void getLoyalty()
        .then((result) => {
          loyalty = result;
          cartPanel.refreshCustomer();
        })
        .catch(() => {
          // Loyalty stays out of the way: the till sells exactly as before.
        });
    }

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

    /**
     * Whether selling at this branch needs an open register, and the person's own open
     * shift. The server enforces it; this only helps the person get there.
     * @type {{ required: boolean, shift: import('../../core/api/resources.js').Shift | null }}
     */
    let shiftState = { required: false, shift: null };
    let promptedFor = '';

    function syncRegister() {
      const label = shiftState.shift ? shiftState.shift.register.name : 'Open register';
      cartPanel.setRegister({ visible: shiftState.required, label });
      cartPanel.render();
    }

    async function refreshShift() {
      const branch = activeBranch();
      if (!branch) return;
      try {
        const state = await getCurrentShift(branch.id);
        if (destroyed || branch.id !== activeBranch()?.id) return;
        shiftState = state;
        syncRegister();
        // A branch with registers needs one open: offer it once as the till loads.
        if (state.required && !state.shift && promptedFor !== branch.id) {
          promptedFor = branch.id;
          void promptOpenRegister();
        }
      } catch {
        // Not knowing is fine: the server still refuses a sale that needs a shift.
      }
    }

    /** Asks which register to open. Resolves true once one is open. */
    async function promptOpenRegister() {
      const branch = activeBranch();
      if (!branch) return false;
      let registers;
      try {
        registers = await listRegisters(branch.id);
      } catch {
        toast.error('Could not load the registers', {
          message: 'Check your connection and try again.',
        });
        return false;
      }
      return new Promise((resolve) => {
        void openOpenShiftDialog({
          branch,
          registers,
          onOpened: (shift) => {
            shiftState = { required: true, shift };
            syncRegister();
            resolve(true);
          },
        }).then(() => resolve(false));
      });
    }

    /** The sales set aside at this branch, for the "Parked sales" button. */
    async function refreshParkedCount() {
      const branch = activeBranch();
      if (!branch) return;
      try {
        const { items } = await listParkedSales(branch.id);
        if (!destroyed) cartPanel.setParkedCount(items.length);
      } catch {
        // The count is a courtesy; the list itself reports a failure when opened.
      }
    }

    /**
     * Puts a parked sale back in the basket, at today's prices. Items that can no
     * longer be sold are left out, and the cashier is told which sale it was.
     *
     * @param {import('../../core/api/resources.js').ResumedSale} sale
     * @param {import('../../core/api/resources.js').ParkedSale} parked
     */
    function resumeIntoCart(sale, parked) {
      const lines = sale.lines.filter((line) => line.product !== null);
      const left = sale.lines.length - lines.length;
      /** @type {import('./cart-store.js').CartProduct[]} */
      const products = [];
      cart.restore({
        lines: lines.map((line) => {
          const product = /** @type {NonNullable<typeof line.product>} */ (line.product);
          const cartProduct = {
            variantId: line.variantId,
            productId: product.productId,
            name: product.name,
            sku: product.sku,
            unit: product.unit,
            unitPriceCents: product.unitPriceCents,
            rateBps: product.rateBps,
            tracksStock: product.tracksStock,
            imageUrl: product.imageUrl,
          };
          products.push(cartProduct);
          return {
            product: cartProduct,
            quantity: line.quantity,
            discount: canDiscount ? (line.discount ?? null) : null,
          };
        }),
        discount: canDiscount ? (sale.discount ?? null) : null,
      });
      products.forEach((product) => void loadAvailability(product));
      void refreshParkedCount();

      const hadDiscount = Boolean(sale.discount) || sale.lines.some((line) => line.discount);
      if (left > 0) {
        toast.warning(`${left} ${left === 1 ? 'item' : 'items'} could not be picked up`, {
          message: `They can no longer be sold. The sale was: ${parked.summary}`,
          duration: 12000,
        });
      }
      if (hadDiscount && !canDiscount) {
        toast.info('Discounts were not kept', {
          message: 'Only owners and managers can give discounts.',
        });
      }
      toast.info('Parked sale picked up', {
        message: 'Prices and VAT are as they are today.',
      });
      catalogue.focus();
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
      branchName: () => {
        const name = activeBranch()?.name ?? '';
        return shiftState.shift && name ? `${name} - ${shiftState.shift.register.name}` : name;
      },
      onCharge: () => void charge(),
      canPickCustomer: workspace.can('customers.view'),
      loyalty: () => loyalty,
      canJoinLoyalty: workspace.can('customers.create'),
      onJoinLoyalty: () => {
        const customer = cart.customer;
        if (!customer) return;
        void confirmDialog({
          title: `Add ${customer.name} to loyalty?`,
          message:
            'Only do this if the customer has agreed. Their purchases will then earn points they can spend on rewards, and we record that they agreed.',
          confirmLabel: 'They agreed',
        }).then(async (ok) => {
          if (!ok) return;
          try {
            const joined = await enrolCustomerInLoyalty(customer.id);
            cart.setCustomer({
              id: joined.id,
              name: joined.name,
              loyaltyEnrolled: joined.loyaltyEnrolled,
              loyaltyPoints: joined.loyaltyPoints,
            });
            toast.success('Joined loyalty', { message: joined.name });
          } catch (error) {
            toast.error('Could not add them to loyalty', {
              message: error instanceof Error ? error.message : 'Please try again.',
            });
          }
        });
      },
      onRedeem: () => {
        const customer = cart.customer;
        if (!customer || !loyalty) return;
        void openRewardPickerDialog({
          customer,
          rewards: loyalty.rewards.filter((reward) => reward.isActive),
          onPick: (reward) => cart.setReward(reward),
        });
      },
      onCustomer: () =>
        void openCustomerPickerDialog({
          canCreate: workspace.can('customers.create'),
          onPick: (customer) => cart.setCustomer(customer),
          ...(cart.customer ? { onClear: () => cart.setCustomer(null) } : {}),
        }),
      onPark: () => {
        const branch = activeBranch();
        if (!branch || cart.size === 0) return;
        void openParkDialog({
          cart,
          branch,
          onParked: () => {
            cart.clear();
            root.classList.remove('pos--cart-open');
            void refreshParkedCount();
            catalogue.focus();
          },
        });
      },
      onRegister: () => {
        if (offlineMode || isDisconnected()) {
          toast.error('You are offline', {
            message: 'A register can only be opened or closed while connected.',
          });
          return;
        }
        const shift = shiftState.shift;
        if (!shift) {
          void promptOpenRegister();
          return;
        }
        void openCloseShiftDialog({
          shift,
          offline,
          onClosed: () => {
            shiftState = { required: shiftState.required, shift: null };
            syncRegister();
          },
        });
      },
      onShowParked: () => {
        const branch = activeBranch();
        if (!branch) {
          toast.error('Choose a branch first', {
            message: 'Parked sales belong to a branch. Pick one in the top bar.',
          });
          return;
        }
        void openParkedSalesDialog({
          branch,
          basketIsEmpty: () => cart.size === 0,
          onResume: (sale, parked) => {
            root.classList.remove('pos--cart-open');
            resumeIntoCart(sale, parked);
          },
          onChanged: (count) => cartPanel.setParkedCount(count),
        });
      },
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
      if (offlineMode) {
        // No connection: cash only, kept on this device and sent later. The register was
        // checked when the till last had a connection; the server checks it again on arrival.
        busy = true;
        try {
          await openOfflinePayDialog({
            cart,
            branch,
            offline,
            onSold: (record) => {
              exchangeNote = null;
              void openOfflineSaleCompleteDialog({
                record,
                onNewSale: () => {
                  cart.clear();
                  root.classList.remove('pos--cart-open');
                  catalogue.focus();
                },
              });
            },
          });
        } finally {
          busy = false;
        }
        return;
      }
      // Where the branch has a register, a sale needs an open shift (the server insists).
      if (shiftState.required && !shiftState.shift && !(await promptOpenRegister())) return;
      busy = true;
      try {
        await openPayDialog({
          cart,
          branch,
          ...(exchangeNote ? { note: exchangeNote } : {}),
          onSold: (result) => {
            exchangeNote = null;
            cartPanel.setBanner(null);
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

    // ---- Offline: when the connection is gone, sell for cash from this device ------
    const isDisconnected = () => {
      const { network, api } = status.getState();
      return network === 'offline' || api === 'down';
    };
    const exchangeBanner = () =>
      exchangeNote ? `${exchangeNote}. Ring up the replacement items as a normal sale.` : null;

    function applyMode() {
      if (destroyed) return;
      const disconnected = isDisconnected();
      const canSell = offline.getState().canSellOffline;
      const next = disconnected && canSell;
      if (next !== offlineMode) {
        offlineMode = next;
        root.classList.toggle('pos--offline', next);
        if (next) {
          // Discounts, customers, rewards and parked sales need the server.
          cart.setCustomer(null);
          cart.setReward(null);
          cart.setSaleDiscount(null);
          for (const line of cart.lines) cart.setLineDiscount(line.variantId, null);
        }
        void catalogue.setOffline(next ? offline : null);
      }
      cartPanel.setBanner(
        next
          ? 'Offline: selling for cash only. Sales are kept on this device and sent when the connection returns.'
          : disconnected
            ? 'No connection, and this device cannot sell offline (offline selling is off, or the catalogue has not been downloaded or is too old). Reconnect to keep selling.'
            : exchangeBanner(),
      );
    }
    const unsubscribeStatus = status.subscribe(applyMode);
    const unsubscribeOffline = offline.subscribe(applyMode);

    // The parked count follows the branch chosen in the top bar.
    let shownBranchId = workspace.getState().activeBranchId;
    const unsubscribeBranch = workspace.subscribe(() => {
      const next = workspace.getState().activeBranchId;
      if (next === shownBranchId) return;
      shownBranchId = next;
      cartPanel.setParkedCount(0);
      shiftState = { required: false, shift: null };
      syncRegister();
      void refreshParkedCount();
      void refreshShift();
    });
    void refreshParkedCount();
    void refreshShift();

    // Leaving with items in the basket would lose them: say so.
    const onBeforeUnload = (/** @type {BeforeUnloadEvent} */ event) => {
      if (cart.size > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    outlet.append(root);
    queueMicrotask(() => catalogue.focus());
    // A standing note inside the sale, not a toast: on a phone a toast can sit over the
    // "View sale" bar and block it. (Also shows the offline notice if the till opens offline.)
    applyMode();

    return () => {
      destroyed = true;
      document.removeEventListener('keydown', onKeydown);
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsubscribeBar();
      unsubscribeBranch();
      unsubscribeStatus();
      unsubscribeOffline();
      cartPanel.destroy();
      catalogue.destroy();
    };
  },
};
