import { h } from '../../core/dom/h.js';
import { createBusiness } from '../../core/api/resources.js';
import { applyApiFieldErrors, describeApiError } from '../../core/forms/api-errors.js';
import {
  applyValidation,
  validateBranchCode,
  validateOptionalVat,
  validateText,
} from '../../core/forms/validators.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createAlert } from '../../components/feedback/alert.js';
import { toast } from '../../components/toast/toast.js';
import { createAuthCard } from '../auth/auth-card.js';

/**
 * First-run setup: creates the user's business, its first branch and their
 * owner membership in one server-side step. Also reachable with `?new=1` to
 * add a further business to an existing account.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  async render(outlet, ctx) {
    const { auth, workspace } = ctx.services;
    await workspace.ensureLoaded();
    const hasBusiness = workspace.getState().memberships.length > 0;
    const addingAnother = ctx.query.get('new') === '1';
    if (hasBusiness && !addingAnother) {
      await ctx.router.navigate('/', { replace: true });
      return;
    }

    const name = createInput({
      label: 'Business name',
      autocomplete: 'organization',
      attrs: { autofocus: '' },
    });
    const vat = createInput({
      label: 'VAT number (optional)',
      hint: 'Leave empty if you are not VAT registered. You can add it later in Settings.',
    });
    const branchName = createInput({ label: 'Branch name', value: 'Main branch' });
    const branchCode = createInput({
      label: 'Code',
      value: 'MAIN',
      hint: 'Short, e.g. JHB-01',
    });
    const alertSlot = h('div');
    const submit = /** @type {HTMLButtonElement} */ (
      createButton({
        label: 'Create business',
        type: 'submit',
        variant: 'primary',
        size: 'lg',
        block: true,
      })
    );

    const form = h(
      'form',
      {
        class: 'auth-form',
        novalidate: true,
        onSubmit: async (/** @type {SubmitEvent} */ event) => {
          event.preventDefault();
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
            {
              error: validateText(branchName.getValue(), 'a branch name', { min: 2 }),
              setError: branchName.setError,
              focus: branchName.focus,
            },
            {
              error: validateBranchCode(branchCode.getValue()),
              setError: branchCode.setError,
              focus: branchCode.focus,
            },
          ]);
          if (!valid) return;

          setButtonLoading(submit, true);
          try {
            const vatNumber = vat.getValue().trim();
            const { businessId } = await createBusiness({
              name: name.getValue().trim(),
              ...(vatNumber ? { vatNumber } : {}),
              branchName: branchName.getValue().trim(),
              branchCode: branchCode.getValue().trim(),
            });
            await workspace.load();
            await workspace.setActiveBusiness(businessId);
            toast.success('Your business is ready', {
              message: 'You are the owner. Invite your team from Employees.',
            });
            await ctx.router.navigate('/', { replace: true });
          } catch (error) {
            setButtonLoading(submit, false);
            const marked = applyApiFieldErrors(error, {
              name,
              vatNumber: vat,
              branchName,
              branchCode,
            });
            if (!marked) {
              alertSlot.append(createAlert({ tone: 'danger', message: describeApiError(error) }));
            }
          }
        },
      },
      alertSlot,
      name.el,
      vat.el,
      h('p', { class: 'auth-form__section-title' }, 'Your first branch'),
      h('div', { class: 'auth-form__row' }, branchName.el, branchCode.el),
      submit,
    );

    const email = auth.getState().user?.email;
    outlet.append(
      createAuthCard({
        title: 'Set up your business',
        description:
          'Tell us about your business and its first branch. You will be its owner and can invite colleagues afterwards.',
        wide: true,
        children: form,
        footer: h(
          'span',
          null,
          email ? `Signed in as ${email}. ` : '',
          h(
            'button',
            {
              type: 'button',
              class: 'link-button',
              onClick: () => void auth.signOut(),
            },
            'Sign out',
          ),
        ),
      }),
    );
  },
};
