import { formatCentsForInput, parseMoney } from '../../core/format/money-input.js';
import { createInput } from './input.js';

/**
 * Rand amount field. Shows an "R" prefix, accepts what people naturally type
 * ("49.99", "49,99", "R 1 234,50") and turns it into whole cents, refusing
 * anything ambiguous (see core/format/money-input.js).
 *
 * @param {{
 *   label: string,
 *   valueCents?: number,
 *   hint?: string,
 *   optional?: boolean,
 *   disabled?: boolean,
 *   size?: 'md' | 'lg',
 * }} options
 */
export function createMoneyField(options) {
  const field = createInput({
    label: options.label,
    prefix: 'R',
    inputMode: 'decimal',
    placeholder: '0.00',
    autocomplete: 'off',
    hint: options.hint,
    disabled: options.disabled,
    size: options.size,
    value: options.valueCents === undefined ? undefined : formatCentsForInput(options.valueCents),
  });

  return {
    ...field,
    /**
     * Reads and validates the field, showing any problem on it.
     *
     * @returns {{ ok: true, cents: number } | { ok: false }}
     */
    read() {
      const raw = field.getValue().trim();
      if (raw === '' && options.optional) {
        field.setError(null);
        return { ok: true, cents: 0 };
      }
      const parsed = parseMoney(raw);
      if (!parsed.ok) {
        field.setError(parsed.message);
        return { ok: false };
      }
      field.setError(null);
      return { ok: true, cents: parsed.cents };
    },
  };
}
