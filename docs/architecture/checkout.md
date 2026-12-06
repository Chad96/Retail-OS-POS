# Checkout (Phase 4a, 4b and 4c)

What exists after slice 4b: the till screen, server-priced sales, discounts, cash and card payments, invoice numbers and the stock effect (4a); receipts, the sales history and parked sales (4b); refunds and exchanges (4c). Registers and shifts (Phase 5, see [registers.md](registers.md)) tie each sale to a cash drawer where a branch has one.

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

A completed sale is **immutable**: no update and no delete, for anyone, enforced by triggers and by removing the privilege from the backend role. Each line stores a snapshot of what was sold (description, SKU, unit, price, VAT category, rate and treatment), so history never changes when the catalogue does. What each line cost is kept in a separate table behind the cost permission, like cost prices. Mistakes are fixed by refunds (see below), never by editing a sale.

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
- Leaving the till with items in the sale asks before the page unloads. To set a sale aside instead, park it (see below).

## Receipts (4b)

A receipt is rendered from the **stored sale**, never from what the till remembers, so a reprint always shows what was recorded. `GET /v1/sales/:id` returns the lines, payments, VAT summary by rate and a `receipt` header block (business name, VAT number, the branch's address and phone, and the business time zone). The browser only arranges those numbers ([receipt-format.js](../../frontend/src/modules/sales/receipt-format.js)); it never prices, discounts or taxes anything.

- **Where it appears:** the "Receipt" button on the sale-complete dialog, and any sale in the history.
- **Printing:** the browser's own print dialog, for 58 mm and 80 mm rolls. The paper size is a per-device preference. Only the receipt prints (the rest of the page is hidden while printing). Direct ESC/POS printing, cutters and cash-drawer kicks belong to the hardware phase and a desktop bridge; browser printing is not promised to work with every printer.
- **Time:** shown in the business's time zone, not the device's.
- **Cards:** the receipt shows the approval reference from the card machine; card numbers are never stored or printed.

### Tax invoice wording (needs professional review)

A business **with a VAT number** gets a "Tax invoice"; one **without** gets a plain "Receipt". SARS allows an *abridged* tax invoice up to R5 000; above that a *full* tax invoice must also name the customer (name, address, VAT number). Customers are optional (Phase 7; see [customers.md](customers.md)) and the receipt shows the customer's name when there is one, but the till does not yet capture the VAT number and address a full invoice needs, so above the limit the receipt is headed "Sales receipt" and says it is not a full tax invoice, rather than claiming a status it cannot back up. The limit is one constant (`ABRIDGED_INVOICE_LIMIT_CENTS`) in `receipt-format.js`, to be confirmed against current SARS guidance and reviewed by a tax professional before commercial use (master spec, section 11).

## Sales history (4b)

`/sales` lists a branch's completed sales, newest first, following the branch switcher. Filter by invoice number, by **day** (`from` and `to`, inclusive, read as calendar days in the business's time zone: a sale at 00:30 in Johannesburg belongs to the new day) and by cashier ("only my sales"). The filters and page live in the address bar. Reading is `sales.view` (all three roles) and the existing branch-access rules apply; there is still no way to change or delete a sale.

## Parked sales (4b)

A cashier can set a half-built sale aside and pick it up again, on this till or another at the same branch.

- **Not a sale.** Parking charges nothing, uses no invoice number and moves no stock. It is only a saved basket, so (unlike a completed sale) it can be deleted: picking it up or discarding it removes it.
- **Stores what, never how much.** `parked_sales.cart` holds items, quantities and discounts. The API rejects prices and totals exactly as it does for a real sale. On pick-up the server re-reads each item and returns **today's** price, VAT rate and picture, so a parked sale can never carry a stale price into a real one. An item that was removed or switched off while parked comes back with no product; the till leaves it out and tells the cashier which sale it was.
- **Picked up once.** Taking it removes it in a single statement, so two tills pressing "Pick up" at the same moment get one success and one "already picked up".
- **Nothing in progress is overwritten.** The till only picks up a parked sale when its own basket is empty; park or finish the current sale first.
- **Who and where.** Anyone with `sales.create` at a branch sees and picks up its parked sales (a customer may return to another till), and the list says who parked each. A branch the caller cannot use looks like one that does not exist. Discounts can only be parked by people allowed to discount; a cashier who picks up a manager's discounted basket gets it without the discount.
- **Limits.** 50 parked sales per branch, 100 lines each.
- **Audit.** `sale.parked`, `sale.resumed` and `sale.park_discarded`.
- **Offline.** Parked sales live on the server, so parking and picking up need a connection. Local-only parking for offline tills is Phase 9.

