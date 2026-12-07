# Offline selling (Phase 9)

Phase 9 is split into slices, and all three are built. **9a** is the foundation: the owner's switch, the downloaded catalogue and where it is kept. **9b** is selling for cash while disconnected: the durable queue, sync, provisional receipts and the server side that records those sales. **9c** is a manager's review of the offline sales the server flagged.

## Decisions (approved)

1. **Cash only, off by default.** An owner switches offline selling on for the business. Card payments are never accepted offline. Refunds, discounts, loyalty rewards and parked sales stay online-only for now.
2. **Offline sales are priced from a catalogue snapshot** the device downloaded. When a sale syncs (9b) the server accepts the snapshot's prices only if that snapshot was downloaded for this business and is recent enough, still computes every total itself, and flags any difference from today's price for review instead of silently changing what the customer paid.
3. **Invoice numbers are assigned on sync.** An offline receipt will say "Provisional receipt, not a tax invoice" with a local reference; the gap-free `INV-` number is given by the server when the sale arrives.
4. **Stock never blocks an offline sale.** Disconnected tills cannot see each other, so stock may go negative and is flagged for recount. The product says plainly that disconnected tills cannot guarantee accurate stock.
5. **Nothing is silently dropped.** Queue states: `LOCAL_PENDING`, `SYNCING`, `SYNCED`, `SYNC_FAILED`, `REQUIRES_REVIEW`; foreground sync with backoff; recovery after a refresh or restart (9b).
6. **Local data is tightly scoped:** per business, user and device; nothing sensitive (no cost prices, card data, keys); removed on sign-out; sign-out with unsynced sales will be blocked (9b).

## What 9a builds

### The setting
`business_settings` (one row per business, created when first changed): `offline_sales_enabled` (default **false**) and `offline_snapshot_max_age_days` (1 to 30, default 7). Read by anyone who may sell or manage the business; changed only through `public.set_offline_settings`, which requires `business.manage` (the owner), writes an audit entry, and is reached through `GET`/`PUT /v1/offline/settings`.

### The snapshot
`GET /v1/offline/snapshot` (needs `sales.create`; refused with 409 while offline selling is off; rate limited) returns the sellable catalogue: active products and variants with a VAT rate in force, with name, SKU, barcodes, unit, whether stock is tracked, **selling price**, tax category, treatment and **the VAT rate in force today** in the business time zone. It never contains cost prices, stock quantities or anything about customers. The database builds it (`public.take_catalogue_snapshot`), up to 20 000 items.

Every download is recorded in `catalogue_snapshots` (who, when) so that, in 9b, the server can check that the prices a till used came from a real snapshot of this business that was recent enough. The content is stored once per distinct catalogue in `catalogue_snapshot_data`, keyed by hash, so repeated downloads of an unchanged catalogue add one small row each. Both tables are immutable and unreadable by browsers (RLS on, no policies, no grants); only the backend reads them.

### On the device
`frontend/src/core/offline/`:

- `offline-db.js`: the only file that touches IndexedDB (Dexie). One database per business **and** user (`retailos-offline-<business>-<user>`), holding the catalogue (indexed by variant, SKU and every barcode, so a scan is one lookup) and metadata. A snapshot replaces the old one in a single transaction, so a failure part-way leaves the previous one intact.
- `catalogue-cache.js`: the rules, free of IndexedDB. A snapshot is **fresh** for 12 hours, **stale** (refresh due) until the owner's limit, then **expired**: too old to sell from. A downloaded snapshot is validated and refused if it belongs to another business or is malformed.
- `offline-service.js`: follows the signed-in person and business. It downloads quietly when due (on start, and when the connection returns, at most once a minute) for people who may sell; keeps what it has when a download fails; **keeps nothing, not even an empty database, while offline selling is off**; and **deletes the person's data on sign-out or when a different person signs in**.
- Settings has an **Offline** tab: the owner's switch and keep-for period, and for everyone who sells, the state of this device (downloaded when, item count, whether the browser promises to keep the data, space used), "Download again", "Ask the browser to keep this data" (`navigator.storage.persist()`), "Remove from this device", and a plain warning that data not yet sent to the server is lost with the device.

## What 9b builds

### The server records an offline sale
`POST /v1/offline/sales` (needs `sales.create`) carries only what was sold (`variantId` and `quantity`), the cash handed over, and where the prices came from (`snapshotId`, `deviceId`, `localRef`, `soldAt`) plus a durable `idempotencyKey`. It is refused with 400 if it carries anything else: no price, VAT rate, total, discount, customer, cashier, business or payment method is ever taken from the till. `public.create_offline_sale` then:

