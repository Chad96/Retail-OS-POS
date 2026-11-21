# Stock and inventory (Phase 3b)

What exists after slice 3b: stock levels per branch, an append-only movement history, adjustments with reasons, reversals, reorder levels (low-stock flags) and stock valuation. Transfers between branches, stocktakes, CSV import/export and product images are slice 3c. Selling (which removes stock) arrives in Phase 4; receiving purchases arrives in Phase 6.

## How it works

- Stock is **per branch and per variant**. Only products with "track stock" turned on and active variants appear.
- Every change is a **movement**: a permanent line in `stock_movements` with the change, the stock afterwards, a reason, an optional note, who did it, when, and the cost per unit at that moment. Movements cannot be edited or deleted: a database trigger refuses it, and the backend role has no update or delete privilege on the table.
- `stock_levels` holds the current number so screens are fast. It is changed only in the same transaction as the ledger line, and the level row is locked while that happens, so two people adjusting the same item at the same moment queue up instead of overwriting each other. The level always equals the sum of the item's movements.
- A mistake is fixed with a **reversal**: a new movement that undoes the old one. Each movement can be reversed once, and a reversal cannot itself be reversed (record a new movement instead). The original stays visible and is marked "Reversed".

## Reasons

| Reason | Moves stock | Rules |
| --- | --- | --- |
| Opening stock | up | Once per item and branch; later additions use Stock in |
| Stock in | up | Deliveries, found stock |
| Damaged, Expired, Lost, Returned to supplier | down | Must be a removal |
| Correction | either | A note saying why is required |
| Reversal | opposite of the original | Created only by reversing |

Later phases add their own reasons (sale, refund, transfer, purchase receipt) in their own migrations.

## Rules the database enforces

- **No negative stock by hand.** A removal larger than what is there is refused, naming the amount in stock. (Phase 4 will decide how a *sale* of uncounted stock behaves; the table deliberately has no "quantity >= 0" check so that decision stays open.)
- Quantities allow up to three decimals (kg, litres). The screens refuse ambiguous input such as `1,500` rather than guessing between one and a half and fifteen hundred.
- Products that do not track stock, inactive branches and items from another business are refused.
- A person can only work with branches they have been given access to. A branch they cannot use looks the same as one that does not exist.
- Every change writes an audit entry in the same transaction.

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `inventory.view` | yes | yes | yes |
| `inventory.adjust` | yes | yes | |

Cost and stock value are visible only with `products.view_costs` (owner and manager): the database returns them as null to anyone else.

## Valuation

Stock value is quantity x current cost price, summed for a branch, shown only to people who may see costs. Items with no cost recorded are left out and the label says so. Each movement also stores the unit cost at the time, so history keeps its value when a cost later changes; a full valuation report arrives with reports in Phase 8.

## Concurrency and offline

The locking above protects against two online users. Registers that are offline cannot guarantee globally accurate stock; the policy for that (detect, never silently overwrite server stock) belongs to Phase 9 and is described in the master prompt.
