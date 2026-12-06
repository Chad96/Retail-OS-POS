# Purchasing (Phase 6)

What exists after slice 6a: suppliers, purchase orders (draft, submit, optional approval, decline, cancel) and the approval limit. Nothing here touches stock. Receiving goods, goods-received notes, cost-price updates and per-product cost history are slice 6b.

## The ideas

- A **supplier** is a business you buy from: name, contact person, phone, email, VAT number, payment terms and notes. Suppliers are archived, never deleted, so history keeps its meaning. An archived supplier cannot be ordered from; restoring it undoes that.
- A **purchase order (PO)** is what you mean to buy: which products, how many, and the agreed unit cost. It is addressed to a branch (where the goods are to be delivered). It is a **draft** until submitted.
- Only products whose stock is **counted** can be ordered (it makes no sense to buy for stock that is not tracked), and only active ones.

## Costs exclude VAT

Every cost on a purchase order is in cents and **excludes VAT**. A retailer reclaims input VAT, so profit is measured ex-VAT (Phase 8's gross-profit report subtracts ex-VAT cost from ex-VAT sales). The catalogue's cost-price fields are labelled "Cost price (excl. VAT)" so nobody has to wonder; existing values were plain numbers and are unchanged.

A line's total is `round_half_up(unit cost x quantity)`, worked out **by the database** (quantities have up to 3 decimals, so weighed goods work). The browser sends only which item, how many and the unit cost: the API rejects any line total, order total, PO number, status or user id. The editor shows a live total as a preview ([purchase.js](../../frontend/src/core/pricing/purchase.js), tested against the database's figures), and the saved order always shows the server's numbers.

VAT is **not** tracked per line in this phase. Per-line input VAT arrives with VAT reporting (Phase 8) and, where needed, with the supplier-invoice details in 6b.

## The life of an order

```
draft --submit--> approved                 (total at or below the approval limit)
draft --submit--> submitted --approve--> approved
                      \--decline--> draft  (with a reason; the number is kept)
draft | submitted | approved --cancel--> cancelled
```

- A **draft** is edited freely. Saving a draft is guarded by a **version**: two people editing the same draft cannot silently overwrite each other (the second gets "Someone else changed this purchase order. Reload it and try again.").
- **Submitting** takes the order's number. Numbers are `PO-000001`, `PO-000002`, ... **sequential and gap-free per business**, taken inside the submitting transaction, so drafts and abandoned drafts use none. A declined order that comes back keeps the number it already has.
- **Approval is optional.** An order whose total (excl. VAT) is **above** the business's approval limit waits for a manager; at or below it, submitting approves it on the spot ("within the approval limit"). The limit defaults to **R5 000** and a manager can change it from the Purchase orders page; **0 makes every order wait**. The limit in force when an order is submitted decides, and whether approval was needed is recorded on the order.
- **Approving your own order is allowed** (a sole owner has no one else) but recorded: the order shows "their own order" and the audit entry carries `own_order: true`.
- **Declining** needs a reason and sends the order back to a draft so whoever raised it can change it and send it again. The reason stays visible on the draft.
- **Cancelling** a draft needs no reason; cancelling anything that was sent does. A cancelled order cannot be reopened. (In 6b, an order with goods already received cannot be cancelled.)
- **Orders are never deleted.** A mistake is cancelled with a reason.

## Once sent, an order is fixed

Triggers enforce what the screens imply, even against the backend's own role:

- Lines can only change while the order is a **draft**.
- Past draft, the supplier, branch, expected date, supplier reference, note and total cannot change; the number never changes once taken.
- Status moves only along the paths above: an approved order cannot slip back to a draft, and a cancelled one cannot reopen.
- No update path deletes a purchase order.

Amending an approved order is not supported: cancel it and raise a new one. (Amendments can come later.)

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `purchases.view` (suppliers and orders, including **costs**) | yes | yes | |
| `purchases.manage` (add suppliers; raise, submit and cancel orders; set the approval limit) | yes | yes | |
| `purchases.approve` (approve or decline orders waiting for approval) | yes | yes | |

Costs are sensitive, so `purchases.view` implies seeing them and a cashier has none of these: they do not see the Suppliers or Purchase orders screens, and the API refuses them. A custom role given `purchases.view` therefore sees costs. A branch the caller cannot use looks like one that does not exist, and another business's suppliers and orders are never visible.

All reads go through Row Level Security (a browser can read, never write); every change goes through the backend or a database function that re-checks the caller's authority. Changes are audited: `supplier.created`, `supplier.updated`, `supplier.archived`, `purchase_order.saved`, `.submitted`, `.approved`, `.declined`, `.cancelled` and `purchasing.threshold_changed`.

## Endpoints

`GET/POST /v1/suppliers`, `GET/PATCH /v1/suppliers/:id`; `GET/POST /v1/purchase-orders`, `GET/PUT /v1/purchase-orders/:id`, `POST /v1/purchase-orders/:id/submit|approve|decline|cancel`; `GET/PUT /v1/purchasing/settings` (the approval limit).

## Not yet (6b and later)

- Receiving goods against an order, partial deliveries and goods-received notes; stock moves only when a delivery is confirmed.
- Updating a product's cost price from a delivery, and the per-product cost-price history.
- Supplier invoice references (and blocking the same invoice twice for one supplier).
- Per-line input VAT (Phase 8), and amending an approved order.
