import { h, replaceChildren } from '../../core/dom/h.js';
import {
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  declinePurchaseOrder,
  getPurchaseOrder,
  getPurchasingSettings,
  listOrderReceipts,
  closePurchaseOrder,
  listStock,
  listSuppliers,
  submitPurchaseOrder,
  updatePurchaseOrder,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { formatCentsForInput, parseMoney } from '../../core/format/money-input.js';
import { formatQuantity, parseQuantity } from '../../core/format/quantity.js';
import { needsApproval, purchaseLineTotal } from '../../core/pricing/purchase.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createEmptyState, createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { toast } from '../../components/toast/toast.js';
import { unitLabel } from '../products/catalogue-options.js';
import { itemName } from '../inventory/stock-options.js';
import '../inventory/inventory.css'; // the item search list styles are shared
import { poStatusBadge, poTitle } from './po-status.js';
import { openReasonDialog } from './reason-dialog.js';
import './purchases.css';

const SEARCH_DELAY_MS = 250;
const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });
const day = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium' });

/**
 * One purchase order. A draft is edited here (supplier, items, quantities and the agreed
 * unit cost, excluding VAT) and then submitted; an order that has been submitted is
 * read-only and shows who submitted and approved it. Totals shown while typing are a
 * preview: the server works out the real line totals, the order total and the number.
 *
 * Reached at /purchases/new (a new draft) and /purchases/:purchaseOrderId.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canManage = workspace.can('purchases.manage');
    const canApprove = workspace.can('purchases.approve');
    const canReceive = workspace.can('purchases.receive');
    const orderId = ctx.params.purchaseOrderId ?? null;

    let destroyed = false;
    /** @type {import('../../core/api/resources.js').PurchaseOrderDetail | null} */
    let order = null;
    /** @type {import('../../core/api/resources.js').Supplier[]} */
    let suppliers = [];
    /** The goods-received notes for this order (empty until goods have been counted). */
    /** @type {import('../../core/api/resources.js').ReceiptSummary[]} */
    let receipts = [];
    let thresholdCents = 500000;
    /**
     * The lines being edited.
     * @type {Array<{ variantId: string, name: string, sku: string, unit: string, qty: HTMLInputElement, cost: HTMLInputElement, total: HTMLElement }>}
     */
    let lines = [];
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let searchTimer;
    let searchId = 0;

    const page = h('div', { class: 'page' });
    const activeBranch = () => {
      const { branches, activeBranchId } = workspace.getState();
      return branches.find((b) => b.id === activeBranchId) ?? null;
    };
    const backButton = createButton({
      label: 'All purchase orders',
      icon: 'arrow-left',
      variant: 'ghost',
      size: 'sm',
      href: '/purchases',
    });

    // ---- Loading ------------------------------------------------------------
    async function load() {
      replaceChildren(page, backButton, createLoadingRegion({ lines: 6, label: 'Loading' }));
      try {
        const [loadedSuppliers, settings, loadedOrder, loadedReceipts] = await Promise.all([
          canManage ? listSuppliers({ status: 'all', pageSize: 100 }) : Promise.resolve(null),
          getPurchasingSettings().catch(() => null),
          orderId ? getPurchaseOrder(orderId) : Promise.resolve(null),
          orderId ? listOrderReceipts(orderId).catch(() => []) : Promise.resolve([]),
        ]);
        if (destroyed) return;
        suppliers = loadedSuppliers?.items ?? [];
        if (settings) thresholdCents = settings.approvalThresholdCents;
        order = loadedOrder;
        receipts = loadedReceipts;
        draw();
      } catch (error) {
        if (destroyed) return;
        const missing = error instanceof Error && 'status' in error && error.status === 404;
        replaceChildren(
          page,
          backButton,
          createErrorState({
            title: missing ? 'Purchase order not found' : 'We could not load this purchase order',
            description: missing
              ? 'It may belong to a branch you cannot use, or have been removed.'
              : describeApiError(error, 'Check your connection and try again.'),
            ...(missing ? {} : { onRetry: () => void load() }),
          }),
        );
      }
    }

    const isDraft = () => order === null || order.status === 'draft';
    const editable = () => canManage && isDraft();

    /** Redraws the whole page for the current order. */
    function draw() {
      lines = [];
      if (editable()) drawEditor();
      else if (order) drawReadOnly(order);
    }

    // ---- Read-only view -----------------------------------------------------------
    /** @param {import('../../core/api/resources.js').PurchaseOrderDetail} po */
    function drawReadOnly(po) {
      const alertSlot = h('div', { 'aria-live': 'polite' });
      const act = async (
        /** @type {() => Promise<import('../../core/api/resources.js').PurchaseOrderDetail>} */ run,
        /** @type {string} */ success,
        /** @type {HTMLButtonElement | HTMLAnchorElement} */ button,
      ) => {
        alertSlot.replaceChildren();
        setButtonLoading(button, true);
        try {
          order = await run();
          toast.success(success);
          draw();
        } catch (error) {
          setButtonLoading(button, false);
          alertSlot.replaceChildren(
            createAlert({ tone: 'danger', message: describeApiError(error) }),
          );
        }
      };

      const approve = createButton({
        label: 'Approve',
        variant: 'primary',
        icon: 'check',
        onClick: () =>
          void act(() => approvePurchaseOrder(po.id), 'Purchase order approved', approve),
      });
      const decline = createButton({
        label: 'Decline',
        onClick: () =>
          void openReasonDialog({
            title: `Decline ${poTitle(po)}`,
            description: 'It goes back to a draft so it can be changed and sent again.',
            label: 'Why are you declining it?',
            confirmLabel: 'Decline',
            onSubmit: async (reason) => {
              order = await declinePurchaseOrder(po.id, reason);
              toast.info('Sent back to a draft', { message: 'The reason is kept with the order.' });
              draw();
            },
          }),
      });
      const cancel = createButton({
        label: 'Cancel order',
        variant: 'ghost',
        onClick: () =>
          void openReasonDialog({
            title: `Cancel ${poTitle(po)}`,
            description: 'A cancelled order cannot be reopened.',
            label: 'Why are you cancelling it?',
            confirmLabel: 'Cancel order',
            tone: 'danger',
            onSubmit: async (reason) => {
              order = await cancelPurchaseOrder(po.id, reason);
              toast.info('Purchase order cancelled');
              draw();
            },
          }),
      });

      const receive = createButton({
        label: 'Receive goods',
        variant: 'primary',
        icon: 'package',
        href: `/purchases/${po.id}/receive`,
      });
      const closeShort = createButton({
        label: 'Close order short',
        variant: 'ghost',
        onClick: () =>
          void openReasonDialog({
            title: `Close ${poTitle(po)} short`,
            description:
              'The rest of this order will not arrive. What has been received stays in stock; nothing more can be received against it.',
            label: 'Why will the rest not arrive?',
            confirmLabel: 'Close order',
            onSubmit: async (reason) => {
              order = await closePurchaseOrder(po.id, reason);
              toast.info('Order closed short');
              draw();
            },
          }),
      });

      const actions = [];
      if (po.status === 'submitted' && canApprove) actions.push(decline, approve);
      if (canManage && (po.status === 'submitted' || po.status === 'approved'))
        actions.push(cancel);
      const receivable = po.status === 'approved' || po.status === 'partially_received';
      if (canManage && po.status === 'partially_received') actions.push(closeShort);
      if (canReceive && receivable) actions.push(receive);

      const timeline = [
        ['Raised', `${po.createdByName ?? 'Someone'} on ${when.format(new Date(po.createdAt))}`],
        po.submittedAt
          ? [
              'Submitted',
              `${po.submittedByName ?? 'Someone'} on ${when.format(new Date(po.submittedAt))}`,
            ]
          : null,
        po.status === 'submitted'
          ? ['Approval', 'Waiting for a manager. The order was above the approval limit.']
          : null,
        po.approvedAt
          ? [
              'Approved',
              po.approvalRequired === false
                ? `Automatically, as it was within the approval limit (${when.format(new Date(po.approvedAt))})`
                : `${po.approvedByName ?? 'A manager'} on ${when.format(new Date(po.approvedAt))}${po.approvedOwn ? ' (their own order)' : ''}`,
            ]
          : null,
        po.cancelledAt
          ? [
              'Cancelled',
              `${po.cancelledByName ?? 'Someone'} on ${when.format(new Date(po.cancelledAt))}${po.cancelReason ? `: ${po.cancelReason}` : ''}`,
            ]
          : null,
        po.closedAt
          ? [
              'Closed short',
              `${po.closedByName ?? 'Someone'} on ${when.format(new Date(po.closedAt))}${po.closeReason ? `: ${po.closeReason}` : ''}`,
            ]
          : null,
      ].filter((row) => row !== null);

      replaceChildren(
        page,
        backButton,
        createPageHeader({
          title: poTitle(po),
          description: `${po.supplier.name}, for delivery to ${po.branch.name}`,
          actions: h('div', { class: 'row-actions' }, poStatusBadge(po.status), ...actions),
        }),
        alertSlot,
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'po-details' },
          h('h2', { id: 'po-details', class: 'po-panel__title' }, 'Details'),
          h(
            'dl',
            { class: 'po-facts' },
            fact('Supplier', po.supplier.name),
            fact('Deliver to', po.branch.name),
            fact(
              'Expected',
              po.expectedDate ? day.format(new Date(`${po.expectedDate}T00:00:00`)) : 'Not set',
            ),
            po.supplierReference ? fact('Supplier reference', po.supplierReference) : null,
            po.note ? fact('Note', po.note) : null,
          ),
        ),
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'po-items' },
          h('h2', { id: 'po-items', class: 'po-panel__title' }, 'Items'),
          linesTable(po.lines),
          h(
            'p',
            { class: 'po-total' },
            h('span', null, 'Total (excl. VAT)'),
            h('strong', { class: 'tabular-nums' }, formatMoney(po.totalCents)),
          ),
        ),
        receiptsPanel(),
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'po-history' },
          h('h2', { id: 'po-history', class: 'po-panel__title' }, 'History'),
          h(
            'dl',
            { class: 'po-facts' },
            ...timeline.map((row) =>
              fact(/** @type {string[]} */ (row)[0] ?? '', /** @type {string[]} */ (row)[1] ?? ''),
            ),
          ),
        ),
      );
    }

    /** The goods-received notes written against this order. Null when there are none. */
    function receiptsPanel() {
      const shown = receipts.filter((r) => r.status !== 'discarded');
      if (shown.length === 0) return null;
      return h(
        'section',
        { class: 'surface po-panel', 'aria-labelledby': 'po-receipts' },
        h('h2', { id: 'po-receipts', class: 'po-panel__title' }, 'Goods received'),
        h(
          'ul',
          { class: 'po-receipts' },
          shown.map((r) =>
            h(
              'li',
              null,
              h(
                'a',
                { href: `/purchases/${r.purchaseOrder.id}/receive/${r.id}` },
                r.grnNumber ?? 'Counting in progress',
              ),
              ` · ${r.status === 'draft' ? 'Draft count' : 'Confirmed'} · ${day.format(new Date(`${r.receivedOn}T00:00:00`))} · ${formatMoney(r.totalCostCents)} excl. VAT`,
            ),
          ),
        ),
      );
    }

    /** @param {import('../../core/api/resources.js').PurchaseOrderLine[]} rows */
    function linesTable(rows) {
      const showReceived = rows.some((r) => r.receivedQuantity > 0);
      return h(
        'div',
        { class: 'po-table-wrap' },
        h(
          'table',
          { class: 'po-table' },
          h('caption', { class: 'sr-only' }, 'Items on this purchase order'),
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { scope: 'col' }, 'Item'),
              h('th', { scope: 'col', class: 'po-num' }, 'Quantity'),
              showReceived ? h('th', { scope: 'col', class: 'po-num' }, 'Received') : null,
              h('th', { scope: 'col', class: 'po-num' }, 'Unit cost (excl. VAT)'),
              h('th', { scope: 'col', class: 'po-num' }, 'Total'),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((line) =>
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
                showReceived
                  ? h('td', { class: 'po-num tabular-nums' }, formatQuantity(line.receivedQuantity))
                  : null,
                h('td', { class: 'po-num tabular-nums' }, formatMoney(line.unitCostCents)),
                h('td', { class: 'po-num tabular-nums' }, formatMoney(line.lineTotalCents)),
              ),
            ),
          ),
        ),
      );
    }

    // ---- Editor ---------------------------------------------------------------------
    function drawEditor() {
      const branch = order ? { id: order.branch.id, name: order.branch.name } : activeBranch();
      if (!branch) {
        replaceChildren(
          page,
          backButton,
          createEmptyState({
            icon: 'store',
            title: 'Choose a branch first',
            description: 'A purchase order is for delivery to a branch. Pick one in the top bar.',
          }),
        );
        return;
      }

      const alertSlot = h('div', { 'aria-live': 'polite' });
      const usable = suppliers.filter((s) => s.isActive || s.id === order?.supplier.id);
      const supplier = createSelect({
        label: 'Supplier',
        placeholder: usable.length === 0 ? 'Add a supplier first' : 'Choose a supplier',
        options: usable.map((s) => ({
          value: s.id,
          label: s.isActive ? s.name : `${s.name} (archived)`,
        })),
        ...(order ? { value: order.supplier.id } : {}),
        disabled: usable.length === 0,
      });
      const expected = createInput({
        label: 'Expected delivery (optional)',
        type: /** @type {any} */ ('date'),
        value: order?.expectedDate ?? '',
      });
      const reference = createInput({
        label: 'Supplier reference (optional)',
        hint: 'For example their quote number.',
        value: order?.supplierReference ?? '',
        autocomplete: 'off',
        attrs: { maxlength: 60 },
      });
      const note = createInput({
        label: 'Note (optional)',
        value: order?.note ?? '',
        autocomplete: 'off',
        attrs: { maxlength: 1000 },
      });

      // ---- Items ----
      const search = createInput({
        label: 'Add items',
        type: 'search',
        icon: 'search',
        placeholder: 'Search by name, SKU or barcode',
        autocomplete: 'off',
        hint: 'Only items whose stock is counted can be ordered.',
      });
      const results = h('ul', { class: 'picker-results', 'aria-label': 'Search results' });
      const lineBody = h('tbody');
      const totalValue = h('strong', { class: 'tabular-nums' });
      const approvalNote = h('p', { class: 'text-muted po-approval-note', 'aria-live': 'polite' });
      const emptyNote = h(
        'p',
        { class: 'picker-empty text-muted' },
        'No items yet. Search above and add some.',
      );

      /** Parsed state of one edited line, or what is wrong with it. */
      const readLine = (/** @type {(typeof lines)[number]} */ line) => {
        const qty = parseQuantity(line.qty.value);
        const cost = parseMoney(line.cost.value);
        if (!qty.ok) return { ok: false, message: qty.message };
        if (qty.quantity <= 0) return { ok: false, message: 'Use a quantity above zero.' };
        if (!cost.ok) return { ok: false, message: cost.message };
        try {
          const total = purchaseLineTotal(cost.cents, qty.quantity);
          return { ok: true, quantity: qty.quantity, unitCostCents: cost.cents, totalCents: total };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : 'Check this line.',
          };
        }
      };

      const syncTotals = () => {
        let total = 0;
        let allValid = true;
        for (const line of lines) {
          const read = readLine(line);
          if (read.ok) {
            line.total.textContent = formatMoney(read.totalCents ?? 0);
            total += read.totalCents ?? 0;
            line.qty.removeAttribute('aria-invalid');
            line.cost.removeAttribute('aria-invalid');
          } else {
            line.total.textContent = '-';
            allValid = false;
          }
        }
        totalValue.textContent = allValid ? formatMoney(total) : '-';
        approvalNote.textContent =
          allValid && lines.length > 0
            ? needsApproval(total, thresholdCents)
              ? `This is above the approval limit (${formatMoney(thresholdCents)}), so a manager will need to approve it.`
              : `This is within the approval limit (${formatMoney(thresholdCents)}), so submitting approves it.`
            : '';
        emptyNote.hidden = lines.length > 0;
      };

      /**
       * @param {{ variantId: string, name: string, sku: string, unit: string, quantity: number, costCents: number }} item
       */
      const addLine = (item) => {
        if (lines.some((l) => l.variantId === item.variantId)) return;
        const qty = /** @type {HTMLInputElement} */ (
          h('input', {
            type: 'text',
            inputmode: 'decimal',
            class: 'po-input tabular-nums',
            autocomplete: 'off',
            'aria-label': `Quantity of ${item.name}`,
            value: String(item.quantity),
          })
        );
        const cost = /** @type {HTMLInputElement} */ (
          h('input', {
            type: 'text',
            inputmode: 'decimal',
            class: 'po-input tabular-nums',
            autocomplete: 'off',
            'aria-label': `Unit cost of ${item.name}, excluding VAT`,
            placeholder: '0.00',
            value: formatCentsForInput(item.costCents),
          })
        );
        const total = h('span', { class: 'tabular-nums' });
        const line = {
          variantId: item.variantId,
          name: item.name,
          sku: item.sku,
          unit: item.unit,
          qty,
          cost,
          total,
        };
        lines.push(line);
        qty.addEventListener('input', syncTotals);
        cost.addEventListener('input', syncTotals);
        const row = h(
          'tr',
          null,
          h(
            'td',
            null,
            h('span', { class: 'person__name' }, item.name),
            h(
              'span',
              { class: 'person__email' },
              `${item.sku} - ${unitLabel(item.unit).toLowerCase()}`,
            ),
          ),
          h('td', { class: 'po-num' }, qty),
          h(
            'td',
            { class: 'po-num' },
            h('span', { class: 'po-money' }, h('span', { 'aria-hidden': 'true' }, 'R'), cost),
          ),
          h('td', { class: 'po-num' }, total),
          h(
            'td',
            { class: 'po-num' },
            createButton({
              label: `Remove ${item.name}`,
              icon: 'trash-2',
              iconOnly: true,
              variant: 'ghost',
              size: 'sm',
              onClick: () => {
                lines = lines.filter((l) => l !== line);
                row.remove();
                syncTotals();
              },
            }),
          ),
        );
        lineBody.append(row);
        syncTotals();
        qty.select();
      };

      for (const existing of order?.lines ?? []) {
        addLine({
          variantId: existing.variantId,
          name: existing.description,
          sku: existing.sku,
          unit: existing.unit,
          quantity: existing.quantity,
          costCents: existing.unitCostCents,
        });
      }

      async function runSearch() {
        const id = ++searchId;
        const text = search.getValue().trim();
        if (text === '') {
          results.replaceChildren();
          return;
        }
        try {
          const found = await listStock(branch.id, { query: text, pageSize: 8 });
          if (destroyed || id !== searchId) return;
          replaceChildren(
            results,
            ...(found.items.length === 0
              ? [h('li', { class: 'picker-empty text-muted' }, 'No items match.')]
              : found.items.map((item) =>
                  h(
                    'li',
                    { class: 'picker-results__item' },
                    h(
                      'div',
                      { class: 'picker-selected__name' },
                      h('span', { class: 'person__name' }, itemName(item)),
                      h(
                        'span',
                        { class: 'person__email' },
                        `${item.sku} - ${formatQuantity(item.quantity)} ${unitLabel(item.unit).toLowerCase()} in stock`,
                      ),
                    ),
                    createButton({
                      label: lines.some((l) => l.variantId === item.variantId)
                        ? 'Added'
                        : `Add ${itemName(item)}`,
                      size: 'sm',
                      disabled: lines.some((l) => l.variantId === item.variantId),
                      onClick: () => {
                        addLine({
                          variantId: item.variantId,
                          name: itemName(item),
                          sku: item.sku,
                          unit: item.unit,
                          quantity: 1,
                          costCents: item.costPriceCents ?? 0,
                        });
                        results.replaceChildren();
                        search.input.value = '';
                        search.input.focus();
                      },
                    }),
                  ),
                )),
          );
        } catch (error) {
          if (destroyed || id !== searchId) return;
          replaceChildren(
            results,
            h(
              'li',
              { class: 'picker-empty text-muted' },
              describeApiError(error, 'Search failed.'),
            ),
          );
        }
      }
      search.input.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => void runSearch(), SEARCH_DELAY_MS);
      });

      // ---- Saving and submitting ----
      const saveButton = createButton({ label: 'Save draft', onClick: () => void save(false) });
      const submitButton = createButton({
        label: 'Submit',
        variant: 'primary',
        icon: 'check',
        onClick: () => void save(true),
      });
      const discardButton = order
        ? createButton({
            label: 'Cancel order',
            variant: 'ghost',
            onClick: () =>
              void openReasonDialog({
                title: 'Cancel this draft?',
                description: 'A cancelled order cannot be reopened.',
                label: 'Reason (optional)',
                confirmLabel: 'Cancel order',
                tone: 'danger',
                required: false,
                onSubmit: async (reason) => {
                  await cancelPurchaseOrder(
                    /** @type {NonNullable<typeof order>} */ (order).id,
                    reason || undefined,
                  );
                  toast.info('Draft cancelled');
                  void ctx.router.navigate('/purchases');
                },
              }),
          })
        : null;

      /** @param {boolean} thenSubmit */
      async function save(thenSubmit) {
        alertSlot.replaceChildren();
        const showError = (/** @type {string} */ message) =>
          alertSlot.replaceChildren(createAlert({ tone: 'danger', message }));
        if (!supplier.getValue()) return showError('Choose a supplier.');
        if (lines.length === 0) return showError('Add at least one item.');
        /** @type {import('../../core/api/resources.js').PurchaseOrderInput['lines']} */
        const payload = [];
        for (const line of lines) {
          const read = readLine(line);
          if (!read.ok) {
            line.qty.setAttribute('aria-invalid', 'true');
            return showError(`${line.name}: ${read.message}`);
          }
          payload.push({
            variantId: line.variantId,
            quantity: read.quantity ?? 0,
            unitCostCents: read.unitCostCents ?? 0,
          });
        }
        /** @type {import('../../core/api/resources.js').PurchaseOrderInput} */
        const input = {
          supplierId: supplier.getValue(),
          branchId: branch.id,
          expectedDate: expected.getValue() || null,
          supplierReference: reference.getValue().trim() || null,
          note: note.getValue().trim() || null,
          lines: payload,
        };
        const button = thenSubmit ? submitButton : saveButton;
        setButtonLoading(button, true);
        saveButton.setAttribute('disabled', '');
        submitButton.setAttribute('disabled', '');
        try {
          let saved = order
            ? await updatePurchaseOrder(order.id, { ...input, version: order.version })
            : await createPurchaseOrder(input);
          if (thenSubmit) {
            saved = await submitPurchaseOrder(saved.id, saved.version);
            toast.success(
              saved.status === 'approved' ? 'Purchase order approved' : 'Sent for approval',
              {
                message:
                  saved.status === 'approved'
                    ? `${poTitle(saved)} is within the approval limit.`
                    : `${poTitle(saved)} is above the approval limit and waits for a manager.`,
              },
            );
          } else {
            toast.success('Draft saved');
          }
          order = saved;
          if (!orderId) {
            void ctx.router.navigate(`/purchases/${saved.id}`, { replace: true });
            return;
          }
          draw();
        } catch (error) {
          setButtonLoading(button, false);
          saveButton.removeAttribute('disabled');
          submitButton.removeAttribute('disabled');
          showError(describeApiError(error));
        }
      }

      replaceChildren(
        page,
        backButton,
        createPageHeader({
          title: order ? poTitle(order) : 'New purchase order',
          description: `For delivery to ${branch.name}. Costs are the agreed price per unit, excluding VAT.`,
          actions: order ? poStatusBadge(order.status) : null,
        }),
        order?.declineReason
          ? createAlert({
              tone: 'warning',
              title: 'Sent back for changes',
              message: `${order.declinedByName ?? 'A manager'} declined it: ${order.declineReason}`,
            })
          : null,
        alertSlot,
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'po-details' },
          h('h2', { id: 'po-details', class: 'po-panel__title' }, 'Details'),
          h('div', { class: 'po-form' }, supplier.el, expected.el, reference.el, note.el),
          canManage && usable.length === 0
            ? h(
                'p',
                { class: 'text-muted' },
                'You have no suppliers yet. Add one under Suppliers, then come back.',
              )
            : null,
        ),
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'po-items' },
          h('h2', { id: 'po-items', class: 'po-panel__title' }, 'Items'),
          search.el,
          results,
          h(
            'div',
            { class: 'po-table-wrap' },
            h(
              'table',
              { class: 'po-table' },
              h('caption', { class: 'sr-only' }, 'Items on this purchase order'),
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col' }, 'Item'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Quantity'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Unit cost (excl. VAT)'),
                  h('th', { scope: 'col', class: 'po-num' }, 'Total'),
                  h(
                    'th',
                    { scope: 'col', class: 'po-num' },
                    h('span', { class: 'sr-only' }, 'Remove'),
                  ),
                ),
              ),
              lineBody,
            ),
          ),
          emptyNote,
          h('p', { class: 'po-total' }, h('span', null, 'Total (excl. VAT)'), totalValue),
          approvalNote,
        ),
        h(
          'div',
          { class: 'po-actions' },
          ...(discardButton ? [discardButton] : []),
          saveButton,
          submitButton,
        ),
      );
      syncTotals();
    }

    // ---- Small helpers ----------------------------------------------------------------
    const fact = (/** @type {string} */ term, /** @type {string} */ value) =>
      h('div', { class: 'po-fact' }, h('dt', null, term), h('dd', null, value));

    void load();
    outlet.append(page);

    // Not allowed here at all? Say so, rather than showing an empty editor.
    if (!workspace.can('purchases.view')) {
      replaceChildren(
        page,
        createEmptyState({
          icon: 'lock',
          title: 'You do not have access to purchasing',
          description: 'Ask an owner or manager if you need it.',
        }),
      );
    }

    return () => {
      destroyed = true;
      clearTimeout(searchTimer);
    };
  },
};
