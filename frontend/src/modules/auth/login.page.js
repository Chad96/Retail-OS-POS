import { h } from '../../core/dom/h.js';
import { safeNext } from '../../core/router/safe-next.js';
import { applyValidation, validateEmail } from '../../core/forms/validators.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createInput } from '../../components/form/input.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createAuthCard } from './auth-card.js';

/** @type {import('../../app/page.js').Page} */
export default {
  render(outlet, ctx) {
    const { auth } = ctx.services;
    const next = safeNext(ctx.query.get('next'));
    const query = next ? `?next=${encodeURIComponent(next)}` : '';

    const email = createInput({
      label: 'Email',
      type: 'email',
      autocomplete: 'email',
      attrs: { autofocus: '' },
    });
    const password = createInput({
      label: 'Password',
      type: 'password',
      autocomplete: 'current-password',
    });
    const alertSlot = h('div');
    const submit = /** @type {HTMLButtonElement} */ (
      createButton({
        label: 'Sign in',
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
              error: validateEmail(email.getValue()),
              setError: email.setError,
              focus: email.focus,
            },
            {
              error: password.getValue() ? null : 'Enter your password.',
              setError: password.setError,
              focus: password.focus,
            },
          ]);
          if (!valid) return;

          setButtonLoading(submit, true);
          const result = await auth.signIn(email.getValue().trim(), password.getValue());
          if (!result.ok) {
            setButtonLoading(submit, false);
            alertSlot.append(createAlert({ tone: 'danger', message: result.message }));
            password.setValue('');
            password.focus();
            return;
          }
          await ctx.router.navigate(next ?? '/', { replace: true });
        },
      },
      alertSlot,
      email.el,
      password.el,
      submit,
    );

    outlet.append(
      createAuthCard({
        title: 'Sign in',
        description: 'Welcome back. Sign in to continue to RetailOS POS.',
        children: form,
        footer: h(
          'span',
          null,
          'New to RetailOS? ',
          h('a', { href: `/signup${query}` }, 'Create an account'),
        ),
      }),
    );
  },
};
