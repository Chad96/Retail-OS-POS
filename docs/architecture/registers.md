# Registers and shifts (Phase 5)

What exists after slice 5a: registers (tills), shifts with an opening float and a counted close, expected cash worked out by the database, and sales and refunds tied to the shift automatically. Slice 5b adds cash in and out, payouts with a limit, manager review of a flagged close, and the printed end-of-day report.

## The ideas

- A **register** is a named till (a cash drawer) at a branch, such as "Till 1". Owners and managers add, rename and switch off registers, and set how large a counting difference is allowed before a manager must review it (default R100).
- A **shift** is a period one person works a register. It opens with the cash counted into the drawer (the **float**) and closes with the cash counted out. Everything in between is recorded by the sales and refunds the person makes.
- One shift can be open per register and one per person at a time. Two people racing for the same register, or one person opening two, get one success and one clear refusal.

## The rule that matters most

**The database works out what should be in the drawer. The person only says what they counted.**

```
expected cash = opening float + cash taken for sales - cash paid back in refunds
                + cash in - cash out and payouts
```

- **Cash taken** is the cash *due* after rounding (what stays in the drawer), not the amount handed over, so change given back is already out of it. A R49.99 sale paid in cash is rounded to R50.00 and R50.00 goes in the drawer, however much was handed over.
- **Card payments and card refunds** never touch the drawer; they are shown for reference.
- Cash refunds come out of the drawer of **whoever paid them**, not the drawer of whoever made the original sale.
- **Cash in and out** (5b) are recorded movements, below.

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
4. **A difference larger than the register's limit** marks the shift `review_required` for a manager to review (below).
5. **A forgotten shift** can be closed by an owner or manager, who must say why in a note; it is recorded as a forced close. A cashier cannot close someone else's shift.

A closed shift never changes: counted, expected, difference, reason, who and when are fixed by a trigger (the only later change permitted is a manager recording a review, once). Shifts are never deleted. Opening and closing are audited (`shift.opened`, `shift.closed`), as are register changes.

## Cash in, cash out and payouts (5b)

Cash can enter or leave a drawer without a sale or a refund: a float topped up, a bag taken to the safe, a delivery driver paid. Each is recorded against the **open** shift, **always with a reason**, and changes what the drawer should hold.

| Kind | Meaning | Effect on expected cash |
| --- | --- | --- |
| `cash_in` | Money added to the drawer | adds |
| `cash_out` | Money taken out (a safe drop) | subtracts |
| `payout` | Money paid out of the drawer for an expense | subtracts |

- **Payout limit.** Each register has a payout limit (default R200). A **cashier** may take money out (cash out or payout) up to the limit, on their **own** open register. Above it, only an owner or manager can record it, and the movement then shows **who approved it**. Putting money *in* is not limited. Managers set the limit when adding or editing a register.
- **A manager** may record a movement on any open register at a branch they can use; they are the approver.
- **Append-only.** A movement is never edited or deleted (triggers, and the privilege is removed from the backend role). A mistake is put right with an opposite movement and a reason.
- **Closing and recording take turns** (row locks), so a movement is either counted in the close or refused because the shift is closed; it is never lost.
- **Blind close still holds.** A cashier sees the movements they recorded and the cash in/out totals, but not the expected amount until they close.
- Audited as `cash.recorded` (kind, amount, reason, and the approver).

## Reviewing a flagged close (5b)

When a shift closes with a difference beyond the register's limit it is `review_required`. A manager (`registers.manage`) can **review it once**, with an optional note: who reviewed, when, and what they found are stored and never change. The Registers page can filter to shifts still waiting for review, and the history shows "Needs review" / "Reviewed".

A manager may review a shift they worked themselves (a sole owner has no one else), but it is **recorded as their own shift** in the audit entry (`shift.reviewed`, `own_shift: true`) rather than forbidden. A review is refused for a shift that is open, was not flagged, or was already reviewed.

## The end-of-day report (5b)

From a shift's detail, **Print report** prints a slip on the same 58 mm / 80 mm paper path as receipts (browser print dialog; direct ESC/POS printing is the hardware phase). It reads as a sum down to what should be in the drawer, then what was counted and the difference, with the reason, each cash in/out movement (who recorded it and who approved it), the review status, and card money shown only for reference ("not in the drawer"). Times are in the business's time zone. It is available once a shift is closed, or earlier to someone who may see the cash figures (managers); a cashier cannot print a report that would reveal the expected amount while the shift is open.

## Permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `registers.view` (see registers, and your own shifts) | yes | yes | yes |
| `shifts.operate` (open and close your own shift) | yes | yes | yes |
| `registers.manage` (add and edit registers, see every shift and the expected cash, close any shift) | yes | yes | |

Shifts are read through Row Level Security: a cashier sees only their own; managers see every shift at the branches they can use. A branch the caller cannot use looks like one that does not exist.

## Endpoints

`GET /v1/registers?branchId=`, `POST /v1/registers`, `PATCH /v1/registers/:id`, `GET /v1/shifts/current?branchId=` (your open shift, and whether the branch requires one), `GET /v1/shifts?branchId=` (`&needsReview=true` for managers), `GET /v1/shifts/:id` (with movements and the report header), `POST /v1/shifts` (open), `POST /v1/shifts/:id/close`, `POST /v1/shifts/:id/movements` (`shifts.operate`), `POST /v1/shifts/:id/review` (`registers.manage`).

## Not yet

- **Offline selling (Phase 9)** will need a rule for which shift a queued sale belongs to when it syncs. The database assigns a shift when the sale is recorded, so a sale made offline would land on whatever shift is open at sync time; Phase 9 must decide this explicitly.
- Opening the physical drawer, and direct printing, are hardware (Phase 10).
- **Counting by denomination** (notes and coins) is not recorded; only the counted total is.
- A **cashier's payout above the limit** cannot be requested for later approval: a manager records it directly. A pending-request workflow would need a notion of waiting approvals.
- Reports across shifts and days (cash over and short by register or cashier) belong to Phase 8.
