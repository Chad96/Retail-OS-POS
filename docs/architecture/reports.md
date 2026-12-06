# Reports (Phase 8)

What exists after slice 8b: sales reports (sales, refunds, VAT, cost, gross profit, breakdowns), stock valuation, a VAT report, register reconciliation, CSV export of each, printing or saving any report as a PDF, and real figures on the dashboard's "Today" panel.

## The ideas

- **The database works the figures out.** `public.sales_report(...)` reads the immutable sale, refund and cost rows and returns the whole report. The backend only reshapes it (and exports it); the browser only shows it. No total is ever calculated in the browser.
- **One source for every breakdown.** A report is built from one set of lines, one per sold or refunded item (refunds negative), so the totals, the series, the categories, the employees and the branches always add up to the same net.

## Definitions

- **Days** are calendar days in the **business's own time zone**.
- **Net sales** = sales minus refunds. A refund counts on the day it was **made**, not the day of the original sale. A refund also counts against the person and the branch that processed it.
- **VAT** = VAT on sales less VAT on refunds. **Net sales excl. VAT** = net sales - VAT.
- **COGS** uses the **cost recorded on each sale line at the time of sale** (excluding VAT), so profit does not move when a cost price changes later. A refunded line that went back into stock reverses its cost; refunded **damaged goods keep the cost as a loss**.
- **Gross profit** = net sales excl. VAT - COGS; **margin** = profit / net sales excl. VAT. A sale line with no recorded cost counts as costing nothing, so the report **warns** how many lines that is (profit is overstated until those products get cost prices).
- **Cash rounding** (to 5c) is its own line and never mixed into sales or VAT. **Discounts given** is shown separately.
- **Payment methods**: money received by method, less refunds paid back by method.
- **Categories** use each product's category now (a product moved to another category later reports under the new one). **Best sellers** are the top 20 by units; **slowest movers** are the bottom 20 of the active catalogue, including items that did not sell at all.
- **Limits**: a report covers at most 366 days, branch and category lists are bounded, and lists of products are capped at 20 each.

## Who sees what

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `reports.view` (sales, refunds, VAT, payment methods, breakdowns) | yes | yes | |
| `reports.view_costs` (cost of goods, profit, margin) | yes | yes | |

Cost and profit are **null for anyone without `reports.view_costs`** (the API omits the values, the screens hide the columns, and the CSV drops them). Branch access is enforced in the database: only branches the person may use are included, asking for another branch is refused, and "all branches" means all of *their* branches. Another business's data is never visible.

## Export

`GET /v1/reports/sales/export?section=...` returns one section (`summary`, `series`, `products`, `categories`, `employees`, `branches`, `payments`) as CSV: money as plain rand with a dot and two decimals (`-232.61` stays a real number), ISO dates, a byte-order mark so Excel reads it correctly, and `Cache-Control: no-store`. Any text that starts with `=`, `+`, `-` or `@` is neutralised so a spreadsheet does not run it as a formula (a product named `=HYPERLINK(...)` is safe); only numbers are written raw, and they can only come from numbers.

## Endpoints and screens

`GET /v1/reports/sales?from&to&branchId&group` and `GET /v1/reports/sales/export`. The **Reports** screen has period presets (today, this week, last month, ...) or custom dates, a branch filter, grouping by day, week or month, tiles, a bar chart with the same figures as a table, and a table and an Export button for each breakdown. The dashboard's Today panel shows today's net sales, sales, VAT, refunds and (for those who may) gross profit.

## Slice 8b: stock, VAT and registers

All three are worked out by database functions (`stock_valuation_report`, `vat_report`, `register_reconciliation`), need `reports.view`, only include branches the caller may use (`private.report_branches`), and are read through `GET /v1/reports/stock`, `/vat` and `/registers`, each with an `/export` CSV.

- **Stock value** is a snapshot of **now**, not of a past date. It counts stock-tracked products. *At cost* uses each product's **current** cost price (excluding VAT); *at selling price* uses the **current** selling price (VAT included). Both are shown by branch, by category and for the 20 most valuable products. **Negative (oversold) stock is counted separately and never valued**, so it cannot hide real stock. In-stock products with no cost price are counted and warned about (they are valued at nothing). Cost values are null without `reports.view_costs`, in the API, the screen and the CSV.
- **VAT report** shows VAT on sales less VAT on refunds, grouped by tax category, treatment and rate, using the rate and VAT **recorded on each sale line at the time**. A refund counts on the day it was made, at the rate of the original sale. It agrees with the sales report's VAT for the same period. It is a **working summary to help prepare a VAT201, not a return**: there is no input VAT because purchase costs are recorded excluding VAT. Have an accountant check it before it is used.
- **Register reconciliation** lists shifts **opened** in the period (days in the business time zone, latest 500) with the opening float, cash and card sales, cash refunds, cash in and out, expected cash, counted cash, the difference and its reason, and whether a flagged close has been reviewed. The cash breakdown comes from `shift_totals`, the same function the till uses, so the two cannot disagree. Totals count every shift in the period: balanced, short, over, flagged and awaiting review.
- **PDF**: every report screen has "Print or save as PDF". It uses the browser's print dialog with a print style sheet that hides the menus and filters. There is **no server-side PDF** yet (it would need a new dependency); scheduled or emailed reports are not built.

## Not yet

- Server-generated PDFs, scheduled or emailed reports, custom report builders, forecasting.
- Historical stock valuation (as at a past date) and input VAT.
