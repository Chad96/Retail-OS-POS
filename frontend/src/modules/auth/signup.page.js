import { h } from '../../core/dom/h.js';
import { safeNext } from '../../core/router/safe-next.js';
import {
  MIN_PASSWORD_LENGTH,
  applyValidation,
  validateEmail,
  validateNewPassword,
  validateText,
} from '../../core/forms/validators.js';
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

    const fullName = createInput({
      label: 'Full name',
      autocomplete: 'name',
      attrs: { autofocus: '' },
    });
    const email = createInput({ label: 'Email', type: 'email', autocomplete: 'email' });
    const password = createInput({
      label: 'Password',
      type: 'password',
      autocomplete: 'new-password',
      hint: `At least ${MIN_PASSWORD_LENGTH} characters.`,
    });
    const alertSlot = h('div');
    const submit = /** @type {HTMLButtonElement} */ (
      createButton({
        label: 'Create account',
        type: 'submit',
        variant: 'primary',
        size: 'lg',
        block: true,
      })
    );

    const showCheckEmail = () => {
      outlet.replaceChildren(
        createAuthCard({
          title: 'Check your email',
          description: `We sent a confirmation link to ${email.getValue().trim()}. Open it to activate your account, then sign in.`,
          children: createButton({
            label: 'Go to sign in',
            href: `/login${query}`,
            variant: 'primary',
            size: 'lg',
            block: true,
          }),
        }),
      );
      /** @type {HTMLElement | null} */ (outlet.querySelector('[data-page-heading]'))?.focus();
    };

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
              error: validateText(fullName.getValue(), 'your name', { min: 2, max: 100 }),
              setError: fullName.setError,
              focus: fullName.focus,
            },
            {
              error: validateEmail(email.getValue()),
              setError: email.setError,
              focus: email.focus,
            },
            {
              error: validateNewPassword(password.getValue()),
              setError: password.setError,
              focus: password.focus,
            },
          ]);
          if (!valid) return;

          setButtonLoading(submit, true);
          const result = await auth.signUp({
            fullName: fullName.getValue().trim(),
            email: email.getValue().trim(),
            password: password.getValue(),
          });
          if (!result.ok) {
            setButtonLoading(submit, false);
            alertSlot.append(createAlert({ tone: 'danger', message: result.message }));
            return;
          }
          if (result.needsConfirmation) {
            showCheckEmail();
            return;
          }
          // Signed in already: the route guard sends people without a
          // business to onboarding, and invitees back to their invitation.
          await ctx.router.navigate(next ?? '/', { replace: true });
        },
      },
      alertSlot,
      fullName.el,
      email.el,
      password.el,
      submit,
    );

    outlet.append(
      createAuthCard({
        title: 'Create your account',
        description: 'Start with your details. Setting up your business comes next.',
        children: form,
        footer: h(
          'span',
          null,
          'Already have an account? ',
          h('a', { href: `/login${query}` }, 'Sign in'),
        ),
      }),
    );
  },
};
