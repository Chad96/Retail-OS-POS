import { h } from '../../core/dom/h.js';
import { acceptInvitation } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { toast } from '../../components/toast/toast.js';
import { createAuthCard } from '../auth/auth-card.js';
import { clearStoredToken, consumeTokenFromUrl } from './invite-token.js';

const THIS_PAGE = '/accept-invite';

/**
 * Landing page for invitation links. Works whether or not the visitor is
 * signed in: signed-out visitors are sent through sign-in / sign-up and
 * return here. Joining always needs an explicit click.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  async render(outlet, ctx) {
    const { auth, workspace } = ctx.services;
    const token = consumeTokenFromUrl();

    if (!token) {
      outlet.append(
        createAuthCard({
          title: 'This invitation link is incomplete',
          description:
            'Ask the person who invited you to send the full link again. It should end with a long code.',
          children: createButton({
            label: 'Go to sign in',
            href: '/login',
            variant: 'primary',
            block: true,
          }),
        }),
      );
      return;
    }

    await auth.whenReady();
    const user = auth.getState().user;

    if (!user) {
      const next = encodeURIComponent(THIS_PAGE);
      outlet.append(
        createAuthCard({
          title: 'You have been invited',
          description:
            'Sign in or create an account with the email address this invitation was sent to, then come back here to join.',
          children: [
            createButton({
              label: 'Create an account',
              href: `/signup?next=${next}`,
              variant: 'primary',
              size: 'lg',
              block: true,
            }),
            createButton({
              label: 'I already have an account',
              href: `/login?next=${next}`,
              size: 'lg',
              block: true,
            }),
          ],
        }),
      );
      return;
    }

    const alertSlot = h('div');
    const accept = /** @type {HTMLButtonElement} */ (
      createButton({
        label: 'Accept invitation',
        variant: 'primary',
        size: 'lg',
        block: true,
        onClick: async () => {
          alertSlot.replaceChildren();
          setButtonLoading(accept, true);
          try {
            const { businessId } = await acceptInvitation(token);
            clearStoredToken();
            await workspace.load();
            await workspace.setActiveBusiness(businessId);
            toast.success('You have joined the business');
            await ctx.router.navigate('/', { replace: true });
          } catch (error) {
            setButtonLoading(accept, false);
            alertSlot.append(
              createAlert({
                tone: 'danger',
                title: 'Could not accept this invitation',
                message:
                  error instanceof Error && 'status' in error && error.status === 404
                    ? `The link may have expired, been used already, or was sent to a different email address than ${user.email}. Ask for a new invitation.`
                    : describeApiError(error),
              }),
            );
          }
        },
      })
    );

    outlet.append(
      createAuthCard({
        title: 'Join the business',
        description: `You are signed in as ${user.email}. The invitation must have been sent to this address.`,
        children: [alertSlot, accept],
        footer: h(
          'button',
          { type: 'button', class: 'link-button', onClick: () => void auth.signOut() },
          'Use a different account',
        ),
      }),
    );
  },
};
