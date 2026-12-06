# Customers (Phase 7)

What exists after slice 7a: optional customer profiles, a customer on a sale, a customer's purchase history and spend, archiving and POPIA anonymisation. Loyalty points and rewards are slice 7b.

## The ideas

- **A customer is always optional.** A walk-in sale has none. Nothing at the till requires one.
- **Collect little.** Only a name is required. Phone, email, VAT number, address and notes are optional, and the screens say to leave out what is not needed.
- **Server-authoritative.** The browser sends a customer id; the server checks it belongs to the business and is usable. The API rejects ids, totals and unknown fields.
- **Never deleted.** Customers are archived (cannot be put on a new sale; history kept) or anonymised. A trigger refuses deletes.

## Privacy by design (POPIA)

| Data | Where | Who can read it |
| --- | --- | --- |
| Name, phone, active flag, marketing consent | `customers` | `customers.view` (owner, manager, cashier) |
| Email, VAT number, address, notes | `customer_details` | `customers.manage` (owner, manager) only |
| Which sale was for whom, spend, history | `sale_customers` and `customer_summary()` | `customers.manage` only |

Private details sit in a **separate table with its own Row Level Security policy**, so a cashier cannot read them through the API or by querying the database directly. A cashier can search, add a customer (name, phone, marketing consent) and pick one at the till, and sees the customer's name on that sale's receipt.

- **Marketing consent** is a recorded choice (when and by whom), off by default, and can be withdrawn.
- **Phone numbers** are normalised (`082 555 0142` and `0825550142` match) and unique per business while the customer exists.
- **Anonymise** (`POST /v1/customers/:id/anonymise`, owners and managers): name becomes "Anonymised customer", phone, email, VAT number, address and notes are erased, consent is cleared, the customer is archived and then frozen by a trigger (not even the backend's own role can change it again). Sales, totals and history are untouched and simply carry no name. The phone number becomes available again.
- **Audit entries** (`customer.created`, `.updated`, `.archived`, `.anonymised`) record field names only, never the personal data.

## The customer on a sale

`create_sale_for_customer` wraps `create_sale` in one transaction: it checks the customer, creates the sale, then writes a row to `sale_customers`. That table is insert-only (triggers refuse update and delete, and the service role has no update or delete). A replayed request (same idempotency key) never rewrites the link. An archived, anonymised, unknown or other-business customer is refused before anything is sold.

`customer_summary` returns visits, spend and refunded amounts straight from `sales` and `refunds`, so refunds reduce a customer's spend automatically.

Parked sales do not remember a customer: pick one again when the sale is resumed. Loyalty (points, rewards and joining) is in [loyalty.md](loyalty.md).

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `customers.view` (search; name and phone) | yes | yes | yes |
| `customers.create` (add a customer, e.g. at the till) | yes | yes | yes |
| `customers.manage` (all details, notes, history; edit, archive, anonymise) | yes | yes | |

## Endpoints

`GET/POST /v1/customers`, `GET/PUT /v1/customers/:id` (PUT is guarded by a `version`, so two people cannot overwrite each other), `POST /v1/customers/:id/anonymise`, `GET /v1/customers/:id/purchases`. `POST /v1/sales` accepts an optional `customerId`; `GET /v1/sales/:id` returns `customer`.

## Screens

Customers (search by name or phone, filter active/archived), a customer page (details, spend, purchases, edit, archive, anonymise), an "Add customer" control in the till's sale panel with a search-and-add dialog, and the customer's name on the receipt.

## Not yet

- Customer VAT details on a full tax invoice above the abridged limit (the fields exist; the receipt wording still says it is not a full tax invoice, pending tax review).
- A data export for a subject-access request.
