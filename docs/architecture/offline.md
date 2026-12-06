# Offline selling (Phase 9)

Phase 9 is split into slices. **9a (this document, so far)** is the foundation: the owner's switch, the downloaded catalogue and where it is kept. **9b** (cash sales while disconnected, the durable queue and sync) and **9c** (conflicts and the review workflow) are not built yet, so **a till cannot sell offline today**.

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

## Deliberately not here yet

- The offline till, the sale queue, sync, provisional receipts (9b).
- Conflicts (price differences, stock to recount) and the manager review workflow (9c).
- Caching API responses in the service worker: the app shell is cached (see [pwa-foundation.md](pwa-foundation.md)); business data is only kept through the snapshot above.
