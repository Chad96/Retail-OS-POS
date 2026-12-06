import { h } from '../../core/dom/h.js';
import { formatMoney } from '../../core/format/money.js';
import { formatQuantity, parseQuantity, quantityForInput } from '../../core/format/quantity.js';
import { createButton, setButtonDisabled } from '../../components/button/button.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { toast } from '../../components/toast/toast.js';
import { unitLabel } from '../products/catalogue-options.js';
import './pos.css';

/**
 * The current sale: its lines, the totals, and the large Charge button.
 *
 * Rows are updated in place (not rebuilt) so keyboard focus stays where it is
 * while quantities change. The figures are a preview; the server prices the sale.
 *
 * @param {{
 *   cart: ReturnType<typeof import('./cart-store.js').createCartStore>,
 *   canDiscount: boolean,
 *   branchName: () => string,
 *   onCharge: () => void,
 *   onClear: () => void,
 *   onPark: () => void,
 *   onShowParked: () => void,
 *   onRegister: () => void,
 *   canPickCustomer?: boolean,
 *   onCustomer?: () => void,
 *   loyalty?: () => import('../../core/api/resources.js').Loyalty | null,
 *   canJoinLoyalty?: boolean,
 *   onJoinLoyalty?: () => void,
 *   onRedeem?: () => void,
 *   onLineDiscount: (item: import('./cart-store.js').CartItem, grossCents: number) => void,
 *   onSaleDiscount: (netCents: number) => void,
 * }} options
 */
