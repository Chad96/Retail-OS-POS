import { h } from '../../core/dom/h.js';
import { addTaxRate, createTaxCategory, listTaxCategories } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { applyValidation, validateText } from '../../core/forms/validators.js';
import { formatBps, parsePercentToBps } from '../../core/format/percent.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createSelect } from '../../components/form/select.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createModal } from '../../components/overlay/modal.js';
import { toast } from '../../components/toast/toast.js';
import '../products/products.css';

const TREATMENTS = [
  { value: 'standard', label: 'Standard rate' },
  { value: 'zero_rated', label: 'Zero-rated (0%)' },
  { value: 'exempt', label: 'Exempt (0%)' },
];

/** Today as YYYY-MM-DD in the browser's time zone (the server re-checks it). */
const today = () => {
  const now = new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/**
 * VAT categories and their rates. Only people with `business.manage` can
 * change them. Rates are never edited: a change adds a new dated rate, so old
 * sales keep the rate that applied when they were made.
 *
 * @param {{ workspace: import('../../core/auth/workspace-store.js').WorkspaceStore }} deps
 */
export function createVatSection({ workspace }) {
  const canManage = workspace.can('business.manage');
  const body = h('div', { class: 'surface__body' });
  const section = h(
    'section',
    { class: 'surface', 'aria-labelledby': 'vat-title' },
    h(
      'div',
      { class: 'surface__header' },
      h(
        'div',
        null,
        h('h2', { class: 'surface__title', id: 'vat-title' }, 'VAT'),
        h(
          'p',
          { class: 'text-muted' },
          'Selling prices include VAT. Please confirm the rates below with SARS or your accountant.',
        ),
      ),
    ),
    body,
  );

  async function load() {
    body.replaceChildren(createLoadingRegion({ lines: 4, label: 'Loading VAT categories' }));
    try {
      render(await listTaxCategories());
    } catch (error) {
      body.replaceChildren(
        createErrorState({
          title: 'Could not load VAT categories',
          description: describeApiError(error),
          onRetry: load,
          compact: true,
        }),
      );
    }
  }

  /** @param {import('../../core/api/resources.js').TaxCategory[]} categories */
  function render(categories) {
    body.replaceChildren(
      ...categories.map((category) =>
        h(
          'div',
          { class: 'vat-category' },
          h(
            'div',
            { class: 'vat-category__head' },
            h('h3', { class: 'vat-category__title' }, category.name),
            h(
              'div',
              { class: 'badge-row' },
              createBadge({
                label:
                  category.currentRateBps === null
                    ? 'No rate'
                    : `${formatBps(category.currentRateBps)} today`,
                tone: 'neutral',
              }),
              canManage && category.treatment === 'standard'
                ? createButton({
                    label: `Change ${category.name} rate`,
                    size: 'sm',
                    onClick: () => openRateDialog(category),
                  })
                : null,
            ),
          ),
          h(
            'ul',
            { class: 'vat-rates', 'aria-label': `Rate history for ${category.name}` },
            category.rates.map((rate) =>
              h('li', null, `${formatBps(rate.rateBps)} from ${rate.effectiveFrom}`),
            ),
          ),
        ),
      ),
      canManage
        ? h(
            'div',
            { class: 'vat-category' },
            createButton({
              label: 'New VAT category',
              icon: 'plus',
              onClick: () => openCategoryDialog(),
            }),
          )
        : null,
    );
  }

  /** @param {import('../../core/api/resources.js').TaxCategory} category */
  function openRateDialog(category) {
    const rate = createInput({
      label: 'New rate (%)',
      placeholder: 'e.g. 15',
      inputMode: 'decimal',
    });
    const from = createInput({
      label: 'Applies from',
      type: 'text',
      value: today(),
      hint: 'Format YYYY-MM-DD. Sales made before this date keep their old rate.',
    });
    const alertSlot = h('div');
    const save = /** @type {HTMLButtonElement} */ (
      createButton({ label: 'Add rate', variant: 'primary', type: 'submit' })
    );
    const form = h(
      'form',
      {
        class: 'dialog-form',
        novalidate: true,
        onSubmit: async (/** @type {SubmitEvent} */ event) => {
          event.preventDefault();
          alertSlot.replaceChildren();
          const parsed = parsePercentToBps(rate.getValue());
          const date = from.getValue().trim();
          const checks = applyValidation([
            {
              error: parsed.ok ? null : parsed.message,
              setError: rate.setError,
              focus: rate.focus,
            },
            {
              error: /^\d{4}-\d{2}-\d{2}$/.test(date) ? null : 'Use the format YYYY-MM-DD.',
              setError: from.setError,
              focus: from.focus,
            },
          ]);
          if (!checks || !parsed.ok) return;
          setButtonLoading(save, true);
          try {
            await addTaxRate(category.id, { rateBps: parsed.rateBps, effectiveFrom: date });
            toast.success('VAT rate added', { duration: 2500 });
            modal.close('saved');
            void load();
          } catch (error) {
            setButtonLoading(save, false);
            alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
          }
        },
      },
      alertSlot,
      rate.el,
      from.el,
    );
    const modal = createModal({
      title: `Change ${category.name} rate`,
      description: 'This adds a new dated rate. Earlier rates are kept.',
      content: form,
      footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
      initialFocus: rate.input,
    });
    // The submit button lives in the footer, outside the form: connect it by id.
    form.id = `vat-rate-form-${category.id}`;
    save.setAttribute('form', form.id);
    return modal.open();
  }

  function openCategoryDialog() {
    const name = createInput({ label: 'Category name', placeholder: 'e.g. Reduced rate' });
    const treatment = createSelect({ label: 'Treatment', options: TREATMENTS, value: 'standard' });
    const rate = createInput({ label: 'Rate (%)', placeholder: 'e.g. 15', inputMode: 'decimal' });
    const alertSlot = h('div');
    const save = /** @type {HTMLButtonElement} */ (
      createButton({ label: 'Create category', variant: 'primary', type: 'submit' })
    );
    const form = h(
      'form',
      {
        id: 'vat-category-form',
        class: 'dialog-form',
        novalidate: true,
        onSubmit: async (/** @type {SubmitEvent} */ event) => {
          event.preventDefault();
          alertSlot.replaceChildren();
          const zeroRate = treatment.getValue() !== 'standard';
          const parsed = zeroRate ? { ok: true, rateBps: 0 } : parsePercentToBps(rate.getValue());
          const checks = applyValidation([
            {
              error: validateText(name.getValue(), 'a category name', { max: 60 }),
              setError: name.setError,
              focus: name.focus,
            },
            {
              error: parsed.ok ? null : /** @type {any} */ (parsed).message,
              setError: rate.setError,
              focus: rate.focus,
            },
          ]);
          if (!checks || !parsed.ok) return;
          setButtonLoading(save, true);
          try {
            await createTaxCategory({
              name: name.getValue().trim(),
              treatment: /** @type {'standard' | 'zero_rated' | 'exempt'} */ (treatment.getValue()),
              rateBps: /** @type {number} */ (/** @type {any} */ (parsed).rateBps),
              effectiveFrom: today(),
            });
            toast.success('VAT category created', { duration: 2500 });
            modal.close('saved');
            void load();
          } catch (error) {
            setButtonLoading(save, false);
            alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
          }
        },
      },
      alertSlot,
      name.el,
      treatment.el,
      rate.el,
    );
    const modal = createModal({
      title: 'New VAT category',
      content: form,
      footer: [createButton({ label: 'Cancel', onClick: () => modal.close('cancel') }), save],
      initialFocus: name.input,
    });
    save.setAttribute('form', 'vat-category-form');
    return modal.open();
  }

  void load();
  return section;
}
