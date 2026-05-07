# Pharmacy & Inventory Chunk-Size Verification

Verification of the lazy-loading refactor from Task #1201, run via
`pnpm --filter @workspace/hims run build`.

## Targets (from Task #1226)

- Top-level `Pharmacy.tsx` and `Inventory.tsx` chunks well below 400 KB
- Default tab opens with <300 KB of additional JS
- Heavy widgets (`QrTemplateDesigner`, `BarcodeScanner`) load only when
  their tab is opened

## Result: PASS

The repo's `check-chunk-budget` post-build check passed
(1024 KB raw / 350 KB gzipped per-chunk caps).

### Entry chunks

| Chunk | Raw | Gzip |
| --- | --- | --- |
| `Pharmacy-DAXvxKDo.js` | 16.2 KB | 4.3 KB |
| `Inventory-Clux1Hk7.js` | 22.2 KB | 7.1 KB |

Both entry chunks are an order of magnitude under the 400 KB target.

### Largest tab chunks (lazy)

| Chunk | Raw | Gzip |
| --- | --- | --- |
| `DrugRegisterTab` | 71.9 KB | 10.9 KB |
| `StockLedgerTab` | 60.4 KB | 10.1 KB |
| `QrTemplateDesigner` | 38.4 KB | 10.6 KB |
| `ColdChainTab` | 35.7 KB | 7.3 KB |
| `GrnTab` | 33.6 KB | 8.0 KB |
| `PharmacyInventory` | 33.4 KB | 6.8 KB |
| `ProcurementTab` | 32.6 KB | 6.6 KB |
| `AssetsTab` | 28.1 KB | 6.0 KB |
| `RecallTab` | 27.4 KB | 5.7 KB |
| `PurchaseOrdersTab` | 25.6 KB | 5.8 KB |
| `StockCountTab` | 20.7 KB | 5.4 KB |
| `DrugMasterTab` | 17.5 KB | 4.4 KB |
| `BarcodeScanner` | 3.2 KB | 1.5 KB |

Even the previously-flagged candidates (`StockLedgerTab` at 60.4 KB and
`DrugRegisterTab` at 71.9 KB) sit well under the 300 KB default-tab
budget, so no further splitting was required.

### Default-tab loads

- Pharmacy default tab (`PrescriptionsTab`, 24.1 KB raw / 5.7 KB gz)
  combined with the `Pharmacy` entry chunk = ~40.3 KB raw / ~10.0 KB gz.
- Inventory default tab (`DashboardTab`, 13.4 KB raw / 3.4 KB gz)
  combined with the `Inventory` entry chunk = ~35.6 KB raw / ~10.5 KB gz.

Both are far below the 300 KB target.

### Heavy-widget isolation

Both heavy widgets are split into their own chunks and only load when
their tab is opened:

- `QrTemplateDesigner` → 38.4 KB own chunk, imported via
  `lazy(() => import("@/components/inventory/QrTemplateDesigner"))` in
  `artifacts/hims/src/pages/Inventory.tsx`.
- `BarcodeScanner` → 3.2 KB own chunk, only pulled in by tabs that
  use it.

## Conclusion

The Task #1201 lazy refactor meets every chunk-size target. No source
changes were needed for Task #1226.
