import { createBadge, updateBadge } from '../../components/badge/badge.js';
import { attachTooltip } from '../../components/tooltip/tooltip.js';
import { describeSystemStatus } from '../services/system-status.js';

/**
 * Live connection pill for the top bar. The label text carries the state,
 * so it is meaningful without colour; a polite live region announces
 * changes (e.g. going offline mid-shift).
 *
 * @param {import('../services/system-status.js').SystemStatusStore} status
 * @returns {{ el: HTMLElement, destroy: () => void }}
 */
export function createStatusIndicator(status) {
  const badge = createBadge({
    label: 'Connecting…',
    tone: 'neutral',
    dot: true,
    className: 'status-indicator',
  });
  badge.setAttribute('role', 'status');
  badge.tabIndex = 0;

  let detachTooltip = () => {};
  let lastDetail = '';

  const unsubscribe = status.subscribe((state) => {
    const summary = describeSystemStatus(state);
    updateBadge(badge, { label: summary.label, tone: summary.tone });
    if (summary.detail !== lastDetail) {
      lastDetail = summary.detail;
      detachTooltip();
      detachTooltip = attachTooltip(badge, summary.detail, { placement: 'bottom' });
    }
  });

  return {
    el: badge,
    destroy: () => {
      unsubscribe();
      detachTooltip();
    },
  };
}
