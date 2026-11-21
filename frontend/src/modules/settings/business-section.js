import { h } from '../../core/dom/h.js';
import { getBusiness, updateBusiness } from '../../core/api/resources.js';
import { applyApiFieldErrors, describeApiError } from '../../core/forms/api-errors.js';
import { applyValidation, validateOptionalVat, validateText } from '../../core/forms/validators.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { toast } from '../../components/toast/toast.js';

/**
 * Business details. Everyone in the business can see them; only people with
 * `business.manage` get editable fields (the server enforces the same rule).
 *
 * @param {{ workspace: import('../../core/auth/workspace-store.js').WorkspaceStore }} deps
 */
export function createBusinessSection({ workspace }) {
  const canManage = workspace.can('business.manage');
  const section = h('section', { class: 'surface', 'aria-labelledby': 'business-title' });

  const header = h(
    'div',
    { class: 'surface__header' },
    h(
      'div',
      null,
      h('h2', { class: 'surface__title', id: 'business-title' }, 'Business details'),
      h(
        'p',
        { class: 'text-muted' },
        canManage ? 'Shown on your tax invoices and receipts.' : 'Only an owner can change these.',
      ),
    ),
  );
  const body = h('div', { class: 'surface__body' });
  section.append(header, body);

  async function load() {
    body.replaceChildren(createLoadingRegion({ lines: 4, label: 'Loading business details…' }));
    try {
      renderForm(await getBusiness());
    } catch (error) {
      body.replaceChildren(
        createErrorState({
          title: 'Could not load business details',
          description: describeApiError(error),
          onRetry: load,
          compact: true,
        }),
      );
    }
  }

  /** @param {import('../../core/api/resources.js').Business} business */
  function renderForm(business) {
    const name = createInput({
      label: 'Business name',
      value: business.name,
      readOnly: !canManage,
    });
    const vat = createInput({
      label: 'VAT number',
      value: business.vatNumber ?? '',
      readOnly: !canManage,
      hint: canManage ? 'Leave empty if you are not VAT registered.' : undefined,
    });
    const currency = createInput({
      label: 'Currency',
      value: business.currencyCode,
      readOnly: true,
    });
    const timezone = createInput({ label: 'Time zone', value: business.timezone, readOnly: true });
    const alertSlot = h('div');
    const save = /** @type {HTMLButtonElement} */ (
      createButton({ label: 'Save changes', type: 'submit', variant: 'primary' })
    );

    body.replaceChildren(
      h(
        'form',
        {
          class: 'business-form',
          novalidate: true,
          onSubmit: async (/** @type {SubmitEvent} */ event) => {
            event.preventDefault();
            if (!canManage) return;
            alertSlot.replaceChildren();

            const valid = applyValidation([
              {
                error: validateText(name.getValue(), 'your business name', { min: 2 }),
                setError: name.setError,
                focus: name.focus,
              },
              {
                error: validateOptionalVat(vat.getValue()),
                setError: vat.setError,
                focus: vat.focus,
              },
            ]);
            if (!valid) return;

            setButtonLoading(save, true);
            try {
              const vatNumber = vat.getValue().trim();
              const updated = await updateBusiness({
                name: name.getValue().trim(),
                vatNumber: vatNumber || null,
              });
              toast.success('Business details saved', { duration: 2500 });
              // The business name also appears in the account menu.
              void workspace.load();
              renderForm(updated);
            } catch (error) {
              setButtonLoading(save, false);
              if (!applyApiFieldErrors(error, { name, vatNumber: vat })) {
                alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
              }
            }
          },
        },
        alertSlot,
        h('div', { class: 'business-form__grid' }, name.el, vat.el, currency.el, timezone.el),
        canManage ? h('div', { class: 'business-form__actions' }, save) : null,
      ),
    );
  }

  void load();
  return section;
}
