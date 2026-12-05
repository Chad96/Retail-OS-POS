# Registers and shifts (Phase 5a)

What exists after slice 5a: registers (tills), shifts with an opening float and a counted close, expected cash worked out by the database, and sales and refunds tied to the shift automatically. Cash in/out, manager approval of large differences, the shift history detail and the printed end-of-day report are slice 5b.

## The ideas

- A **register** is a named till (a cash drawer) at a branch, such as "Till 1". Owners and managers add, rename and switch off registers, and set how large a counting difference is allowed before a manager must review it (default R100).
- A **shift** is a period one person works a register. It opens with the cash counted into the drawer (the **float**) and closes with the cash counted out. Everything in between is recorded by the sales and refunds the person makes.
- One shift can be open per register and one per person at a time. Two people racing for the same register, or one person opening two, get one success and one clear refusal.

## The rule that matters most

**The database works out what should be in the drawer. The person only says what they counted.**

```
expected cash = opening float + cash taken for sales - cash paid back in refunds
```

- **Cash taken** is the cash *due* after rounding (what stays in the drawer), not the amount handed over, so change given back is already out of it. A R49.99 sale paid in cash is rounded to R50.00 and R50.00 goes in the drawer, however much was handed over.
- **Card payments and card refunds** never touch the drawer; they are shown for reference.
- Cash refunds come out of the drawer of **whoever paid them**, not the drawer of whoever made the original sale.

`public.shift_totals` is the single place this is calculated. The browser never sends a total, an expected amount, a shift or a person.

## Sales and refunds belong to a shift

A database **trigger** fills in `shift_id` on every sale and refund from the *person's own open shift at that branch*. Nothing in the request can name a shift (the API rejects any such field), so one person cannot put cash on another person's drawer. `create_sale` and `create_refund` did not need to change.

- Locking is arranged so a sale and the closing of its shift take turns: closing waits for any sale still in progress, so the totals at close include every sale that will ever belong to the shift; a sale that starts after the close finds no open shift.
- A sale refused for lack of an open register uses no invoice number and moves no stock (the whole transaction rolls back), so invoice numbers stay gap-free.

## When is a shift required?

**Per branch, and only where a branch has an active register.**

- A branch with **no** active register sells and refunds exactly as before. Nothing changes until a register is created, and the existing tills and tests are untouched.
- Once a branch has an active register, everyone selling or refunding there must have a shift open ("Open your register before selling"). The till offers to open one as it loads and again if someone tries to take a payment without one.
- Switching off the last active register at a branch makes selling there free again. A register cannot be switched off while it is open.

(An earlier plan said "per business"; per branch is narrower and safer, since a second branch with no register should not be blocked by the first one's.)

## Closing a shift

1. **Blind count.** The person counts the drawer first. While a shift is open, a cashier is not shown the expected amount, and the cash breakdown that would reveal it (cash sales, cash refunds) is hidden too. Owners and managers (`registers.manage`) see it at any time.
2. **Close.** The server compares the count with the expected cash and records the difference. After closing, everything about the shift is visible to the person who worked it.
3. **A difference needs a reason** ("Gave too much change"). The till asks for it only when the server says it is needed.
4. **A difference larger than the register's limit** marks the shift `review_required` for a manager (the review action itself arrives in 5b).
5. **A forgotten shift** can be closed by an owner or manager, who must say why in a note; it is recorded as a forced close. A cashier cannot close someone else's shift.

A closed shift never changes: counted, expected, difference, reason, who and when are fixed by a trigger (the only later change permitted is a manager recording a review, in 5b). Shifts are never deleted. Opening and closing are audited (`shift.opened`, `shift.closed`), as are register changes.

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `registers.view` (see registers, and your own shifts) | yes | yes | yes |
| `shifts.operate` (open and close your own shift) | yes | yes | yes |
| `registers.manage` (add and edit registers, see every shift and the expected cash, close any shift) | yes | yes | |

Shifts are read through Row Level Security: a cashier sees only their own; managers see every shift at the branches they can use. A branch the caller cannot use looks like one that does not exist.

## Endpoints

`GET /v1/registers?branchId=`, `POST /v1/registers`, `PATCH /v1/registers/:id`, `GET /v1/shifts/current?branchId=` (your open shift, and whether the branch requires one), `GET /v1/shifts?branchId=`, `GET /v1/shifts/:id`, `POST /v1/shifts` (open), `POST /v1/shifts/:id/close`.

## Not yet (5b and later)

- Cash in, cash out and payouts with approval, which change expected cash.
- Manager review of a flagged close; the printed end-of-day report (58 mm and 80 mm).
- **Offline selling (Phase 9)** will need a rule for which shift a queued sale belongs to when it syncs. The database assigns a shift when the sale is recorded, so a sale made offline would land on whatever shift is open at sync time; Phase 9 must decide this explicitly.
- Opening the physical drawer is hardware (Phase 10).
