# Drag-and-Drop Keyboard Accessibility Audit

This document is a complete inventory of every drag-and-drop, sortable,
or drop-zone interaction currently shipped in the HIMS frontend
(`artifacts/hims/src`), the keyboard story for each one, and any
follow-up work needed.

The bar set by Task #329 is the same one the WCAG 2.1 SC 2.1.1
("Keyboard") and the SC 4.1.2 ("Name, Role, Value") expect:

- A focusable handle (button or `tabIndex=0`) with a visible focus ring.
- `Space` (or `Enter`) to "pick up" the item, arrow keys to move,
  `Space` again to drop, `Escape` to cancel and restore the original
  position.
- A polite `aria-live` region (`role="status"`) that announces every
  pick-up, move, drop, and cancel so screen-reader users know what
  happened.
- ARIA hints — `aria-roledescription="draggable"`, `aria-pressed` while
  grabbed, and `aria-keyshortcuts` listing the supported keys.

The reference implementation is the saved-views grip in
`artifacts/hims/src/pages/admin/WebhookSubscriptions.tsx` (the
"Manage views" dialog). New surfaces should mirror it.

## How to extend this audit

Whenever you add or modify a UI surface that uses any of the following,
update the table below in the same change:

- HTML5 native DnD (`draggable`, `onDragStart`, `onDragOver`, `onDrop`,
  `onDragEnd`).
- `react-grid-layout` (`RGL` / `GridLayout`).
- `react-dnd`, `dnd-kit`, `react-beautiful-dnd`, `Sortable`, etc.
  (none currently used — adding any of these is also in scope).
- Pointer-driven move/resize (`onPointerDown` + `onPointerMove`)
  affordances such as crop boxes, resizable canvas elements, etc.
- File / attachment drop zones (`onDragOver` + `onDrop` accepting
  `DataTransfer.files`).

To find every candidate from the repo root:

```bash
rg -n "onDragStart|onDrop|onDragOver|onDragEnd|onDragEnter|onDragLeave|draggable|HTML5Backend|react-grid-layout|dnd-kit|react-dnd|Sortable" -g '*.tsx' -g '*.ts' artifacts/hims/src
rg -n "from \"react-grid-layout\"|from \"react-dnd\"|from \"@dnd-kit|from \"react-sortable|sortablejs|react-beautiful-dnd|react-draggable" -g '*.ts' -g '*.tsx' artifacts/hims/src
```

## Coverage matrix

Legend:

- ✅ **Accessible** — implements the Space/Arrow/Space/Escape pattern
  with a live region and ARIA hints, OR provides an equivalent
  keyboard-only path (e.g. visible Move-up / Move-down buttons,
  numeric position inputs).
- ⚠️ **Partial** — keyboard equivalent exists elsewhere in the same
  view, but the specific affordance is mouse-only. Follow-up filed.
- ❌ **Mouse-only** — no keyboard equivalent. Follow-up filed.

