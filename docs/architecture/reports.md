# Reports (Phase 8)

What exists after slice 8a: sales reports (sales, refunds, VAT, cost, gross profit, breakdowns) and CSV export, and real figures on the dashboard's "Today" panel. Stock valuation, the VAT report, register reconciliation and PDF export are slice 8b.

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

## Not yet (8b and later)

- Stock valuation, the VAT report (output VAT by rate; a working summary, not a VAT201 return) and register reconciliation across shifts.
- PDF export, scheduled or emailed reports, custom report builders, forecasting.
