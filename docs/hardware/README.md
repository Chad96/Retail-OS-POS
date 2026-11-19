# Hardware integration documentation

Not yet implemented — Phase 10 work (barcode scanner, thermal printer, cash drawer, payment terminal adapters). See master prompt §13 for the strategy:

- Barcode scanner: keyboard-wedge USB first, configurable suffix/timeout handling, no assumption that every scanner model behaves identically.
- Thermal printer: browser print + CSS for 58mm/80mm first; ESC/POS desktop bridge later.
- Cash drawer: printer-triggered, permission-checked, audited.
- Payments: provider adapter, never store PAN/CVV.

When real hardware is tested, record here: exact model, connection type, driver/OS, paper width, supported ESC/POS commands.
