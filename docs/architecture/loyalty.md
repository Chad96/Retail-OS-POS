# Loyalty (Phase 7b)

Points and rewards for customers who choose to join. Customers themselves are in [customers.md](customers.md). Loyalty is **off until a business switches it on**, and a sale never needs a customer.

## Earning

- A customer earns only after **joining**, which records that they agreed (when, and by whom). Marketing consent is a separate choice.
- Points are earned on what the customer actually paid: the sale total **after discounts, excluding VAT**, times the business's **points per R1**, **rounded down**. Example: a R100.00 sale (R86.96 excluding VAT) at 1 point per R1 earns 86.
- Points are posted in the same transaction as the sale (`create_sale_for_customer`), so a sale and its points cannot disagree. A replayed request (same idempotency key) never earns twice.

## Rewards

- A reward is configured by an owner or manager: a name, a number of **points**, and a **fixed amount off the whole sale** (VAT-inclusive, like any sale discount).
- Redeeming is a sale-time choice. The browser sends only the reward's id; the database checks the programme is on, the customer has joined, the reward is available and the points are enough, then works out the discount itself. Two tills cannot spend the same points (the customer row is locked for the sale).
- A reward **cannot be combined** with another discount (line or whole-sale), and the API rejects the attempt.
- **Cashiers can redeem rewards** even though they cannot discount by hand: the programme grants the discount. This is the only exception, and it exists only inside `create_sale_for_customer`: it marks its own transaction before calling `create_sale`, which then skips the manual-discount permission check for that sale.
- A reward worth more than the sale is refused and nothing is spent.

## Refunds

A refund takes back a **proportional share of the points the sale earned**, summed across refunds so the parts add up exactly (refunding both halves of a sale takes back all its points). A trigger on `refunds` does this inside the refund's own transaction. The balance **may go negative** rather than blocking a refund. Points **spent on a reward are not given back**: the discount is already reflected in what was paid. A customer who has since left the programme, or been anonymised, has no points to take back and the refund goes through.

## The ledger

Every change to a balance is a row in `loyalty_ledger` (earn, redeem, refund, adjustment), written with the running total `customers.loyalty_points` by one function (`private.post_loyalty`), so the two cannot drift. The ledger is append-only: triggers refuse update and delete and the service role has no such privileges. It is visible to owners and managers only (Row Level Security).

- **Adjustments** (owners and managers) need a reason and cannot take a balance below zero.
- **Leaving** the programme forfeits the points, with a ledger entry saying so. **Anonymising** a customer leaves the programme first.
- Audit entries record counts and settings, never personal data or free-text reasons.

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `loyalty.view` (is it on, the rewards, a customer's balance; redeem at the till) | yes | yes | yes |
| `loyalty.manage` (switch on/off, earning rate, rewards, adjust points, see the ledger) | yes | yes | |
| join a customer (`customers.create`) | yes | yes | yes |
| remove a customer from loyalty (`customers.manage`) | yes | yes | |

## Endpoints

`GET /v1/loyalty`, `PUT /v1/loyalty/settings`, `POST /v1/loyalty/rewards`, `PATCH /v1/loyalty/rewards/:id`, `POST /v1/customers/:id/loyalty/enrol|leave|adjust`, `GET /v1/customers/:id/loyalty` (the ledger). `POST /v1/sales` accepts an optional `rewardId` (with a `customerId`); its result and `GET /v1/sales/:id` carry `loyalty` (earned, redeemed, balance).

## Screens

A **Loyalty programme** page (switch on, points per R1, rewards), a loyalty section on each customer's page (balance, join, adjust, history, remove), loyalty controls in the till's sale panel (points balance, Join loyalty, Redeem reward), the points on the "Sale complete" dialog and on the receipt.

## Not yet

- Tiers, expiry of points, birthday or double-points promotions, and reward vouchers that are not tied to a sale.
- Returning spent points when a rewarded sale is refunded (a deliberate rule, above).
- Parked sales do not remember a customer or a reward.
