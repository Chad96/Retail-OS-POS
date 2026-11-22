# Checkout (Phase 4a)

What exists after slice 4a: the till screen, server-priced sales, discounts, cash and card payments, invoice numbers and the stock effect. Receipts, the sales list and parked sales are slice 4b; refunds and exchanges are slice 4c. Registers and shifts arrive in Phase 5, so a sale is recorded against a branch and a cashier but not yet against a cash drawer.

## The rule that matters most

**The database prices every sale. The browser never says what anything costs.** A sale request carries only *what* is sold (item and quantity, plus any discount the person asked for) and *how* it is paid. `create_sale` reads the current price, VAT rate and stock inside one transaction and works out everything else. The API rejects any request that includes a price, VAT rate, total, cashier or business id. The totals the till shows while building a sale are a preview computed with the same rules (see below); the sale record, the receipt and the stock all come from the server's numbers.

## How a sale is worked out

All amounts are whole cents and VAT-inclusive, rounded half up.

1. **Line gross** = price x quantity (quantities may have up to 3 decimals, for weighed goods).
2. **Line discount**: a percentage (0-100, up to 2 decimals) or a fixed amount, never more than the line.
3. **Whole-sale discount** (percentage or amount): shared across the lines in proportion to what each costs after its own discount. Leftover cents go to the largest remainders, earliest line first on a tie, so the parts always add up exactly.
4. **Line total** = gross - line discount - its share of the sale discount.
5. **VAT** on each line = the VAT contained in the line total: `total x rate / (10000 + rate)` with the rate in basis points, using the rate in force today in the business's time zone. Zero-rated and exempt items carry none. The sale's VAT is the sum of the lines.
6. **Cash rounding.** When the **whole** sale is paid in cash, the amount due is rounded to the nearest 5 cents (1 and 2 round down, 3 and 4 round up) because 1c and 2c coins are gone. The rounding is stored on the sale (`rounding_cents`, at most 2c either way) so the books reconcile: `amount_due = total + rounding`. Card payments, and any split that includes a card, are never rounded. A one or two cent sale paid in cash rounds to nothing due.

The browser preview ([frontend/src/core/pricing/cart.js](../../frontend/src/core/pricing/cart.js)) uses the same rules with exact integer arithmetic. [tests/fixtures/pricing-vectors.json](../../tests/fixtures/pricing-vectors.json) holds baskets with the totals the database produces; both the database tests and the browser tests are held to it, so the total a cashier sees is the total the customer pays.

## Payments

- **Cash**: the amount handed over; change is the difference to what is due. One cash entry per sale.
- **Card**: an amount and the **approval reference shown by the card machine**, which is required. We only record a card payment someone confirmed on the machine; we never say a card payment succeeded on our own, and never store card numbers.
- **Split**: card for part, cash for the rest. Card amounts may not exceed the amount due; cash must cover the remainder.
- The till shows what is still short, and refuses to complete until the payment covers the amount due.

## Discounts

Owners and managers only (`sales.discount`); a cashier is not offered the buttons and the database refuses a discount from anyone without the permission. A whole-sale discount can carry a reason, stored on the sale.

## Stock

Each tracked item sold takes its quantity out of the branch through the stock ledger (a `sale` movement linked to the sale). Items that do not track stock make no movement.

**Selling more than the system counts is allowed.** Real counts are often wrong and refusing a customer at the till is costly, so the sale goes through, stock may go negative, and the till says so ("Stock needs a recount"). Manual adjustments and transfers still cannot take stock below zero.

## Invoice numbers

One series per business: `INV-000001`, `INV-000002`, ... Numbers are **sequential and gap-free**: the number is taken inside the same transaction as the sale, so a sale that fails uses none. (Taking the number holds one row briefly, so two tills never get the same number; this is fine at till speeds.)

## Retrying safely (idempotency)

Every sale carries a reference chosen by the till. If the same reference arrives again (a double click, a retry after a dropped connection, the same request twice at the same moment) the server returns the **first sale** (HTTP 200, `replayed: true`) and charges and moves stock exactly once. This is what makes "press Complete sale again" safe, and it is the foundation the offline queue builds on in Phase 9. A reference reused by a different person is refused.

## What a sale keeps

A completed sale is **immutable**: no update and no delete, for anyone, enforced by triggers and by removing the privilege from the backend role. Each line stores a snapshot of what was sold (description, SKU, unit, price, VAT category, rate and treatment), so history never changes when the catalogue does. What each line cost is kept in a separate table behind the cost permission, like cost prices. Mistakes are fixed by refunds (slice 4c), never by editing a sale.

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `sales.create` | yes | yes | yes |
| `sales.view` | yes | yes | yes |
| `sales.discount` | yes | yes | |
| `sales.refund` (used from 4c) | yes | yes | |

## The till

- Scan or search; a keyboard-wedge scanner types the code and presses Enter, which looks for an exact barcode or SKU first and otherwise searches by name. Typing anywhere with nothing focused lands in the scan box.
- Tap a product to add it (a product with several variants asks which one); change quantities with the buttons or by typing; remove a line; clear the sale (after confirming).
- Keyboard: **F2** scan box, **F9** take payment.
- On a phone or portrait tablet the products fill the screen and a bar at the bottom opens the sale as a sheet.
- Leaving the till with items in the sale asks before the page unloads. (Parking a sale to resume later is slice 4b.)
