# Purchasing (Phase 6)

What exists after slice 6b: suppliers, purchase orders (draft, submit, optional approval, decline, cancel, close short), the approval limit, receiving goods against an order (goods-received notes), cost-price updates from deliveries, and per-product cost and purchase history. Orders themselves never touch stock; only a confirmed delivery does.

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
- **Cancelling** a draft needs no reason; cancelling anything that was sent does. A cancelled order cannot be reopened. An order with goods already received cannot be cancelled: close it short instead.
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

## Receiving goods (6b)

- **Two steps.** A delivery is first *counted*: a draft note records how many of each line arrived, the unit cost on the delivery (excluding VAT), an optional supplier invoice number and total (including VAT, for reference) and the date. A draft changes nothing in stock and can be edited (guarded by a version) or discarded. *Confirming* it is the only moment stock moves.
- **Confirming**, in one transaction: locks the order, then the note; re-checks every line against what is still outstanding (so two people confirming at once cannot over-receive); takes a gap-free number (`GRN-000001`...); adds each line to branch stock as a `purchase_receipt` movement tied to the note; optionally sets each product's cost price; and moves the order to *Part received* or *Received*.
- **Over-delivery is refused**, with how much can still come. Partial deliveries are normal: an order can have many notes.
- **Cost price follows the delivery ("last cost")**, per line (the "Update cost price" switch, on by default). Every change to a cost price, from a delivery or by hand, is written to `variant_cost_history` by a trigger, with who changed it and, for deliveries, which note. History is append-only.
- **The same supplier invoice cannot be received twice** from one supplier (a confirmed note per supplier and invoice number).
- **Closing short.** For a part-received order whose rest will not arrive, a manager closes it with a reason. What was received stays; nothing more can be received. An order with no goods received is cancelled instead.
- Confirmed notes are immutable; mistakes are corrected with a stock adjustment, never by editing a note.

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `purchases.receive` (count, confirm and discard deliveries) | yes | yes | |
| `products.view_costs` (a product's cost history) | yes | yes | |

Audited as `goods_receipt.saved`, `.confirmed`, `.discarded` and `purchase_order.closed`.

Endpoints: `GET /v1/receipts`, `GET/POST /v1/purchase-orders/:id/receipts`, `GET/PUT /v1/receipts/:id`, `POST /v1/receipts/:id/confirm|discard`, `POST /v1/purchase-orders/:id/close`, `GET /v1/variants/:id/cost-history` and `GET /v1/variants/:id/purchases`. Screens: the order page (Receive goods, Close order short, a Goods received list), the receive page, and a cost-history dialog on each variant of a product.

## Not yet

- Returning goods to a supplier (supplier credit notes).
- Per-line input VAT (Phase 8), and amending an approved order.