Endpoints (all `sales.create`): `GET /v1/parked-sales?branchId=`, `POST /v1/parked-sales`, `POST /v1/parked-sales/:id/resume`, `DELETE /v1/parked-sales/:id`.

## Refunds and exchanges (4c)

A completed sale never changes. A return or a mistake is put right by a **refund**: a new record linked to the sale. In South Africa a refund of a tax invoice is a **credit note** (it reduces the VAT on the invoice), so each refund has its own gap-free number in a separate series (`CN-000001`), taken inside the same transaction, like invoice numbers. The document is headed "Credit note" for a VAT-registered business and "Refund receipt" otherwise, and refers back to the invoice it adjusts.

**Who:** owners and managers only (`sales.refund`). Anyone who may view sales may read a credit note. A reason is required, and the refund is audited as `sale.refunded`.

**The rule that matters most, again:** the database works out every amount. The browser says WHICH lines (by the line number on the receipt) and HOW MANY, whether returned items are damaged, and how the money goes back. The API rejects any amount, total or user id. The refund dialog shows a preview computed with the same rules ([refund.js](../../frontend/src/core/pricing/refund.js)); the credit note always shows what the server stored.

### How a refund is worked out

1. **What the customer actually paid.** A line's value is its line total after discounts (including its share of any whole-sale discount), not the shelf price.
2. **Cumulative shares.** A line refunded in parts is worked out cumulatively: `round_half_up(line total x quantity refunded so far / quantity sold)`. This refund's share is the difference from the previous cumulative figure. So a line of three units worth R20.00 refunds as R6.67, R6.66, R6.67: several partial refunds add up to **exactly** what was paid, never a cent more, and refunding the whole line gives back exactly the line total.
3. **VAT** is the VAT contained in each cumulative amount (same function as a sale), never more than the line carried, so the VAT across all refunds of a line adds up to the sale's VAT. Zero-rated and exempt items carry none.
4. **Nothing is refunded twice.** The quantity still refundable is what was sold minus what earlier refunds took back. Two people refunding the same item at the same moment: one succeeds, one is told it was already refunded (the refund is serialised per sale).

### How the money goes back

- **Card:** an amount and the **reference shown by the card machine for the refund**, which is required: we never claim a card refund succeeded on our own. A sale's card refunds are limited to what was paid by card on that sale, less card refunds already made, so money only returns to cards that paid.
- **Cash:** never named; it is whatever the cards do not cover. When the **whole** refund goes back in cash it is rounded to the nearest 5 cents, as a cash sale is (stored on the refund as `rounding_cents`, so the books reconcile: `paid_out = total + rounding`). Anything involving a card is not rounded.
- The till shows how much goes to the card and how much in cash, and refuses to submit a payout that does not add up.

### Stock

Returned items go back into the stock of the branch where they came in (which may differ from the sale's branch) as a `refund` movement linked to the credit note. Ticking "Damaged" leaves them out of stock (the credit note records that they were not returned to stock). Items that do not track stock make no movement.

### Exchanges

An exchange is a refund marked `kind = exchange`. After it, the credit note offers "Ring up the replacement", which opens the till with a note that is kept on the new sale (`Exchange for INV-000012 (credit note CN-000003)`), so the two records can be matched up.

**Known limitation:** the two are separate transactions, not one netted settlement. The customer is paid back for what they return (cash or card) and pays in full for the replacement. The totals are right and both records are auditable, but the till does not yet offset one against the other. Netting them (a credit applied as a payment on the new sale) is a later refinement and will need a change to `create_sale`.

### Immutability and retries

Refunds, their lines and their payments cannot be updated or deleted, by anyone (triggers, and the privilege is removed from the backend role). Every refund carries a reference chosen by the dialog; the same reference arriving again (a double click, a retry after a dropped connection) returns the **first** refund (HTTP 200, `replayed: true`) and pays out and restocks exactly once.

### Endpoints

`POST /v1/sales/:saleId/refunds` (`sales.refund`; 201, or 200 for a replay) and `GET /v1/refunds/:refundId` (`sales.view`). `GET /v1/sales/:id` now also returns the sale's refunds, each line's refunded quantity and how much card money can still go back; `GET /v1/sales` returns `refundedCents` for the "Refunded" / "Part refunded" badges.