| # | Surface | File | Affordance | Status | Notes |
|---|---------|------|------------|--------|-------|
| 1 | Webhook Subscriptions — Manage views dialog (personal saved views) | `pages/admin/WebhookSubscriptions.tsx` (~L7197) | HTML5 DnD on grip + keyboard (Space/Arrow/Escape) + live region + Move-up/down buttons | ✅ | Reference implementation. Tasks #304/#319. |
| 2 | Webhook Subscriptions — Manage views dialog (pinned shared views) | `pages/admin/WebhookSubscriptions.tsx` (~L7372) | HTML5 DnD on grip + Move-up/Move-down buttons (`button-move-up-pinned-shared-*`, `button-move-down-pinned-shared-*`) | ✅ | Grip itself is mouse-only, but the explicit buttons satisfy keyboard SC 2.1.1. Could be upgraded to the Space/Arrow pattern later for parity (out of scope for this audit). |
| 3 | Webhook Subscriptions — in-row personal chip reorder | `pages/admin/WebhookSubscriptions.tsx` (~L5103) | HTML5 DnD on chip + keyboard pattern on shared/personal chips (`chipRowKeyboardDragName`) + live region | ✅ | Tasks #332/#303/#343. |
| 4 | Webhook Subscriptions — in-row pinned shared chip reorder | `pages/admin/WebhookSubscriptions.tsx` (~L5103) | Same as above (shared keyboard handler) | ✅ | Task #343. |
| 5 | Reorderable tabs (IPD patient view, OPD consultation) | `components/ui/draggable-tabs.tsx`, used in `pages/IpdPatient.tsx`, `pages/Consultation.tsx` | HTML5 DnD on tab + dedicated grip button with Space/Arrow/Escape + live region + `aria-keyshortcuts` | ✅ | Task #329. Live region testid `sr-draggable-tabs-announcement`. |
| 6 | Dashboard designer — widget palette → canvas | `components/dashboard/designer/WidgetPalette.tsx` | Each palette card is `tabIndex=0` + Space picks up, arrows adjust drop position, Space drops, Escape cancels + live region + `aria-keyshortcuts` | ✅ | Task #329. Live region testid `sr-widget-palette-announcement`. |
| 7 | Dashboard designer — canvas widget reorder/resize | `components/dashboard/designer/DesignerCanvas.tsx` | `react-grid-layout` for mouse + dedicated grip button per widget with Space/Arrow/Escape + live region. RGL is suspended while a keyboard drag is in flight. | ✅ | Task #329. Live region testid `sr-designer-canvas-announcement`. |
| 8 | Dashboard designer — drop-from-palette canvas drop zone | `components/dashboard/designer/DesignerCanvas.tsx` (~L277) | HTML5 DnD only, but the palette cards (#6) provide a full keyboard alternative that calls `onDropFromPalette` directly. | ✅ | The bare drop zone is just a mouse affordance; the keyboard path bypasses it. |
| 9 | Personalise mode — per-user widget reorder / hide | `components/dashboard/personalisation/PersonaliseMode.tsx` | `react-grid-layout` for mouse + per-widget grip button with Space/Arrow/Escape + live region. RGL suspended during keyboard drag. | ✅ | Task #329. Live region testid `sr-personalise-mode-announcement`. |
| 10 | Settings → Dashboard management designer | `pages/SettingsDashboardMgmt.tsx` | Composes #6 + #7 + #8 — inherits all keyboard affordances. | ✅ | Task #329. |
| 11 | Realtime dashboard renderer (end-user view) | `components/dashboard/RealtimeDashboardRenderer.tsx` | `RGL isDraggable={false} isResizable={false}` — read-only. | ✅ | Not interactive, no keyboard work needed. |
| 12 | Dashboard widget palette — "AI Suggestions for this role" shortcut cards | `components/dashboard/designer/WidgetPalette.tsx` (~L283) | Each AI suggestion card is `tabIndex=0` + Space picks up, arrows adjust drop position, Space drops, Escape cancels. Reuses the same `handleItemKeyDown` / live region (`sr-widget-palette-announcement`) as the main palette (#6); `aria-label` includes the suggestion reason. | ✅ | Task #386. Testid `palette-ai-suggestion-<widget_key>`. |
| 13 | Inventory → QR Template Designer canvas (vendor label layout) | `components/inventory/QrTemplateDesigner.tsx` (~L203) | Mouse `onMouseDown` drag of QR/text/divider/logo elements + each canvas element is `tabIndex=0` with arrow-key nudge (1mm, Shift+arrow=5mm), Alt+arrow resize (1mm, Shift+Alt+arrow=5mm), and Escape to deselect + live region announces position and dimensions + `aria-keyshortcuts`. Properties panel still exposes numeric inputs as a third path. A visible keyboard-shortcut hint (testid `qr-template-keyboard-hint`) appears below the canvas while an element is selected for sighted keyboard users. | ✅ | Tasks #387, #899, #1043. Resize parity: Alt+Left/Right adjusts width, Alt+Up/Down adjusts height (or size for QR). Live region testid `sr-qr-template-designer-announcement`. |
| 14 | Mobile Doc Scanner — crop box (move + 4 corner resize handles) | `components/MobileDocScanner.tsx` (~L420) | Each handle (move + 4 corners) is `tabIndex=0` with a visible focus ring, `aria-label`, and `aria-keyshortcuts`. Arrow keys nudge by 4px, Shift+Arrow by 16px. Escape cancels the crop (keeps the captured image visible) without closing the scanner dialog, matching the cancel-in-flight pattern used elsewhere (saved-views grip, draggable tabs, designer canvas). Polite live region (testid `sr-doc-scanner-crop-announcement`) narrates new dimensions after each adjustment, plus crop start/apply/cancel. A visible keyboard-shortcut hint (testid `crop-keyboard-hint`) appears below the image while crop mode is active for sighted users. Apply Crop / Cancel buttons follow handles in tab order so they remain reachable inside the dialog. | ✅ | Tasks #388, #903, #904. |

## Items intentionally not in scope

These were checked against the same search and confirmed to NOT be
drag-and-drop interactions, despite matching keyword grep:

- `pages/Sidebar.tsx`, `pages/Patients.tsx`, `pages/Pathology.tsx`,
  `pages/PatientDetail.tsx`, `pages/OpdQueue.tsx`,
  `pages/FleetExtended.tsx`, `pages/Pharmacy*.tsx`,
  `pages/BloodBank.tsx`, `pages/UddReconciliation.tsx`,
  `pages/Radiology.tsx`, `pages/OPDProcedures.tsx`,
  `pages/opd/DashboardTemplates.tsx`,
  `pages/opd/templates/PatientFlowPipeline.tsx` — keyword matches were
  for "drop-down", "drop-off", "reorder level", or backdrop-blur
  utility classes, not actual drag handlers.
- All file inputs (`input type="file"` in `pages/Inventory.tsx`,
  `pages/SettingsAppearance.tsx`,
  `pages/vendor-portal/VendorDispatchNotes.tsx`) use a regular file
  picker — there are no file-drop zones in the app today. If a future
  change adds an `onDrop`-style file drop zone, it must include a
  visible "Choose file" button (the standard accessible alternative
  per WCAG SC 2.1.1) and be added to the table above.

## Follow-up issues filed (open as project tasks)

- **Task #386** — "Let keyboard users add AI-suggested widgets to
  dashboards" — covers row #12.
- **Task #387** — "Let keyboard users nudge QR label elements without
  touching the mouse" — covers row #13 with a parity upgrade
  (Space-pickup + arrow-nudge) instead of relying solely on the
  Properties panel inputs.
- **Task #388** — "Let desktop keyboard users crop scanned documents
  without a mouse" — covers row #14.

When closing one of these, flip the status of the matching row in the
matrix above from ⚠️ / ❌ to ✅ in the same change.
