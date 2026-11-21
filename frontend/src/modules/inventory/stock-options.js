/**
 * What each stock movement reason is called, and which way it moves stock.
 * `sign` is +1 (adds), -1 (removes) or 0 (the person chooses, e.g. a correction).
 */
export const ADJUSTMENT_REASONS = [
  { value: 'stock_in', label: 'Stock in (delivery or found stock)', sign: 1 },
  { value: 'opening_balance', label: 'Opening stock (first count)', sign: 1 },
  { value: 'damaged', label: 'Damaged', sign: -1 },
  { value: 'expired', label: 'Expired', sign: -1 },
  { value: 'lost', label: 'Lost or stolen', sign: -1 },
  { value: 'returned_to_supplier', label: 'Returned to supplier', sign: -1 },
  { value: 'correction', label: 'Correction after a count', sign: 0 },
];

/** Short label for the history list; includes reasons people cannot pick directly. */
export function reasonLabel(/** @type {string} */ reason) {
  if (reason === 'reversal') return 'Reversal';
  const found = ADJUSTMENT_REASONS.find((r) => r.value === reason);
  return found ? found.label.split(' (')[0] : reason;
}

/** "Name - Variant", or just the name for a single-variant product. */
export function itemName(/** @type {{ productName: string, variantName: string }} */ item) {
  return item.variantName ? `${item.productName} - ${item.variantName}` : item.productName;
}
