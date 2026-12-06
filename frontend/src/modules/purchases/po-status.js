import { createBadge } from '../../components/badge/badge.js';

/**
 * How a purchase order's status reads on screen. A submitted order is "waiting for
 * approval": it has been sent for a manager to look at, but nothing has gone to the
 * supplier until it is approved.
 */
export const PO_STATUS_LABEL = /** @type {const} */ ({
  draft: 'Draft',
  submitted: 'Waiting for approval',
  approved: 'Approved',
  partially_received: 'Part received',
  received: 'Received',
  closed: 'Closed short',
  cancelled: 'Cancelled',
});

const TONE = /** @type {const} */ ({
  draft: 'neutral',
  submitted: 'warning',
  approved: 'success',
  partially_received: 'info',
  received: 'success',
  closed: 'neutral',
  cancelled: 'neutral',
});

/** @param {import('../../core/api/resources.js').PurchaseOrderStatus} status */
export function poStatusBadge(status) {
  return createBadge({ label: PO_STATUS_LABEL[status], tone: TONE[status], dot: true });
}

/** The order's number, or "Draft" while it has none (the number is taken when it is submitted). */
export const poTitle = (/** @type {{ poNumber: string | null }} */ order) =>
  order.poNumber ?? 'Draft';
