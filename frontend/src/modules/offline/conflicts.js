import { formatMoney } from '../../core/format/money.js';
import { formatBps } from '../../core/format/percent.js';
import { formatQuantity } from '../../core/format/quantity.js';

/**
 * What a flagged difference means, in plain words, with the amounts. Used on the device's
 * list of offline sales and on the manager's review screen.
 *
 * @param {Partial<import('../../core/api/resources.js').OfflineConflict> & { kind: string, description: string }} conflict
 * @returns {{ title: string, detail: string }}
 */
export function describeConflict(conflict) {
  const c = /** @type {any} */ (conflict);
  switch (conflict.kind) {
    case 'price_changed':
      return {
        title: `Price changed: ${conflict.description}`,
        detail: `Sold at ${formatMoney(c.soldCents)}; the price now is ${formatMoney(c.currentCents)}. The customer paid ${formatMoney(c.soldCents)}.`,
      };
    case 'rate_changed':
      return {
        title: `VAT rate changed: ${conflict.description}`,
        detail: `Sold with VAT at ${formatBps(c.soldBps)}; the rate now is ${formatBps(c.currentBps)}.`,
      };
    case 'no_longer_for_sale':
      return {
        title: `No longer for sale: ${conflict.description}`,
        detail: 'It was switched off after the catalogue was downloaded, but the customer has it.',
      };
    case 'stock_recount':
      return {
        title: `Stock needs a recount: ${conflict.description}`,
        detail: `Stock is now ${formatQuantity(c.quantityAfter)}. Another till may have sold the same stock while disconnected.`,
      };
    default:
      return { title: conflict.description, detail: '' };
  }
}
