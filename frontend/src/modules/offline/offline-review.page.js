import { h, replaceChildren, uniqueId } from '../../core/dom/h.js';
import { listOfflineReview, reviewOfflineSale } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createModal } from '../../components/overlay/modal.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { toast } from '../../components/toast/toast.js';
import { openSaleReceiptDialog } from '../sales/sale-receipt-dialog.js';
import { describeConflict } from './conflicts.js';
import './offline-sales.css';

const PAGE_SIZE = 25;
const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Offline sales the server flagged, for a manager. Each shows what differed from today
 * (a price or VAT rate that changed, an item no longer for sale, stock sold beyond what was
 * counted). Marking one reviewed records that a person looked, with a note; it never
 * changes the sale, its price, its stock or its invoice. Wrong figures are put right with
 * the normal tools: a price edit, a refund, a stock adjustment or a stocktake.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    let destroyed = false;
    let requestId = 0;
    const state = {
      status: /** @type {'needs_review' | 'reviewed' | 'all'} */ ('needs_review'),
      branchId: '',
      page: 1,
    };

    const alertSlot = h('div', { 'aria-live': 'polite' });
    const body = h('div', { class: 'surface' });

    const status = createSelect({
      label: 'Show',
      options: [
        { value: 'needs_review', label: 'Waiting for review' },
        { value: 'reviewed', label: 'Reviewed' },
        { value: 'all', label: 'All offline sales with differences' },
      ],
      value: state.status,
      onChange: (value) => {
        state.status = /** @type {typeof state.status} */ (value);
        state.page = 1;
        void load();
      },
    });
    const branches = workspace.getState().branches;
    const branch = createSelect({
      label: 'Branch',
      options: [
        { value: '', label: branches.length > 1 ? 'All my branches' : 'All branches' },
        ...branches.map((b) => ({ value: b.id, label: b.name })),
      ],
      value: '',
      onChange: (value) => {
        state.branchId = value;
        state.page = 1;
        void load();
      },
    });
    const pagination = createPagination({
      page: 1,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Offline sale pages',
      onChange: (page) => {
        state.page = page;
        void load();
      },
    });

    /** @param {import('../../core/api/resources.js').OfflineReviewItem} sale */
    function openReview(sale) {
      const formId = uniqueId('review-form');
      const note = createInput({
        label: 'Note (optional)',
        hint: 'For example "Price was corrected at 10:00" or "Recounted the shelf, stock is right now".',
        autocomplete: 'off',
        attrs: { maxlength: 500 },
      });
      const alerts = h('div', { 'aria-live': 'polite' });
      const confirm = createButton({
        label: 'Mark as reviewed',
        variant: 'primary',
        type: 'submit',
        icon: 'circle-check',
      });
      confirm.setAttribute('form', formId);
      const form = h(
        'form',
        {
          id: formId,
          class: 'dialog-form',
          novalidate: true,
          onSubmit: async (/** @type {SubmitEvent} */ event) => {
            event.preventDefault();
            alerts.replaceChildren();
            setButtonLoading(confirm, true);
            try {
              const text = note.getValue().trim();
              await reviewOfflineSale(sale.saleId, text ? { note: text } : {});
              modal.close('reviewed');
              toast.success('Marked as reviewed', { message: sale.invoiceNumber });
              void load();
            } catch (error) {
              setButtonLoading(confirm, false);
              alerts.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
            }
          },
        },
        alerts,
        h(
          'p',
          { class: 'text-muted' },
          'This records that you looked at what differed. The sale, its price, its stock and its invoice do not change.',
        ),
        h(
          'ul',
          { class: 'review-conflicts' },
          sale.conflicts.map((c) => {
            const d = describeConflict(c);
            return h(
              'li',
              null,
              h('strong', null, d.title),
              h('span', { class: 'text-muted' }, d.detail),
            );
          }),
        ),
        note.el,
      );
      const modal = createModal({
        title: `Review ${sale.invoiceNumber}`,
        description: `${sale.branchName}, sold ${when.format(new Date(sale.soldAt))}`,
        size: 'md',
        content: form,
        footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), confirm],
        initialFocus: note.input,
      });
      void modal.open();
    }

    /** @param {import('../../core/api/resources.js').OfflineReviewList} result */
    function draw(result) {
      replaceChildren(
        alertSlot,
        result.awaitingReview > 0
          ? createAlert({
              tone: 'warning',
              title: `${result.awaitingReview} offline ${result.awaitingReview === 1 ? 'sale is' : 'sales are'} waiting for review`,
              message:
                'These sales were recorded as the customer paid, but something differed from today. Look at what differed, put it right if needed, then mark the sale reviewed.',
            })
          : createAlert({ tone: 'success', message: 'Nothing is waiting for review.' }),
      );
      const table = createTable({
        caption: 'Offline sales with differences',
        rowKey: (/** @type {import('../../core/api/resources.js').OfflineReviewItem} */ s) =>
          s.saleId,
        rows: result.items,
        empty: {
          title: state.status === 'needs_review' ? 'Nothing to review' : 'No offline sales here',
          icon: 'circle-check',
        },
        columns: [
          {
            key: 'sale',
            header: 'Sale',
            render: (/** @type {import('../../core/api/resources.js').OfflineReviewItem} */ s) =>
              h(
                'div',
                { class: 'person' },
                h('span', { class: 'person__name' }, s.invoiceNumber),
                h(
                  'span',
                  { class: 'person__email' },
                  `${s.branchName}, ${s.cashierName || 'Unknown'}`,
                ),
                h(
                  'span',
                  { class: 'person__email' },
                  `Sold ${when.format(new Date(s.soldAt))}, ${s.localRef}`,
                ),
              ),
          },
          {
            key: 'total',
            header: 'Total',
            align: 'end',
            render: (/** @type {import('../../core/api/resources.js').OfflineReviewItem} */ s) =>
              formatMoney(s.totalCents),
          },
          {
            key: 'diff',
            header: 'What differed',
            render: (/** @type {import('../../core/api/resources.js').OfflineReviewItem} */ s) =>
              h(
                'ul',
                { class: 'review-conflicts' },
                s.conflicts.map((c) => {
                  const d = describeConflict(c);
                  return h(
                    'li',
                    null,
                    h('strong', null, d.title),
                    h('span', { class: 'text-muted' }, d.detail),
                  );
                }),
              ),
          },
          {
            key: 'state',
            header: 'State',
            render: (/** @type {import('../../core/api/resources.js').OfflineReviewItem} */ s) =>
              s.status === 'reviewed'
                ? h(
                    'div',
                    { class: 'offline-state' },
                    createBadge({ label: 'Reviewed', tone: 'success' }),
                    h(
                      'span',
                      { class: 'text-muted' },
                      `${s.reviewedByName || 'A manager'}, ${s.reviewedAt ? when.format(new Date(s.reviewedAt)) : ''}`,
                    ),
                    s.reviewNote ? h('span', { class: 'text-muted' }, s.reviewNote) : null,
                  )
                : createBadge({ label: 'Waiting for review', tone: 'warning' }),
          },
          {
            key: 'actions',
            header: '',
            render: (/** @type {import('../../core/api/resources.js').OfflineReviewItem} */ s) =>
              h(
                'div',
                { class: 'offline-actions-cell' },
                createButton({
                  label: 'Receipt',
                  size: 'sm',
                  variant: 'ghost',
                  onClick: () =>
                    void openSaleReceiptDialog({
                      saleId: s.saleId,
                      invoiceNumber: s.invoiceNumber,
                    }),
                }),
                s.status === 'needs_review'
                  ? createButton({
                      label: 'Review',
                      size: 'sm',
                      variant: 'primary',
                      onClick: () => openReview(s),
                    })
                  : null,
              ),
          },
        ],
      });
      replaceChildren(body, table.el, pagination.el);
      pagination.update({ page: state.page, total: result.total, pageSize: PAGE_SIZE });
      pagination.el.hidden = result.total === 0;
    }

    async function load() {
      const id = ++requestId;
      try {
        const result = await listOfflineReview({
          status: state.status,
          page: state.page,
          pageSize: PAGE_SIZE,
          ...(state.branchId ? { branchId: state.branchId } : {}),
        });
        if (destroyed || id !== requestId) return;
        draw(result);
      } catch (error) {
        if (destroyed || id !== requestId) return;
        replaceChildren(
          body,
          createErrorState({
            title: 'We could not load the offline sales',
            description: describeApiError(error, 'Check your connection and try again.'),
            onRetry: () => void load(),
          }),
        );
      }
    }

    outlet.append(
      h(
        'div',
        { class: 'page' },
        createPageHeader({
          title: 'Offline sale review',
          description:
            'Sales made without a connection that differed from today’s prices, VAT or stock.',
        }),
        h('div', { class: 'review-filters' }, status.el, branch.el),
        alertSlot,
        body,
      ),
    );
    void load();

    return () => {
      destroyed = true;
    };
  },
};
