---
name: hims vitest suite — validation harness scope + known fragile test patterns
description: The mark_task_complete validation runs the FULL hims vitest suite + typechecks; recurring frontend-test breakage patterns and how they were fixed.
---

The mark_task_complete validation harness runs the **full** `pnpm --filter @workspace/hims test` (React vitest, ~290s, 1150+ tests) plus `hims typecheck` and `api-server typecheck`. A backend-only or lib-declaration-only change cannot affect the vitest tests — vitest transpiles TS source directly (it does NOT consume prebuilt lib `.d.ts`/`.js`; `typecheck:libs` emits declarations only), and the unit tests mock fetch rather than touching Postgres. But the **whole suite must be green** for the gate to pass, so unrelated red tests still block completion.

**Recurring fragile patterns (seen broken, now fixed — watch for regressions):**
- Any unit test that renders a component which (directly or transitively) mounts `IpdPhysioPanel` MUST mock the auth context, since `IpdPhysioPanel` calls `useAuth()` (destructures `hasRole`). Without it you get `useAuth must be used within AuthProvider`. Fix: `vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasRole: () => false }) }))`. This bit `IpdPhysioIntegrationGate.test.tsx` and `IpdAdvanceDeposits.intentReuse.test.tsx` (the Bed Blocking tab pulls in the panel).
- `PatientGatewayCheckout` phase reporting: the launch effect must pre-set `"collecting"` ONLY for stripe. Razorpay gets `"collecting"` from `launchRazorpay` (fired synchronously via `launchHostedCheckout`→`onInlineMount` on the same tick); pre-setting it in the effect too emits a **duplicate** `"collecting"` and breaks exact-sequence assertions like `["collecting","polling","idle"]`.
- `PhysioHepBuilder` create-flow: clicking "Save" with no existing/editable HEP delegates to `publish()`. `publish()` must accept a `failTitle` ("Save failed" from save, default "Publish failed") and surface `describePhysioSaveError(e)` (which names the offending field from `body.details` on `INVALID_BODY`), not the raw `(e as Error).message`.

**Also:** `api-server typecheck` can fail on stale `@workspace/db` exports (symbols exist in `lib/db/src`). Fix by running `pnpm run typecheck:libs` to regenerate composite lib declarations, then re-run — a build-artifact refresh, not a code change.
