# Catalogue, prices and VAT (Phase 3a)

What exists after slice 3a: products, variants, barcodes, categories and VAT categories. Stock levels, movements, transfers, stocktakes, CSV import/export and images are slices 3b and 3c.

## Shape

- A **product** is what you think of as one item ("Rooibos tea 80s"). It has a category, a VAT category, a unit and a "track stock" flag.
- A **variant** is the thing that is actually sold (a size, a colour). Every product has at least one: a single-variant product has one default variant. SKU, selling price and barcodes belong to the variant.
- **Barcodes** are unique per business, many per variant. SKUs are unique per business, ignoring case.
- Nothing is deleted. Products, variants and categories are **archived**, and each row carries `version` and `updated_at` so offline sync can reconcile later.
- **Cost prices** live in `variant_costs`, readable only with `products.view_costs` (owner and manager). A cashier's API responses leave cost out entirely. Cost prices **exclude VAT** (the catalogue labels them "Cost price (excl. VAT)"), matching purchase orders and the profit reports to come; selling prices are VAT-inclusive.

## Money and VAT

- Money is **integer cents** (max R 99,999,999.99). There is no floating point anywhere in the price path.
- Selling prices are **VAT-inclusive** (the South African norm). The VAT inside a price is `round-half-up(price x rate / (10000 + rate))`, with the rate in basis points, computed on exact integers in [backend/src/core/money/vat.ts](../../backend/src/core/money/vat.ts). The server returns it with every variant, so the browser never does tax arithmetic.
- Rates are **dated and append-only** (`tax_rates`). A change adds a row; the rate in force is the latest one with `effective_from` on or before today in the business's time zone. Old sales therefore keep the rate they were made under (Phase 4 will snapshot it onto each sale line).
- New businesses get Standard (15%), Zero-rated and Exempt. **The owner must confirm the standard rate against SARS**: the Settings > VAT tab says so.
- Zero-rated and exempt categories must stay at 0%. A new rate can be dated at most 2 years ahead.

## Entering prices

The money field accepts `49.99`, `49,99`, `R 1 234,50`, `1,234.50` and `1.234,50`. It refuses ambiguous input such as `12,500` (twelve and a half rand, or twelve thousand five hundred?) and asks the person to retype it, rather than guessing a price.

## CSV export and import

- **Export** writes one row per variant: Name, SKU, Variant, Category, VAT category, Unit, Track stock, Price (incl. VAT), Cost price, Barcodes. Cost price is left out entirely for people without `products.view_costs`. The file starts with a byte-order mark so Excel reads accents correctly, and any cell that starts with `=`, `+`, `-` or `@` gets a leading apostrophe so a spreadsheet cannot run it as a formula (an import removes that apostrophe again).
- **Import** accepts the same headings (and a few friendly aliases), in any order, with a comma or a semicolon separator and comma decimals, as South African spreadsheets write them. Unknown or repeated columns are refused, not ignored.
- Rows are matched by **SKU**. A new SKU creates a product; an existing SKU updates its name, price, cost, category, VAT category, unit and stock tracking, and adds any listed barcodes (it never removes barcodes). Switch "Update products that already exist" off to only add new ones. Each row is one product with one variant; products with several variants export as several rows and update row by row.
- Categories named in the file are created if new (an archived one is refused). An empty VAT category means the standard one; an unknown name is refused.
- **Nothing is half imported.** The whole file is checked first and every problem is listed with its line. The database then applies it in one transaction, reusing the same functions the screens use, so duplicate SKUs or barcodes and price limits are enforced identically. The preview runs the very same work and rolls it back, so it reports exactly what an import would do. Limits: 2,000 rows and 2 MB.
- Prices use the strict amount reader: `12,500` is refused instead of guessed.

## Pictures

- One main picture per product (not per variant), shown in the product list, the product page and, later, at the till.
- The picture is the request body of `PUT /v1/products/:id/image`. The server looks at the bytes, not the declared type: only real JPEG, PNG and WebP pictures are accepted (SVG, GIF and TIFF are refused, and so is a small file that expands into a huge image). It is turned upright, shrunk to fit 800 px, re-encoded as WebP and stripped of metadata such as camera and GPS data. Limit 5 MB.
- It is stored in a **private** Supabase Storage bucket (`product-images`, created on first use) under `<business>/<product>/<random>.webp`. Nothing is public; the product list and page carry a one-hour signed link, and a picture whose link has expired falls back to a placeholder.
- A replaced picture gets a new name, and the old file is deleted only after the new one is in place; a refused or failed upload leaves the current picture untouched.
- Cashiers see pictures; only people with `products.manage` change them.

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `products.view` | yes | yes | yes |
| `products.view_costs` | yes | yes | |
| `products.manage` | yes | yes | |

VAT categories and rates need `business.manage` (owner).
