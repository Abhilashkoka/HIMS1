# HMIS — New Module Build Guide

> **READ THIS ENTIRE FILE BEFORE BUILDING ANY NEW MODULE.**
>
> Stack note: this project uses **TypeScript + Drizzle ORM + Express** (not
> Sequelize). The middleware is named `requireRbac` and lives at
> `src/middleware/require-permission.ts`. Everything else mirrors the spec.

---

## RULE 1 — The manifest file is ALWAYS first

Before writing any route, controller, or page, create the RBAC manifest:

```
artifacts/api-server/src/rbac/manifests/<module_key>.manifest.ts
```

The auto-register loader picks it up on the next server start and inserts /
updates rows in `rbac_modules`, `rbac_screens`, and `rbac_tabs`
automatically. **Never insert into those tables by hand.**

Example — Blood Bank:

```ts
// artifacts/api-server/src/rbac/manifests/blood_bank.manifest.ts
import type { RbacManifest } from "../auto-register";

const manifest: RbacManifest = {
  module_key: "blood_bank",
  module_name: "Blood Bank",
  icon: "🩸",
  display_order: 15,
  screens: [
    {
      screen_key: "bb_inventory",
      screen_name: "Blood Inventory",
      route_path: "/blood-bank/inventory",
      display_order: 1,
      tabs: [
        { tab_key: "bb_stock_view",  tab_name: "Stock View",        display_order: 1 },
        { tab_key: "bb_add_stock",   tab_name: "Add Blood Units",   display_order: 2 },
        { tab_key: "bb_expiry",      tab_name: "Expiry Management", display_order: 3 },
      ],
    },
    {
      screen_key: "bb_requests",
      screen_name: "Blood Requests",
      route_path: "/blood-bank/requests",
      display_order: 2,
      tabs: [
        { tab_key: "bb_pending_requests", tab_name: "Pending Requests", display_order: 1 },
        { tab_key: "bb_approve_request",  tab_name: "Approve Request",  display_order: 2 },
        { tab_key: "bb_issue_blood",      tab_name: "Issue Blood",      display_order: 3 },
      ],
    },
  ],
};

export default manifest;
```

After creating the file, regenerate the static index (the API server is
bundled by esbuild, so a runtime fs scan would not see your file in
production):

```bash
bash artifacts/api-server/scripts/regen-manifest-index.sh
```

Then restart the **API Server** workflow. You should see in the logs:

```
[RBAC] Auto-register: processing N manifest(s)...
[RBAC]   ✅ +Module: Blood Bank
[RBAC]     ↳ +Screen: Blood Inventory
[RBAC] Auto-register complete — manifests:N modules:N (new:1) +screens:2 +tabs:6 errors:0
```

In dev mode a watcher logs file changes as a reminder to re-run the
regen script.

---

## RULE 2 — Every route uses `requireRbac()`

Never write legacy role checks. **BANNED** patterns (will fail audit):

```
req.user.role !== 'admin'
req.user.is_admin
requireRole(...)
checkRole([...])
allowedRoles([...])
isAdmin(req, res, next)
if (role === ...) / if (role !== ...)
requirePermission(...)         // legacy export, do not use
requireWriteRole(...)          // legacy export, do not use
```

**CORRECT** — every route gets `requireAuth` then `requireRbac`:

```ts
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";

router.post(
  "/blood-bank/requests/:id/approve",
  requireAuth,
  requireRbac("blood_bank", "bb_requests", "bb_approve_request", "approve"),
  controller.approveRequest,
);
```

Action-key reference:

| HTTP / intent       | action_key   |
|---------------------|--------------|
| `GET`               | `view`       |
| `POST` (new)        | `create`     |
| `POST /approve`     | `approve`    |
| `POST /reject`      | `reject`     |
| `POST /cancel`      | `void`       |
| `POST /pay`         | `disburse`   |
| `POST /assign`      | `assign`     |
| `POST /import`      | `import`     |
| `GET /export`       | `export`     |
| `PUT` / `PATCH`     | `edit`       |
| `DELETE`            | `delete`     |

For bulk migration of existing route files use
`artifacts/api-server/scripts/apply-rbac.sh` — see header comments in that
script for usage.

---

## RULE 3 — Every page uses `<ProtectedRoute>`

```tsx
<ProtectedRoute module="blood_bank" screen="bb_requests" action="view">
  <BloodBankRequests />
</ProtectedRoute>
```

---

## RULE 4 — Every action button uses `can()`

```tsx
const { can } = usePermission();

{can("blood_bank", "bb_requests", "bb_approve_request", "approve") && (
  <button onClick={onApprove}>Approve Request</button>
)}
```

---

## RULE 5 — Add to `navConfig.ts`

The frontend sidebar reads `artifacts/hims/src/config/navConfig.ts` and
filters entries by RBAC `view` permission. Add a row for your new module
below the `// ── ADD NEW MODULES BELOW THIS LINE ──` marker.

---

## RULE 6 — Manifest auto-registers on startup

You only need to drop the `.manifest.ts` file. On server boot, the
auto-register loader logs:

```
[RBAC] Auto-register: scanning N manifest(s)...
[RBAC]   ✅ +Module: Blood Bank
[RBAC]     ↳ +Screen: Blood Inventory
[RBAC] Auto-register complete — files:N modules:N (new:1) +screens:2 +tabs:6 errors:0
```

If you don't see your module in the log:
1. Check filename ends with `.manifest.ts`.
2. Check `module_key` and `module_name` are set.
3. Check the loader's "errors" line — it lists offending files.

---

## Module Build Order (always)

1. Create `<module_key>.manifest.ts`.
2. Build Drizzle schema in `lib/db/src/schema/`.
3. Build backend routes — `requireAuth` + `requireRbac` on every route.
4. Build controllers + services.
5. Build React pages + components — `<ProtectedRoute>` on every page.
6. Add `can()` checks to every action button.
7. Add the module to `navConfig.ts`.
8. Run the self-audit (see `.replit-agent-instructions.md` Section 5).
9. Restart the API server workflow — confirm auto-register logs your module.
