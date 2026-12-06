import { h, replaceChildren } from '../../core/dom/h.js';
import {
  anonymiseCustomer,
  getCustomer,
  getLoyalty,
  getCustomerPurchases,
  updateCustomer,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createTable } from '../../components/table/table.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { toast } from '../../components/toast/toast.js';
import '../purchases/purchases.css'; // the shared panel and facts styles
import { openCustomerDialog } from './customer-dialog.js';
import { createLoyaltyPanel } from './loyalty-panel.js';

const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * One customer. Everyone who sells sees name and phone. An owner or manager also sees
 * contact details, notes, consent, what they have spent and what they bought, and can
 * edit, archive or anonymise them (a POPIA erasure: personal details are blanked, the
 * sales and totals stay).
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    const canManage = workspace.can('customers.manage');
    const customerId = ctx.params.customerId ?? '';
    let destroyed = false;

    const page = h('div', { class: 'page' });
    const backButton = createButton({
      label: 'All customers',
      icon: 'arrow-left',
      variant: 'ghost',
      size: 'sm',
      href: '/customers',
    });

    async function load() {
      replaceChildren(page, backButton, createLoadingRegion({ lines: 5, label: 'Loading' }));
      try {
        const [customer, loyalty] = await Promise.all([
          getCustomer(customerId),
          workspace.can('loyalty.view') ? getLoyalty().catch(() => null) : Promise.resolve(null),
        ]);
        if (destroyed) return;
        draw(customer, loyalty?.enabled ?? false);
      } catch (error) {
        if (destroyed) return;
        const missing = error instanceof Error && 'status' in error && error.status === 404;
        replaceChildren(
          page,
          backButton,
          createErrorState({
            title: missing ? 'Customer not found' : 'We could not load this customer',
            description: missing
              ? 'They may belong to a different business, or not exist.'
              : describeApiError(error, 'Check your connection and try again.'),
            ...(missing ? {} : { onRetry: () => void load() }),
          }),
        );
      }
    }

    /**
     * @param {string} label
     * @param {string} value
     */
    const fact = (label, value) =>
      h('div', { class: 'po-fact' }, h('dt', null, label), h('dd', null, value));

    /**
     * @param {import('../../core/api/resources.js').CustomerDetail} customer
     * @param {boolean} [loyaltyEnabled]
     */
    function draw(customer, loyaltyEnabled = false) {
      const alertSlot = h('div', { 'aria-live': 'polite' });
      const frozen = customer.anonymised;

      const edit = createButton({
        label: 'Edit',
        icon: 'pencil',
        onClick: () => void openCustomerDialog({ customer, canManage, onSaved: () => void load() }),
      });
      const archive = createButton({
        label: customer.isActive ? 'Archive' : 'Restore',
        variant: 'ghost',
        onClick: async () => {
          if (customer.isActive) {
            const ok = await confirmDialog({
              title: `Archive ${customer.name}?`,
              message:
                'They can no longer be added to a sale, but their history is kept and you can restore them at any time.',
              confirmLabel: 'Archive',
              tone: 'danger',
            });
            if (!ok) return;
          }
          try {
            await updateCustomer(customer.id, {
              version: customer.version,
              isActive: !customer.isActive,
            });
            void load();
          } catch (error) {
            alertSlot.replaceChildren(
              createAlert({ tone: 'danger', message: describeApiError(error) }),
            );
          }
        },
      });
      const anonymise = createButton({
        label: 'Anonymise',
        variant: 'ghost',
        onClick: async () => {
          const ok = await confirmDialog({
            title: `Anonymise ${customer.name}?`,
            message:
              'Their name, phone, email, VAT number, address and notes are permanently erased. Their sales and totals stay on record, with no name. This cannot be undone.',
            confirmLabel: 'Anonymise',
            tone: 'danger',
          });
          if (!ok) return;
          try {
            await anonymiseCustomer(customer.id);
            toast.info('Customer anonymised');
            void load();
          } catch (error) {
            alertSlot.replaceChildren(
              createAlert({ tone: 'danger', message: describeApiError(error) }),
            );
          }
        },
      });

      const actions = [];
      if (canManage && !frozen) actions.push(anonymise, archive, edit);

      const badge = frozen
        ? createBadge({ label: 'Anonymised', tone: 'neutral', dot: true })
        : customer.isActive
          ? createBadge({ label: 'Active', tone: 'success', dot: true })
          : createBadge({ label: 'Archived', tone: 'neutral', dot: true });

      const summary = customer.summary;
      replaceChildren(
        page,
        backButton,
        createPageHeader({
          title: customer.name,
          description: frozen
            ? 'Personal details were erased. Sales and totals are kept.'
            : (customer.phone ?? 'No phone number'),
          actions: h('div', { class: 'row-actions' }, badge, ...actions),
        }),
        alertSlot,
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'cu-details' },
          h('h2', { id: 'cu-details', class: 'po-panel__title' }, 'Details'),
          h(
            'dl',
            { class: 'po-facts' },
            fact('Phone', customer.phone ?? 'Not set'),
            canManage ? fact('Email', customer.email ?? 'Not set') : null,
            canManage && customer.vatNumber ? fact('VAT number', customer.vatNumber) : null,
            canManage && customer.address ? fact('Address', customer.address) : null,
            canManage && customer.notes ? fact('Notes', customer.notes) : null,
            canManage
              ? fact(
                  'Offers and news',
                  customer.marketingConsent
                    ? `Agreed on ${when.format(new Date(customer.marketingConsentAt ?? customer.createdAt))}`
                    : 'Not agreed',
                )
              : null,
            fact('Added', when.format(new Date(customer.createdAt))),
          ),
          canManage
            ? null
            : h(
                'p',
                { class: 'text-muted' },
                'Contact details, notes and history are only visible to an owner or manager.',
              ),
        ),
        summary
          ? h(
              'section',
              { class: 'surface po-panel', 'aria-labelledby': 'cu-summary' },
              h('h2', { id: 'cu-summary', class: 'po-panel__title' }, 'Spend'),
              h(
                'dl',
                { class: 'po-facts' },
                fact('Visits', String(summary.visits)),
                fact('Spent', formatMoney(summary.spentCents)),
                fact('Refunded', formatMoney(summary.refundedCents)),
                fact(
                  'Spent after refunds',
                  formatMoney(summary.spentCents - summary.refundedCents),
                ),
                fact(
                  'Last visit',
                  summary.lastVisitAt ? when.format(new Date(summary.lastVisitAt)) : 'Never',
                ),
              ),
            )
          : null,
        createLoyaltyPanel({
          customer,
          enabled: loyaltyEnabled,
          canJoin: workspace.can('customers.create'),
          canManage,
          canAdjust: workspace.can('loyalty.manage'),
          onChanged: () => void load(),
          isDestroyed: () => destroyed,
        }),
        canManage ? purchasesPanel(customer) : null,
      );
    }

    /** @param {import('../../core/api/resources.js').CustomerDetail} customer */
    function purchasesPanel(customer) {
      const table = createTable({
        caption: `Purchases by ${customer.name}`,
        loading: true,
        rowKey: (purchase) => purchase.saleId,
        empty: { title: 'No purchases yet', icon: 'receipt' },
        columns: [
          { key: 'invoice', header: 'Invoice', render: (p) => p.invoiceNumber },
          { key: 'when', header: 'Date', render: (p) => when.format(new Date(p.createdAt)) },
          { key: 'branch', header: 'Branch', render: (p) => p.branch.name },
          { key: 'items', header: 'Items', align: 'end', render: (p) => String(p.itemCount) },
          { key: 'total', header: 'Total', align: 'end', render: (p) => formatMoney(p.totalCents) },
        ],
      });
      getCustomerPurchases(customer.id, { pageSize: 50 })
        .then((result) => {
          if (!destroyed) table.setRows(result.items);
        })
        .catch((error) => {
          if (destroyed) return;
          table.setError({ description: describeApiError(error, 'We could not load purchases.') });
        });
      return h(
        'section',
        { class: 'surface po-panel', 'aria-labelledby': 'cu-purchases' },
        h('h2', { id: 'cu-purchases', class: 'po-panel__title' }, 'Purchases'),
        table.el,
      );
    }

    outlet.append(page);
    void load();
    return () => {
      destroyed = true;
    };
  },
};