- checks the snapshot is a **real recorded download, from this business and this person**, taken before the sale (allowing 10 minutes of clock difference) and **no older than the owner's limit when the sale was made**; a sale time in the future (beyond 10 minutes) is refused;
- prices the sale with **the same function as any sale** (`create_sale`), using the price and VAT rate from the snapshot instead of today's. So rounding, cash rounding to 5c, VAT, stock, gap-free invoice numbers, the register shift and the audit trail are the same code, not a copy. An item that has since stopped being sold is still recorded (the customer has it);
- dates the sale **when it was made** (the till's clock, bounded as above), so reports put it on the right day; the **invoice number is given on arrival**;
- records what differs from today in `offline_sales.conflicts` and sets `status` to `needs_review`: `price_changed` (sold at the snapshot price, today's is different), `rate_changed`, `no_longer_for_sale`, and `stock_recount` (sold beyond counted stock). Nothing silently changes what the customer paid;
- is **idempotent**: the same key returns the original sale (200, `replayed`), even after the snapshot has aged, and a key reused by someone else is refused. `offline_sales` can never be deleted and only its review columns can change (used by 9c).

A register is still needed where the branch has one: the sale is attached to the person's open shift **when it arrives**, and is refused (kept on the device, with the reason) if none is open.

### The queue on the device
`offline-queue.js` is a durable queue in IndexedDB. A sale is stored **before** the cashier is told it is done, so it survives a refresh or a crash. States: `LOCAL_PENDING`, `SYNCING`, `SYNCED`, `SYNC_FAILED`, `REQUIRES_REVIEW`.

- **Retry with backoff**: 5s, 15s, 1m, 5m, then every 15 minutes, for a temporary failure (no connection, 5xx, 429, 408). It also retries when the connection returns, every 30 seconds while anything waits, and when "Send now" is pressed (which skips the wait). Sending is foreground only: **Background Sync is not relied on**.
- **A refusal is kept, not retried in a loop**: a 4xx other than 401 puts the sale in `REQUIRES_REVIEW` with the server's reason, and a person can press "Try again" after fixing it (for example opening the register). **401** (sign-in lapsed) stops quietly and leaves every sale waiting.
- **Recovery**: a sale caught mid-send by a refresh goes back to waiting and is sent again; the idempotency key means it is recorded once.
- **Nothing is deleted before the server confirms it**; confirmed sales stay listed for 7 days, then are tidied away. Sales are sent oldest first, one at a time.

### The offline till
When the browser has no connection (or the API is down) **and** offline selling is on **and** the catalogue on the device is not older than the owner's limit, the till switches to offline mode with a standing banner: products and barcodes come from the device's catalogue, **discounts, customers, loyalty and parked sales are hidden**, and payment is **cash only** (a card machine cannot confirm a payment offline). The sale is stored, and the cashier gets a **provisional receipt** (printable): "Not a tax invoice", a local reference like `OFF-AB12-0001`, and no invoice number. If there is no connection and the device cannot sell offline, the till says so plainly.

The figures on the provisional receipt are a preview from the same rules as the till's normal preview; the server's numbers are the real ones.

### Seeing and protecting unsent sales
- A pill in the top bar shows "N offline sales waiting to send" / "need attention", and links to **Offline sales**, which lists every sale on the device with its state, reason, invoice number once given, any flagged differences, and a provisional or real receipt.
- **Signing out warns first** and offers "Send sales now". The person may still sign out, but their sales are **kept on the device** (the database is not deleted while unsent sales are in it) and sent the next time they sign in there. Switching offline selling off removes the catalogue but keeps unsent sales and still sends them.
- **A register cannot be closed from a device that still holds unsent offline sales**, because they are not in the drawer total yet and the count would show a false difference. (Sales from other devices cannot be known here.)

### Known limits (by design, documented)
- Stock movements for an offline sale carry the time they were synced, not the time of sale.
- The sale is attached to the shift open when it **arrives**, which is normally the same one. Close the register after syncing.
- A till whose clock is wrong by more than a few minutes has its sales refused rather than mis-dated.
- Disconnected tills cannot see each other: two tills can sell the same last item, and stock goes negative and is flagged for recount.

## What 9c builds

A manager's side of the flags that 9b records.

- **Offline sale review** (`/offline-review`, owners and managers: the new permission `offline.review`): lists offline sales that were flagged, by default the ones **waiting for review**, with the sale, branch, cashier, device reference, total, **what differed in words and amounts** ("Sold at R50,00; the price now is R60,00. The customer paid R50,00."), and filters for waiting / reviewed / all and for branch. It shows how many are waiting.
- **Marking a sale reviewed** records who looked, when, and an optional note (up to 500 characters). **It never changes the sale, its price, its stock or its invoice.** The customer paid what they were shown; review is the record that a person looked. A wrong price, VAT rate or stock count is put right with the normal tools (a price edit, a refund, a stock adjustment or a stocktake), and the conflicts that were found stay on record.
- A sale is reviewed **once**; a sale with nothing to review, or that does not exist, is refused. A manager may review a sale they made themselves (a sole owner has no one else), as with a register review, but the audit entry records it (`own_sale`). Every review is audited (`offline_sale.reviewed`).
- **Branch access** is enforced in the database: a reviewer only sees and reviews sales at branches they may use; another business sees nothing.
- `GET /v1/offline/review?status&branchId&page&pageSize` and `POST /v1/offline/sales/:saleId/review`; the database functions are `list_offline_sales` and `review_offline_sale`.

### Failure scenarios that are tested end to end
- **Two disconnected tills sell the same stock:** both sales are recorded; the one that takes stock below zero is flagged `stock_recount` and waits for review, the other is clean.
- **A price changes during an outage:** the sale stands at the price the customer saw and is flagged `price_changed` with both amounts.
- **The browser is killed mid-send:** the sale is on the device as "sending"; if the server already had it, the retry returns the same sale and stock moves once; if it had not, it is simply sent.
- **No connection and no right to sell offline:** the till says so plainly.

## Deliberately not here yet

- Offline refunds, discounts, loyalty rewards, customers and parked sales.
- Automatic correction of a flagged sale (a manager makes any correction with the normal tools).
- Notifying a manager that something is waiting (they see the count on the review screen).
- Caching API responses in the service worker: the app shell is cached (see [pwa-foundation.md](pwa-foundation.md)); business data is only kept through the snapshot above.