export function createCartPanel({
  cart,
  canDiscount,
  branchName,
  onCharge,
  onClear,
  onPark,
  onShowParked,
  onRegister,
  canPickCustomer = false,
  onCustomer = () => {},
  loyalty = () => null,
  canJoinLoyalty = false,
  onJoinLoyalty = () => {},
  onRedeem = () => {},
  onLineDiscount,
  onSaleDiscount,
}) {
  /** @type {Map<string, ReturnType<typeof createRow>>} */
  const rows = new Map();

  const branchLabel = h('p', { class: 'pos__branch text-muted' });
  // A standing note about the sale (for example which exchange it belongs to). It sits
  // inside the panel, so unlike a toast it never covers the buttons beneath it.
  const banner = h('p', { class: 'pos__banner', role: 'status', hidden: true });
  const list = h('ul', { class: 'cart-lines', 'aria-label': 'Items in this sale' });
  // Optional: a walk-in sale has no customer.
  const customerName = h('span', { class: 'pos__customer-name' });
  const customerButton = createButton({
    label: 'Add customer',
    size: 'sm',
    variant: 'ghost',
    icon: 'user-plus',
    onClick: onCustomer,
  });
  const loyaltyText = h('span', { class: 'pos__loyalty-text' });
  const loyaltyActions = h('span', { class: 'pos__loyalty-actions' });
  const loyaltyRow = h('div', { class: 'pos__customer pos__loyalty' }, loyaltyText, loyaltyActions);
  loyaltyRow.hidden = true;
  const customerRow = h(
    'div',
    { class: 'pos__customer-wrap', 'data-online-only': '' },
    h('div', { class: 'pos__customer' }, customerName, customerButton),
    loyaltyRow,
  );
  customerRow.hidden = !canPickCustomer;
  const renderCustomer = () => {
    const selected = cart.customer;
    customerName.textContent = selected ? `Customer: ${selected.name}` : 'Walk-in customer';
    customerButton
      .querySelector('.btn__label')
      ?.replaceChildren(selected ? 'Change customer' : 'Add customer');

    // Loyalty: only when the programme is on and a customer has been chosen.
    const programme = loyalty();
    loyaltyActions.replaceChildren();
    loyaltyRow.hidden = !(selected && programme?.enabled);
    if (!selected || !programme?.enabled) return;
    const reward = cart.reward;
    if (selected.loyaltyEnrolled) {
      loyaltyText.textContent = reward
        ? `Reward: ${reward.name} (${reward.pointsCost} points)`
        : `${selected.loyaltyPoints ?? 0} points`;
      if (reward) {
        loyaltyActions.append(
          createButton({
            label: 'Remove reward',
            size: 'sm',
            variant: 'ghost',
            onClick: () => cart.setReward(null),
          }),
        );
      } else if (programme.rewards.length > 0) {
        loyaltyActions.append(
          createButton({ label: 'Redeem reward', size: 'sm', icon: 'gift', onClick: onRedeem }),
        );
      }
    } else {
      loyaltyText.textContent = 'Not in loyalty';
      if (canJoinLoyalty) {
        loyaltyActions.append(
          createButton({ label: 'Join loyalty', size: 'sm', icon: 'plus', onClick: onJoinLoyalty }),
        );
      }
    }
  };
  const empty = createEmptyState({
    icon: 'shopping-cart',
    title: 'Cart is empty',
    description: 'Scan an item or tap a product to start a sale.',
    compact: true,
  });
  const itemsRegion = h('div', { class: 'pos__cart-items' }, empty);

  const subtotal = h('dd', { class: 'tabular-nums' });
  const discountRow = h(
    'div',
    { class: 'pos__total-row' },
    h('dt', null, 'Discounts'),
    h('dd', { class: 'tabular-nums' }),
  );
  const vat = h('dd', { class: 'tabular-nums' });
  const total = h('dd', { class: 'tabular-nums' });

  const saleDiscountButton = canDiscount
    ? createButton({
        label: 'Discount the whole sale',
        size: 'sm',
        variant: 'ghost',
        onClick: () => onSaleDiscount(cart.netBeforeSaleDiscount()),
      })
    : null;
  const clearButton = createButton({
    label: 'Clear sale',
    size: 'sm',
    variant: 'ghost',
    onClick: onClear,
  });
  const parkButton = createButton({
    label: 'Park sale',
    size: 'sm',
    variant: 'ghost',
    icon: 'pause',
    onClick: onPark,
  });
  parkButton.dataset.onlineOnly = '';
  const parkedButton = createButton({
    label: 'Parked sales',
    size: 'sm',
    variant: 'ghost',
    icon: 'clock',
    onClick: onShowParked,
  });
  parkedButton.dataset.onlineOnly = '';
  if (saleDiscountButton) saleDiscountButton.dataset.onlineOnly = '';
  // Only shown where the branch has a register, so selling needs an open shift.
  const registerButton = createButton({
    label: 'Register',
    size: 'sm',
    variant: 'ghost',
    icon: 'wallet',
    onClick: onRegister,
  });
  registerButton.hidden = true;
  const chargeButton = createButton({
    label: 'Charge R 0,00',
    variant: 'primary',
    size: 'xl',
    icon: 'wallet',
    block: true,
    disabled: true,
    className: 'pos__pay',
    onClick: onCharge,
  });
  const count = h('span', { class: 'pos__count' });

  /** @param {import('./cart-store.js').CartItem} item */
  function createRow(item) {
    const name = h('span', { class: 'cart-line__name' });
    const meta = h('span', { class: 'cart-line__meta text-muted' });
    const warning = h('span', { class: 'cart-line__warning', role: 'status' });
    const lineTotal = h('span', { class: 'cart-line__total tabular-nums' });
    const lineWas = h('span', { class: 'cart-line__was tabular-nums text-muted' });
    const qty = /** @type {HTMLInputElement} */ (
      h('input', {
        type: 'text',
        inputmode: 'decimal',
        class: 'cart-line__qty tabular-nums',
        autocomplete: 'off',
        'aria-label': `Quantity of ${item.name}`,
      })
    );

    const commit = () => {
      const parsed = parseQuantity(qty.value);
      if (!parsed.ok || parsed.quantity === 0) {
        toast.error('Check the quantity', {
          message: parsed.ok ? 'Use a quantity above zero.' : parsed.message,
        });
        qty.value = quantityForInput(current().quantity);
        return;
      }
      cart.setQuantity(item.variantId, parsed.quantity);
    };
    qty.addEventListener('change', commit);
    qty.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
        qty.select();
      }
    });
    qty.addEventListener('focus', () => qty.select());

    const current = () => cart.lines.find((l) => l.variantId === item.variantId) ?? item;
    const step = () => (current().unit === 'each' ? 1 : 0.1);

    const discountButton = canDiscount
      ? createButton({
          label: `Discount ${item.name}`,
          icon: 'tag',
          iconOnly: true,
          variant: 'ghost',
          size: 'sm',
          onClick: () => {
            const priced = cart.priced().lines.find((l) => l.item.variantId === item.variantId);
            if (priced) onLineDiscount(current(), priced.grossCents);
          },
        })
      : null;
    if (discountButton) discountButton.dataset.onlineOnly = '';

    const el = h(
      'li',
      { class: 'cart-line', dataset: { variantId: item.variantId } },
      h('div', { class: 'cart-line__info' }, name, meta, warning),
      h(
        'div',
        { class: 'cart-line__controls' },
        createButton({
          label: `Fewer ${item.name}`,
          icon: 'minus',
          iconOnly: true,
          size: 'sm',
          onClick: () =>
            cart.setQuantity(
              item.variantId,
              Math.round((current().quantity - step()) * 1000) / 1000,
            ),
        }),
        qty,
        createButton({
          label: `More ${item.name}`,
          icon: 'plus',
          iconOnly: true,
          size: 'sm',
          onClick: () =>
            cart.setQuantity(
              item.variantId,
              Math.round((current().quantity + step()) * 1000) / 1000,
            ),
        }),
      ),
      h('div', { class: 'cart-line__money' }, lineWas, lineTotal),
      h(
        'div',
        { class: 'cart-line__actions' },
        discountButton,
        createButton({
          label: `Remove ${item.name}`,
          icon: 'trash-2',
          iconOnly: true,
          variant: 'ghost',
          size: 'sm',
          onClick: () => cart.remove(item.variantId),
        }),
      ),
    );

    return {
      el,
      /** @param {import('./cart-store.js').CartItem} next @param {{ grossCents: number, totalCents: number, discountCents: number }} priced */
      update(next, priced) {
        name.textContent = next.name;
        meta.textContent = `${next.sku} - ${formatMoney(next.unitPriceCents)} per ${unitLabel(next.unit).toLowerCase()}`;
        if (document.activeElement !== qty) qty.value = quantityForInput(next.quantity);
        lineTotal.textContent = formatMoney(priced.totalCents);
        lineWas.textContent = priced.discountCents > 0 ? formatMoney(priced.grossCents) : '';
        lineWas.hidden = priced.discountCents === 0;
        const short = next.tracksStock && next.available !== null && next.quantity > next.available;
        warning.textContent = short
          ? `Only ${formatQuantity(Math.max(0, next.available ?? 0))} in stock. You can still sell it; recount it afterwards.`
          : '';
        warning.hidden = !short;
      },
    };
  }

  function render() {
    renderCustomer();
    const priced = cart.priced();
    const ids = new Set(priced.lines.map((l) => l.item.variantId));

    for (const [id, row] of rows) {
      if (!ids.has(id)) {
        row.el.remove();
        rows.delete(id);
      }
    }
    for (const line of priced.lines) {
      let row = rows.get(line.item.variantId);
      if (!row) {
        row = createRow(line.item);
        rows.set(line.item.variantId, row);
        list.append(row.el);
      }
      row.update(line.item, line);
    }
    // Keep rows in basket order.
    for (const line of priced.lines) {
      const row = rows.get(line.item.variantId);
      if (row) list.append(row.el);
    }

    itemsRegion.replaceChildren(priced.lines.length === 0 ? empty : list);
    branchLabel.textContent = branchName() ? `Selling at ${branchName()}` : '';

    subtotal.textContent = formatMoney(priced.subtotalCents);
    const discountValue = /** @type {HTMLElement} */ (discountRow.querySelector('dd'));
    discountValue.textContent =
      priced.discountCents > 0 ? `−${formatMoney(priced.discountCents)}` : formatMoney(0);
    discountRow.hidden = priced.discountCents === 0;
    vat.textContent = formatMoney(priced.vatCents);
    total.textContent = formatMoney(priced.totalCents);

    const lineCount = priced.lines.length;
    count.textContent = lineCount === 0 ? '' : `${lineCount} ${lineCount === 1 ? 'item' : 'items'}`;
    chargeButton
      .querySelector('.btn__label')
      ?.replaceChildren(`Charge ${formatMoney(priced.totalCents)}`);
    setButtonDisabled(chargeButton, lineCount === 0);
    setButtonDisabled(clearButton, lineCount === 0);
    setButtonDisabled(parkButton, lineCount === 0);
    if (saleDiscountButton) {
      setButtonDisabled(saleDiscountButton, lineCount === 0);
      saleDiscountButton
        .querySelector('.btn__label')
        ?.replaceChildren(
          cart.saleDiscount ? 'Change the sale discount' : 'Discount the whole sale',
        );
    }

    const notice = cart.takeNotice();
    if (notice) toast.info('Discount removed', { message: notice });
  }

  const el = h(
    'aside',
    { class: 'pos__cart', 'aria-labelledby': 'pos-cart-title' },
    h(
      'header',
      { class: 'pos__cart-header' },
      h('div', null, h('h2', { id: 'pos-cart-title' }, 'Current sale'), branchLabel),
      count,
    ),
    banner,
    customerRow,
    itemsRegion,
    h(
      'div',
      { class: 'pos__summary' },
      h(
        'div',
        { class: 'pos__tools' },
        saleDiscountButton,
        parkButton,
        parkedButton,
        registerButton,
        clearButton,
      ),
      h(
        'dl',
        { class: 'pos__totals' },
        h('div', { class: 'pos__total-row' }, h('dt', null, 'Subtotal'), subtotal),
        discountRow,
        h('div', { class: 'pos__total-row' }, h('dt', null, 'VAT included'), vat),
        h('div', { class: 'pos__total-row pos__total-row--grand' }, h('dt', null, 'Total'), total),
      ),
      chargeButton,
      h(
        'p',
        { class: 'pos__note' },
        'Prices and VAT are confirmed by the server when you complete the sale. F2 search, F9 charge.',
      ),
    ),
  );

  const unsubscribe = cart.subscribe(render);
  render();

  return {
    el,
    render,
    destroy: unsubscribe,
    /** Redraws the customer and loyalty rows (the programme's settings may have just loaded). */
    refreshCustomer: renderCustomer,
    /**
     * Shows the register button where selling needs an open shift: it says which register
     * is open, or that none is.
     */
    setRegister(/** @type {{ visible: boolean, label: string }} */ { visible, label }) {
      registerButton.hidden = !visible;
      registerButton.querySelector('.btn__label')?.replaceChildren(label);
    },
    /** Shows (or, with null, removes) a standing note at the top of the sale. */
    setBanner(/** @type {string | null} */ text) {
      banner.textContent = text ?? '';
      banner.hidden = !text;
    },
    /** How many sales are set aside at this branch, shown on the Parked sales button. */
    setParkedCount(/** @type {number} */ parked) {
      parkedButton
        .querySelector('.btn__label')
        ?.replaceChildren(parked > 0 ? `Parked sales (${parked})` : 'Parked sales');
    },
    /** Plain-text summary for the small-screen "view cart" bar. */
    summary: () => {
      const priced = cart.priced();
      return { lines: priced.lines.length, totalCents: priced.totalCents };
    },
  };
}
