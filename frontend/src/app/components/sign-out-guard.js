import { h } from '../../core/dom/h.js';
import { createButton } from '../../components/button/button.js';
import { createModal } from '../../components/overlay/modal.js';

/**
 * Signing out while offline sales have not reached the server: say so, offer to send them,
 * and let the person choose. Their sales are never deleted by signing out; they stay on
 * this device and are sent the next time the same person signs in here. Resolves `true`
 * when the person chooses to sign out anyway.
 *
 * @param {{
 *   offline: import('../../core/offline/offline-service.js').OfflineService,
 *   count: number,
 * }} options
 * @returns {Promise<boolean>}
 */
export function confirmSignOutWithUnsentSales({ offline, count }) {
  const stay = createButton({
    label: 'Stay signed in',
    variant: 'primary',
    onClick: () => modal.close('stay'),
  });
  const send = createButton({
    label: 'Send sales now',
    variant: 'secondary',
    icon: 'refresh-cw',
    onClick: async () => {
      await offline.syncNow();
      if (offline.getState().queue.unsynced === 0) modal.close('sent');
    },
  });
  const leave = createButton({
    label: 'Sign out anyway',
    variant: 'ghost',
    onClick: () => modal.close('signout'),
  });
  const noun = count === 1 ? 'sale' : 'sales';
  const modal = createModal({
    title: `${count} offline ${noun} not sent yet`,
    size: 'sm',
    content: h(
      'p',
      { class: 'text-muted' },
      `${count === 1 ? 'It is' : 'They are'} only on this device so far. Signing out will not delete ${count === 1 ? 'it' : 'them'}: ${count === 1 ? 'it is' : 'they are'} kept here and sent the next time you sign in on this device. Until then ${count === 1 ? 'it is' : 'they are'} not on the server, in reports or in stock.`,
    ),
    footer: [leave, send, stay],
    initialFocus: stay,
  });
  return modal.open().then((result) => result === 'signout' || result === 'sent');
}
