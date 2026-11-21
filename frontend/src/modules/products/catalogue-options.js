/**
 * Shared option lists and small helpers for the catalogue screens.
 */

/** Selling units. The values match the database's allowed list. */
export const UNIT_OPTIONS = [
  { value: 'each', label: 'Each (items you count)' },
  { value: 'kg', label: 'Kilograms (kg)' },
  { value: 'g', label: 'Grams (g)' },
  { value: 'l', label: 'Litres (l)' },
  { value: 'ml', label: 'Millilitres (ml)' },
  { value: 'm', label: 'Metres (m)' },
  { value: 'box', label: 'Box' },
  { value: 'pack', label: 'Pack' },
];

/** Short label for a unit, shown next to quantities and badges. */
export function unitLabel(/** @type {string} */ unit) {
  return UNIT_OPTIONS.find((option) => option.value === unit)?.label.split(' (')[0] ?? unit;
}

/**
 * Options for a category select, with an explicit "no category" choice.
 *
 * @param {Array<{ id: string, name: string, isActive?: boolean }>} categories
 * @param {string | null} [currentId] kept selectable even if archived
 */
export function categoryOptions(categories, currentId = null) {
  return [
    { value: '', label: 'No category' },
    ...categories
      .filter((category) => category.isActive !== false || category.id === currentId)
      .map((category) => ({
        value: category.id,
        label: category.isActive === false ? `${category.name} (archived)` : category.name,
      })),
  ];
}

/**
 * Options for a VAT category select, showing today's rate.
 *
 * @param {Array<{ id: string, name: string, isActive: boolean, currentRateBps: number | null }>} taxCategories
 * @param {(bps: number) => string} formatRate
 */
export function taxCategoryOptions(taxCategories, formatRate) {
  return taxCategories
    .filter((category) => category.isActive)
    .map((category) => ({
      value: category.id,
      label:
        category.currentRateBps === null
          ? category.name
          : `${category.name} (${formatRate(category.currentRateBps)})`,
    }));
}

/**
 * Turns an API conflict (409) into a message on the right field.
 *
 * @param {unknown} error
 * @param {{ sku?: { setError: (m: string | null) => void, focus?: () => void },
 *           barcode?: { setError: (m: string | null) => void, focus?: () => void } }} fields
 * @returns {boolean} whether it was shown on a field
 */
export function markCatalogueConflict(error, fields) {
  if (!(error instanceof Error) || !('status' in error) || error.status !== 409) return false;
  const message = error.message;
  const target = /sku/i.test(message)
    ? fields.sku
    : /barcode/i.test(message)
      ? fields.barcode
      : null;
  if (!target) return false;
  target.setError(message);
  target.focus?.();
  return true;
}
