---
name: inventory router GET auth gate
description: Why GET handlers on the inventory router must add requireAuth explicitly to use req.user / branch scoping.
---
The inventory router (`artifacts/api-server/src/routes/inventory.ts`) has a router-level `router.use(...)` gate that ONLY runs `requireAuth` + `attachBranchScope` for non-GET methods (GET/HEAD/OPTIONS pass straight through). So a GET handler that calls `assertBranchAllowed(req, res, ...)` or reads `req.user` will get an undefined user and respond 401 "Authentication required" even with a valid token.

**Why:** the global gate is a fail-closed safety net for writes; many legacy GET handlers were intentionally left open and don't need a user.

**How to apply:** when adding a NEW GET route on this router that needs the authenticated user or branch scoping, attach `requireAuth, attachBranchScope()` directly on that route (mirror `GET /inventory/purchase-orders`). Don't rely on the router-level middleware for GETs.
