import { h } from '../../core/dom/h.js';
import { safeNext } from '../../core/router/safe-next.js';
import { createButton } from '../../components/button/button.js';
import { createAuthCard } from '../../modules/auth/auth-card.js';

/**
 * Shown when the user's workspace could not be loaded (server unreachable or
 * failing). Retrying re-runs the load and returns to where they were going.
 *
 * @type {import('../page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace, auth } = ctx.services;
    const next = safeNext(ctx.query.get('next')) ?? '/';
    const detail = workspace.getState().error;

    const retry = createButton({
      label: 'Try again',
      icon: 'refresh-cw',
      variant: 'primary',
      size: 'lg',
      block: true,
      onClick: async () => {
        workspace.clear();
        await ctx.router.navigate(next, { replace: true });
      },
    });

    outlet.append(
      createAuthCard({
        title: 'We could not reach the server',
        description:
          'Your account is fine, but your workspace did not load. Check your connection and try again.',
        children: [detail ? h('p', { class: 'text-muted' }, detail) : null, retry],
        footer: h(
          'button',
          { type: 'button', class: 'link-button', onClick: () => void auth.signOut() },
          'Sign out',
        ),
      }),
    );
  },
};
