import { h, replaceChildren } from '../../core/dom/h.js';
import {
  confirmReceipt,
  createReceipt,
  discardReceipt,
  getPurchaseOrder,
  getReceipt,
  updateReceipt,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { formatCentsForInput, parseMoney } from '../../core/format/money-input.js';
import { formatQuantity, parseQuantity, quantityForInput } from '../../core/format/quantity.js';
import { purchaseLineTotal } from '../../core/pricing/purchase.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createInput } from '../../components/form/input.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createBadge } from '../../components/badge/badge.js';
import { toast } from '../../components/toast/toast.js';
import { unitLabel } from '../products/catalogue-options.js';
import { poTitle } from './po-status.js';
import './purchases.css';

const day = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium' });
const today = () => new Date().toLocaleDateString('en-CA');

/**
 * Receiving goods against a purchase order. A delivery is first COUNTED and saved as a
 * draft (nothing moves in stock), then CONFIRMED: only then do the goods go into stock,
 * the note gets its number and, line by line if chosen, the product's cost price is
 * updated. Costs exclude VAT. The server re-checks every quantity on confirmation.
 *
 * Reached at /purchases/:purchaseOrderId/receive (a new count) and
 * /purchases/:purchaseOrderId/receive/:receiptId (an existing note).
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canReceive = workspace.can('purchases.receive');
    const orderId = ctx.params.purchaseOrderId ?? '';
    const receiptId = ctx.params.receiptId ?? null;

    let destroyed = false;
    /** @type {import('../../core/api/resources.js').PurchaseOrderDetail | null} */
    let order = null;
    /** @type {import('../../core/api/resources.js').ReceiptDetail | null} */
    let receipt = null;

    const page = h('div', { class: 'page' });
    const backButton = createButton({
      label: 'Back to the order',
      icon: 'arrow-left',
      variant: 'ghost',
      size: 'sm',
      href: `/purchases/${orderId}`,
    });

    async function load() {
      replaceChildren(page, backButton, createLoadingRegion({ lines: 6, label: 'Loading' }));
      try {
        const [loadedOrder, loadedReceipt] = await Promise.all([
          getPurchaseOrder(orderId),
          receiptId ? getReceipt(receiptId) : Promise.resolve(null),
        ]);
        if (destroyed) return;
        order = loadedOrder;
        receipt = loadedReceipt;
        draw();
      } catch (error) {
        if (destroyed) return;
        replaceChildren(
          page,
          backButton,
          createErrorState({
            title: 'We could not load this delivery',
            description: describeApiError(error, 'Check your connection and try again.'),
            onRetry: () => void load(),
          }),
        );
      }
    }

    function draw() {
      if (!order) return;
      if (receipt && receipt.status !== 'draft') drawReadOnly(order, receipt);
      else drawCount(order, receipt);
    }

    /** @param {string | null} grn */
    const title = (grn) => grn ?? 'Delivery';

    // ---- A confirmed (or discarded) note --------------------------------------------
    /**
     * @param {import('../../core/api/resources.js').PurchaseOrderDetail} po
     * @param {import('../../core/api/resources.js').ReceiptDetail} note
     */
    function drawReadOnly(po, note) {
      const confirmed = note.status === 'confirmed';
      replaceChildren(
        page,
        backButton,
        createPageHeader({
          title: title(note.grnNumber),
          description: `${poTitle(po)} from ${po.supplier.name}, into ${po.branch.name}`,
          actions: createBadge({
            label: confirmed ? 'Confirmed' : 'Discarded',
            tone: confirmed ? 'success' : 'neutral',
            dot: true,
          }),
        }),
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'rc-details' },
          h('h2', { id: 'rc-details', class: 'po-panel__title' }, 'Details'),
          h(
            'dl',
            { class: 'po-facts' },
            fact('Received on', day.format(new Date(`${note.receivedOn}T00:00:00`))),
            note.supplierInvoiceRef ? fact('Supplier invoice', note.supplierInvoiceRef) : null,
            note.supplierInvoiceTotalCents !== null
              ? fact('Invoice total (incl. VAT)', formatMoney(note.supplierInvoiceTotalCents))
              : null,
            note.note ? fact('Note', note.note) : null,
            confirmed && note.confirmedAt
              ? fact(
                  'Confirmed',
                  `${note.confirmedByName ?? 'Someone'} on ${new Date(note.confirmedAt).toLocaleString('en-ZA')}`,
                )
              : null,
            !confirmed && note.discardedAt
              ? fact(
                  'Discarded',
                  `${note.discardedByName ?? 'Someone'} on ${new Date(note.discardedAt).toLocaleString('en-ZA')}`,
                )
              : null,
          ),
        ),
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'rc-items' },
          h('h2', { id: 'rc-items', class: 'po-panel__title' }, 'Items'),
          h(
            'div',
            { class: 'po-table-wrap' },
            h(
              'table',
              { class: 'po-table' },
              h('caption', { class: 'sr-only' }, 'Items on this delivery'),
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col' }, 'Item'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Received'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Unit cost (excl. VAT)'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Total'),
                  h('th', { scope: 'col' }, 'Cost price'),
                ),
              ),
              h(
                'tbody',
                null,
                note.lines.map((line) =>
                  h(
                    'tr',
                    null,
                    h(
                      'td',
                      null,
                      h('span', { class: 'person__name' }, line.description),
                      h('span', { class: 'person__email' }, line.sku),
                    ),
                    h(
                      'td',
                      { class: 'po-num tabular-nums' },
                      `${formatQuantity(line.quantity)} ${unitLabel(line.unit).toLowerCase()}`,
                    ),
                    h('td', { class: 'po-num tabular-nums' }, formatMoney(line.unitCostCents)),
                    h('td', { class: 'po-num tabular-nums' }, formatMoney(line.lineTotalCents)),
                    h('td', null, line.updateCost ? 'Updated' : 'Unchanged'),
                  ),
                ),
              ),
            ),
          ),
          h(
            'p',
            { class: 'po-total' },
            h('span', null, 'Total (excl. VAT)'),
            h('strong', { class: 'tabular-nums' }, formatMoney(note.totalCostCents)),
          ),
        ),
      );
    }

    /**
     * @param {string} label
     * @param {string} value
     */
    function fact(label, value) {
      return h('div', { class: 'po-fact' }, h('dt', null, label), h('dd', null, value));
    }

    // ---- Counting a delivery --------------------------------------------------------
    /**
     * @param {import('../../core/api/resources.js').PurchaseOrderDetail} po
     * @param {import('../../core/api/resources.js').ReceiptDetail | null} draft
     */
    function drawCount(po, draft) {
      if (!canReceive) {
        replaceChildren(
          page,
          backButton,
          createErrorState({
            title: 'You cannot receive goods',
            description: 'Ask an owner or manager if you need to.',
          }),
        );
        return;
      }
      if (po.status !== 'approved' && po.status !== 'partially_received') {
        replaceChildren(
          page,
          backButton,
          createErrorState({
            title: 'This order cannot be received against',
            description:
              'Goods can only be received on an approved order that has not been fully delivered, closed or cancelled.',
          }),
        );
        return;
      }

      const alertSlot = h('div', { 'aria-live': 'polite' });
      const reference = createInput({
        label: 'Supplier invoice number (optional)',
        hint: 'The same invoice cannot be received twice from one supplier.',
        value: draft?.supplierInvoiceRef ?? '',
        autocomplete: 'off',
        attrs: { maxlength: 60 },
      });
      const invoiceTotal = createInput({
        label: 'Invoice total including VAT (optional)',
        value:
          draft?.supplierInvoiceTotalCents != null
            ? formatCentsForInput(draft.supplierInvoiceTotalCents)
            : '',
        inputMode: 'decimal',
        autocomplete: 'off',
      });
      const receivedOn = createInput({
        label: 'Received on',
        type: /** @type {any} */ ('date'),
        value: draft?.receivedOn ?? today(),
      });
      const note = createInput({
        label: 'Note (optional)',
        value: draft?.note ?? '',
        autocomplete: 'off',
        attrs: { maxlength: 500 },
      });

      const saved = new Map((draft?.lines ?? []).map((l) => [l.orderLineNo, l]));
      const rows = po.lines
        .map((line) => {
          const outstanding = Math.max(0, line.quantity - line.receivedQuantity);
          if (outstanding <= 0) return null;
          const existing = saved.get(line.lineNo);
          const qty = /** @type {HTMLInputElement} */ (
            h('input', {
              type: 'text',
              inputmode: 'decimal',
              class: 'po-input tabular-nums',
              autocomplete: 'off',
              'aria-label': `Quantity received of ${line.description}`,
              value: quantityForInput(existing ? existing.quantity : draft ? 0 : outstanding),
            })
          );
          const cost = /** @type {HTMLInputElement} */ (
            h('input', {
              type: 'text',
              inputmode: 'decimal',
              class: 'po-input tabular-nums',
              autocomplete: 'off',
              'aria-label': `Unit cost of ${line.description} on this delivery, excluding VAT`,
              value: formatCentsForInput(existing ? existing.unitCostCents : line.unitCostCents),
            })
          );
          const update = createCheckbox({
            label: 'Update cost price',
            checked: existing ? existing.updateCost : true,
          });
          const total = h('span', { class: 'tabular-nums' });
          return { line, outstanding, qty, cost, update, total };
        })
        .filter((row) => row !== null);

      const grandTotal = h('strong', { class: 'tabular-nums' });
      const confirmButton = createButton({
        label: 'Confirm and put into stock',
        variant: 'primary',
        icon: 'check',
        onClick: () => void confirm(),
      });
      const saveButton = createButton({
        label: 'Save count',
        onClick: () => void save(false),
      });

      /** @param {(typeof rows)[number]} row */
      const read = (row) => {
        const q = parseQuantity(row.qty.value);
        if (!q.ok) return { ok: false, message: q.message };
        if (q.quantity === 0) return { ok: true, skip: true, totalCents: 0 };
        if (q.quantity > row.outstanding) {
          return {
            ok: false,
            message: `Only ${formatQuantity(row.outstanding)} of ${row.line.description} can still be received.`,
          };
        }
        const c = parseMoney(row.cost.value);
        if (!c.ok) return { ok: false, message: c.message };
        try {
          return {
            ok: true,
            skip: false,
            quantity: q.quantity,
            unitCostCents: c.cents,
            totalCents: purchaseLineTotal(c.cents, q.quantity),
          };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : 'Check this line.',
          };
        }
      };

      const sync = () => {
        let sum = 0;
        for (const row of rows) {
          const r = read(row);
          row.total.textContent = r.ok ? formatMoney(r.totalCents ?? 0) : '';
          if (r.ok) {
            row.qty.removeAttribute('aria-invalid');
            sum += r.totalCents ?? 0;
          } else row.qty.setAttribute('aria-invalid', 'true');
        }
        grandTotal.textContent = formatMoney(sum);
      };
      for (const row of rows) {
        row.qty.addEventListener('input', sync);
        row.cost.addEventListener('input', sync);
      }

      /** Builds the body, or shows what is wrong. @returns {import('../../core/api/resources.js').ReceiptInput | null} */
      function build() {
        const lines = [];
        for (const row of rows) {
          const r = read(row);
          if (!r.ok) {
            alertSlot.replaceChildren(createAlert({ tone: 'danger', message: r.message ?? '' }));
            row.qty.focus();
            return null;
          }
          if (r.skip) continue;
          lines.push({
            lineNo: row.line.lineNo,
            quantity: /** @type {number} */ (r.quantity),
            unitCostCents: /** @type {number} */ (r.unitCostCents),
            updateCost: row.update.input.checked,
          });
        }
        if (lines.length === 0) {
          alertSlot.replaceChildren(
            createAlert({
              tone: 'danger',
              message: 'Enter how many of at least one item arrived.',
            }),
          );
          return null;
        }
        /** @type {import('../../core/api/resources.js').ReceiptInput} */
        const body = { lines, receivedOn: receivedOn.getValue() || today() };
        const ref = reference.getValue().trim();
        body.supplierInvoiceRef = ref === '' ? null : ref;
        const total = invoiceTotal.getValue().trim();
        if (total === '') body.supplierInvoiceTotalCents = null;
        else {
          const parsed = parseMoney(total);
          if (!parsed.ok) {
            alertSlot.replaceChildren(createAlert({ tone: 'danger', message: parsed.message }));
            return null;
          }
          body.supplierInvoiceTotalCents = parsed.cents;
        }
        const n = note.getValue().trim();
        body.note = n === '' ? null : n;
        return body;
      }

      /**
       * Saves the count. @param {boolean} quiet Skip the toast (used before confirming).
       * @returns {Promise<import('../../core/api/resources.js').ReceiptDetail | null>}
       */
      async function save(quiet) {
        alertSlot.replaceChildren();
        const body = build();
        if (!body) return null;
        setButtonLoading(saveButton, true);
        try {
          const result = draft
            ? await updateReceipt(draft.id, { ...body, version: draft.version })
            : await createReceipt(po.id, body);
          draft = result;
          receipt = result;
          if (!quiet) {
            toast.success('Count saved', { message: 'Nothing is in stock until you confirm it.' });
            if (!receiptId) {
              await ctx.router.navigate(`/purchases/${po.id}/receive/${result.id}`, {
                replace: true,
              });
              return result;
            }
          }
          return result;
        } catch (error) {
          alertSlot.replaceChildren(
            createAlert({ tone: 'danger', message: describeApiError(error) }),
          );
          return null;
        } finally {
          setButtonLoading(saveButton, false);
        }
      }

      async function confirm() {
        const result = await save(true);
        if (!result) return;
        setButtonLoading(confirmButton, true);
        try {
          const done = await confirmReceipt(result.id, result.version);
          toast.success(`${done.grnNumber} confirmed`, {
            message:
              done.costsUpdated > 0
                ? `Goods are in stock and ${done.costsUpdated} cost price${done.costsUpdated === 1 ? '' : 's'} updated.`
                : 'Goods are in stock.',
          });
          await ctx.router.navigate(`/purchases/${po.id}`);
        } catch (error) {
          setButtonLoading(confirmButton, false);
          alertSlot.replaceChildren(
            createAlert({ tone: 'danger', message: describeApiError(error) }),
          );
          // A refused confirmation leaves the saved count; reload it so the version is current.
          if (draft && !receiptId) {
            await ctx.router.navigate(`/purchases/${po.id}/receive/${draft.id}`, {
              replace: true,
            });
          }
        }
      }

      const discard = draft
        ? createButton({
            label: 'Discard count',
            variant: 'ghost',
            onClick: async () => {
              setButtonLoading(discard, true);
              try {
                await discardReceipt(/** @type {any} */ (draft).id);
                toast.info('Count discarded');
                await ctx.router.navigate(`/purchases/${po.id}`);
              } catch (error) {
                setButtonLoading(discard, false);
                alertSlot.replaceChildren(
                  createAlert({ tone: 'danger', message: describeApiError(error) }),
                );
              }
            },
          })
        : null;

      sync();
      replaceChildren(
        page,
        backButton,
        createPageHeader({
          title: `Receive goods for ${poTitle(po)}`,
          description: `${po.supplier.name}, into ${po.branch.name}. Count what arrived; stock only changes when you confirm.`,
          actions: h('div', { class: 'row-actions' }, discard, saveButton, confirmButton),
        }),
        alertSlot,
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'rc-details' },
          h('h2', { id: 'rc-details', class: 'po-panel__title' }, 'Delivery'),
          h('div', { class: 'po-form' }, receivedOn.el, reference.el, invoiceTotal.el, note.el),
        ),
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'rc-items' },
          h('h2', { id: 'rc-items', class: 'po-panel__title' }, 'What arrived'),
          h(
            'div',
            { class: 'po-table-wrap' },
            h(
              'table',
              { class: 'po-table' },
              h('caption', { class: 'sr-only' }, 'Items still to be received'),
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col' }, 'Item'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Still to come'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Received now'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Unit cost (excl. VAT)'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Total'),
                  h('th', { scope: 'col' }, 'Cost price'),
                ),
              ),
              h(
                'tbody',
                null,
                rows.map((row) =>
                  h(
                    'tr',
                    null,
                    h(
                      'td',
                      null,
                      h('span', { class: 'person__name' }, row.line.description),
                      h('span', { class: 'person__email' }, row.line.sku),
                    ),
                    h(
                      'td',
                      { class: 'po-num tabular-nums' },
                      `${formatQuantity(row.outstanding)} ${unitLabel(row.line.unit).toLowerCase()}`,
                    ),
                    h('td', { class: 'po-num' }, row.qty),
                    h('td', { class: 'po-num' }, row.cost),
                    h('td', { class: 'po-num' }, row.total),
                    h('td', null, row.update.el),
                  ),
                ),
              ),
            ),
          ),
          h('p', { class: 'po-total' }, h('span', null, 'Total received (excl. VAT)'), grandTotal),
        ),
      );
    }

    replaceChildren(page, backButton);
    outlet.append(page);
    void load();

    return () => {
      destroyed = true;
    };
  },
};
