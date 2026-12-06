import { h } from '../../core/dom/h.js';
import { createBadge, updateBadge } from '../../components/badge/badge.js';
import './sync-indicator.css';

/**
 * What the queue of offline sales looks like in words. Pure, so it can be tested. The label
 * carries the meaning, so it is clear without colour.
 *
 * @param {import('../../core/offline/offline-service.js').QueueCounts} queue
 * @param {boolean} syncing
 * @returns {{ label: string, tone: 'neutral' | 'info' | 'warning' | 'danger' } | null} null when there is nothing to show
 */
export function describeSync(queue, syncing) {
  if (queue.review > 0) {
    return {
      label: `${queue.review} offline ${queue.review === 1 ? 'sale needs' : 'sales need'} attention`,
      tone: 'danger',
    };
  }
  if (syncing && queue.unsynced > 0) return { label: 'Sending offline sales…', tone: 'info' };
  if (queue.failed > 0) {
    return {
      label: `${queue.unsynced} offline ${queue.unsynced === 1 ? 'sale' : 'sales'} waiting to send`,
      tone: 'warning',
    };
  }
  if (queue.unsynced > 0) {
    return {
      label: `${queue.unsynced} offline ${queue.unsynced === 1 ? 'sale' : 'sales'} waiting to send`,
      tone: 'warning',
    };
  }
  return null;
}

/**
 * A link in the top bar that appears only while offline sales are waiting to reach the
 * server, and takes the person to the list of them.
 *
 * @param {import('../../core/offline/offline-service.js').OfflineService} offline
 * @returns {{ el: HTMLElement, destroy: () => void }}
 */
export function createSyncIndicator(offline) {
  const badge = createBadge({ label: '', tone: 'warning', dot: true, className: 'sync-indicator' });
  const link = h(
    'a',
    {
      class: 'sync-indicator__link',
      href: '/offline-sales',
      'aria-label': 'Offline sales waiting to send. Open the list.',
    },
    badge,
  );
  const el = h('span', { class: 'sync-indicator', role: 'status', hidden: true }, link);

  const draw = (
    /** @type {import('../../core/offline/offline-service.js').OfflineState} */ state,
  ) => {
    const summary = describeSync(state.queue, state.syncing);
    el.hidden = summary === null;
    if (!summary) return;
    updateBadge(badge, { label: summary.label, tone: summary.tone });
    link.setAttribute('aria-label', `${summary.label}. Open the list.`);
  };
  const unsubscribe = offline.subscribe(draw);
  draw(offline.getState());

  return { el, destroy: unsubscribe };
}
