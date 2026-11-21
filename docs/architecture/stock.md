# Stock and inventory (Phase 3b)

What exists after slice 3b: stock levels per branch, an append-only movement history, adjustments with reasons, reversals, reorder levels (low-stock flags) and stock valuation. Transfers between branches and stocktakes are described below (slice 3c, first PR). CSV import/export and product images are the second PR of 3c. Selling (which removes stock) arrives in Phase 4; receiving purchases arrives in Phase 6.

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

## Transfers between branches

A transfer is two steps, so stock on its way is never invisible or double counted:

1. **Send.** Choosing items and quantities removes them from the source branch straight away (a `transfer_out` movement per item) and the transfer is *in transit*. It is all or nothing: if any item is short, nothing is sent and the message says how much is in stock. The sender needs access to the source branch, not the destination.
2. **Receive.** Someone with access to the destination branch confirms what arrived (a `transfer_in` movement). Quantities start at what was sent; anything that came up short is entered and recorded on the transfer. The missing stock is **not** added anywhere: it shows as a shortfall for the owner to follow up. A transfer can be received only once, even if two people press the button at the same moment.
3. **Cancel.** While in transit, either branch can cancel (the receiving side can refuse a delivery). The stock returns to the source (`transfer_cancelled`). A received or cancelled transfer is final.

Movements that belong to a transfer cannot be reversed one by one; use the transfer's own actions.

## Stocktakes

A stocktake checks real counts against the system and fixes the differences:

- **Start** for one branch, either every tracked item or one category. Only one stocktake can be counting per branch at a time.
- **Count** each item. When a count is entered, the system remembers what it *expected* at that moment. Counts can be changed or cleared until the stocktake is finished. Items left empty are not touched.
- **Finish.** For each counted item the stock is adjusted by *counted minus expected-at-that-moment*, not by overwriting the level, so sales or deliveries that happened after the item was counted are kept. Each adjustment is a `stocktake` movement in the item's history. Finishing is all or nothing: if a count cannot be applied (for example stock fell since), nothing changes and the stocktake stays open so the count can be corrected. A stocktake can be finished only once.
- **Cancel** discards the counts without changing any stock.

## Rules the database enforces

- **No negative stock by hand.** A removal larger than what is there is refused, naming the amount in stock. (Phase 4 will decide how a *sale* of uncounted stock behaves; the table deliberately has no "quantity >= 0" check so that decision stays open.)
- Quantities allow up to three decimals (kg, litres). The screens refuse ambiguous input such as `1,500` rather than guessing between one and a half and fifteen hundred.
- Products that do not track stock, inactive branches and items from another business are refused.
- A person can only work with branches they have been given access to. A branch they cannot use looks the same as one that does not exist.
- Every change writes an audit entry in the same transaction.

Transfers and stocktakes use the same two permissions (`inventory.view` to look, `inventory.adjust` to send, receive, cancel, count and finish); a person only ever sees transfers touching, and stocktakes of, branches they can use.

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
