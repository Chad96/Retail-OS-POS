# Catalogue, prices and VAT (Phase 3a)

What exists after slice 3a: products, variants, barcodes, categories and VAT categories. Stock levels, movements, transfers, stocktakes, CSV import/export and images are slices 3b and 3c.

## Shape

- A **product** is what you think of as one item ("Rooibos tea 80s"). It has a category, a VAT category, a unit and a "track stock" flag.
- A **variant** is the thing that is actually sold (a size, a colour). Every product has at least one: a single-variant product has one default variant. SKU, selling price and barcodes belong to the variant.
- **Barcodes** are unique per business, many per variant. SKUs are unique per business, ignoring case.
- Nothing is deleted. Products, variants and categories are **archived**, and each row carries `version` and `updated_at` so offline sync can reconcile later.
- **Cost prices** live in `variant_costs`, readable only with `products.view_costs` (owner and manager). A cashier's API responses leave cost out entirely.

## Money and VAT

- Money is **integer cents** (max R 99,999,999.99). There is no floating point anywhere in the price path.
- Selling prices are **VAT-inclusive** (the South African norm). The VAT inside a price is `round-half-up(price x rate / (10000 + rate))`, with the rate in basis points, computed on exact integers in [backend/src/core/money/vat.ts](../../backend/src/core/money/vat.ts). The server returns it with every variant, so the browser never does tax arithmetic.
- Rates are **dated and append-only** (`tax_rates`). A change adds a row; the rate in force is the latest one with `effective_from` on or before today in the business's time zone. Old sales therefore keep the rate they were made under (Phase 4 will snapshot it onto each sale line).
- New businesses get Standard (15%), Zero-rated and Exempt. **The owner must confirm the standard rate against SARS**: the Settings > VAT tab says so.
- Zero-rated and exempt categories must stay at 0%. A new rate can be dated at most 2 years ahead.

## Entering prices

The money field accepts `49.99`, `49,99`, `R 1 234,50`, `1,234.50` and `1.234,50`. It refuses ambiguous input such as `12,500` (twelve and a half rand, or twelve thousand five hundred?) and asks the person to retype it, rather than guessing a price.

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `products.view` | yes | yes | yes |
| `products.view_costs` | yes | yes | |
| `products.manage` | yes | yes | |

VAT categories and rates need `business.manage` (owner).
