# HIMS — Final Audit Memo

**Prepared for:** Abhilash · **Date:** 2026-07-04
**Scope:** Full application audit of the HIMS monorepo (Replit export). Combines the security review and the less-is-more simplification pass into one prioritized memo.
**Priority order:** production-blocking risk → security → maintainability → simplification.
**Method:** evidence-based, every claim cites a file. Unproven-but-plausible items are marked **[needs validation]**. No code was changed.

Companion documents in this folder: `AUDIT_REPORT.md` (full findings), `SIMPLIFICATION_PLAN.md` (restructuring detail).

---

## 0. Bottom line

HIMS is a genuinely capable, past-MVP multi-tenant hospital platform with better bones than a typical Replit export — real RBAC, branch isolation, MFA, refresh-token rotation, a startup guard that refuses to boot without a strong secret, parameterized query helpers, and a large test suite. It is not a prototype pretending to be a product.

But it is a Replit export, and its safety **depends entirely on the deployed environment being configured correctly** — `NODE_ENV=production`, `SESSION_SECRET`, `CORS_ORIGINS` — none of which the committed config guarantees. Several security controls silently downgrade to "prototype mode" if those variables are missing. Combine that with a **live production database URL and patient PDFs sitting in git**, and the pre-deployment picture is: a handful of concrete, do-them-now items stand between this and a safe launch. None are architecturally deep. All are fixable this week.

---

## 1. 🚦 MUST FIX BEFORE DEPLOYMENT (production-blocking)

These are ordered by how much damage they do if shipped as-is.

| # | Item | Evidence | Why it blocks launch |
|---|------|----------|----------------------|
| **B1** | **Rotate & purge leaked prod DB credentials** | `.replit` (git-tracked): `PROD_DATABASE_URL = "postgresql://neondb_owner:npg_Wlg9PJ5euLrk@ep-square-butterfly-...neon.tech/neondb"` | Anyone with the repo/export has full read/write to the production patient DB. Full PHI breach. Rotate the Neon password, remove the line, purge git history. |
| **B2** | **Remove patient PHI PDFs from git** | 10 files under `artifacts/api-server/vc-ai-pdfs/960001/` (`summary-*.pdf`, `followup-*.pdf`) | PHI in every clone/export. `git rm`, gitignore the dir, purge history. |
| **B3** | **Confirm prod env vars are set** | `assertSessionSecret()` (`index.ts:35`) + CORS default (`app.ts:45`) | The app fails *open* on CORS and *closed* on secret. Verify the deploy sets `SESSION_SECRET` (≥32 chars), `CORS_ORIGINS` (locked list), and `NODE_ENV=production`. See §2 — multiple controls hinge on these. **[needs validation]** |
| **B4** | **Verify `NODE_ENV=production` in the deployed env** | `vc-portal-auth-public.ts:83` leaks the OTP; `app.ts:25` HSTS; `mch-seed.ts:86` demo seed | The public patient-portal OTP is returned in plaintext in the API response whenever `NODE_ENV !== "production"`. If the deploy doesn't set it explicitly, patient-portal auth is trivially bypassable. See §3 R1. |
| **B5** | **Decide `mockup-sandbox` deployment** | `.replit` lists `[[artifacts]] id = "artifacts/mockup-sandbox"`; imported by no app code | A UI-mockup previewer is configured to deploy as a production artifact — an unnecessary, unauthenticated surface. Remove from `[[artifacts]]` or delete. |
| **B6** | **Fix hardcoded AI service URL** | `routes/referral.ts:864,903,1052,1086,1110,1181` hardcode `http://localhost:8000/api/ai/query` instead of `process.env.AI_SERVICE_URL` (which every other AI route uses) | In production these six calls hit `localhost:8000` regardless of config — the referral AI features break, and it signals an env-var mismatch that mask-tests won't catch. |

**Everything in this table is small.** B1–B2 are deletions + a credential rotation; B3–B4 are deploy-config confirmations; B5 is one line in `.replit`; B6 is a find-replace. Do these before the first production deploy.

---

## 2. Replit-export risk register (special attention)

Replit exports carry a signature failure mode: controls that were fine in the always-`NODE_ENV=development` sandbox become vulnerabilities the moment the app runs somewhere that variable isn't set. This section is that checklist.

**Hidden secrets assumptions.**
- `SESSION_SECRET || "fallback-dev-secret"` appears in 6+ files (`auth.ts:8`, `module-gate.ts:13`, `vendor-auth.ts:4`, `mch/physio/vc-feature-guard.ts`, `security.ts:89`). Runtime boot is guarded by `assertSessionSecret()` — **good** — but the MFA-key derivation (`security.ts:89`) reads the fallback directly and isn't obviously covered by that guard. Consolidate to one `getSessionSecret()` that throws. (Also a simplification win — §5.)
- The leaked `PROD_DATABASE_URL` (B1) lives in `.replit`'s `[userenv.shared]`, the Replit-specific way of baking env into the repo. Anything there is committed.

**Environment-variable mismatches.**
- `AI_SERVICE_URL` is respected in `opd-grievance.ts`, `opd-prescription-ai.ts`, `opd-procedures.ts`, `opd-visits.ts`, but **hardcoded** in `referral.ts` (B6). Inconsistent env handling is the tell.
- Port drift between `.replit` (vision `waitForPort=8099`, ml `8002`) and `replit.md` (describes vision on `8002`). Doc/config disagree; confirm the real topology. Low risk, high confusion.

**Debug / dev-only defaults.**
- **OTP leak (R1, see §3):** `vc-portal-auth-public.ts` returns `devCode` (plaintext OTP) when `NODE_ENV !== "production"`. Classic prototype convenience; catastrophic if NODE_ENV isn't pinned.
- `ABDM_HIP_DEV_MODE=true` is baked into the api-server `dev` npm script. When true it **accepts inbound ABDM webhooks unverified and skips SSRF/encryption checks** (`services/abdm/gateway.ts:114`, `deliver.ts:261`). It defaults off and is opt-in — **good design** — but never let the `dev` script's value reach prod.
- `mch-seed.ts:86` seeds demo patient data unless `NODE_ENV === "production"`. Another NODE_ENV dependency.

**Development-only endpoints.** No obviously unauthenticated `/debug` or `/__test` routes found (checked). The public surfaces that *are* intentional — VC patient portal, vendor portal, public `/v1/*` API — have auth/anti-enumeration logic. The risk there is R1's dev-code leak, not the routes themselves.

**Client-side exposure acceptable in a prototype, unsafe in prod.**
- Auth tokens in `localStorage` (`AuthContext.tsx:95-97`, `VendorAuthContext.tsx:54`) — fine for a demo, XSS-exfiltratable in prod, especially given the unsanitized print handlers (S2).
- Client-only module gating (`<ModuleGate>`) — cosmetic unless every backend route has its `moduleGate` counterpart. **[needs validation]**

**The through-line:** at least five security behaviors switch on `NODE_ENV`/`SESSION_SECRET`/`CORS_ORIGINS`. Pin all three explicitly in the production environment and add a boot-time assertion for `CORS_ORIGINS` mirroring the one that already exists for `SESSION_SECRET`.

---

## 3. Security findings (by severity)

Full detail in `AUDIT_REPORT.md §5`. Summary, deduplicated with the memo above:

**Critical** — B1 (leaked DB creds), B2 (PHI in git). Already in §1.

**High**
- **S1 — CORS falls open when `CORS_ORIGINS` unset.** `app.ts:45` → `{ origin: true, credentials: true }` reflects *any* origin with credentials. Fail closed in prod. (= B3.)
- **S2 — Print-window XSS.** `document.write` interpolates unsanitized clinical free-text in `PharmacyCompounding.tsx:977+`, `Consultation.tsx:160`, `PrescriptionPrintHandler.ts:23`, `UddReconciliation.tsx:785`, `PharmacyVialTracking.tsx:400`. DOMPurify is imported in only one component. A malicious drug/warning field executes script. Fix: route all print output through one DOMPurify-backed helper (also a simplification).
- **S3 — Tokens in `localStorage`.** Refresh tokens are long-lived (7d) and XSS-reachable. Move refresh tokens to httpOnly/Secure/SameSite cookies. Larger refactor — next sprint.

**Medium**
- **R1 — Public OTP leak in non-prod.** `vc-portal-auth-public.ts:83`. Gated by NODE_ENV; hardens to B4.
- **M1 — Read-path branch IDOR [needs validation].** The fail-closed `orgId` write-gate (`auth.ts:200`) **exempts GET**, so any read route with an `:id` that doesn't add `getBranchFilter`/`appendBranchScope` may leak cross-branch PHI. Spot-check 5–10 read routes; treat as HIGH if confirmed.
- **M2 — Scattered fallback secret / MFA key** (`security.ts:89`). See §2.
- **M3 — Webhook/ABDM SSRF surface [needs validation].** Outbound webhook target URLs — confirm they're validated against RFC-1918/link-local/metadata IPs. (ABDM path already does this unless dev-mode is on.)
- **M4 — Server-driven redirect** to `checkoutUrl` (`vc-portal/SubscribePage.tsx:185`) — allow-list gateway hosts. Low.

**Positive controls (keep):** startup secret enforcement, refresh-token hashing + rotation + `tokenVersion` revocation, 30-min session inactivity timeout, password policy + lockout, encrypted MFA secrets, login rate limiting (`auth.ts:26`), parameterized `appendBranchScope`, ABDM SSRF/verification guards, anti-enumeration on public portal.

---

## 4. Maintainability findings

The domain is legitimately large; the *avoidable* weight is concentrated:

- **God-files.** `routes/inventory.ts` (9,281 lines), `public-api.ts` (7,485), `finance.ts` (7,484), `crm.ts` (5,760); pages `WebhookSubscriptions.tsx` (28,302), `Billing.tsx` (6,128), `Finance.tsx` (5,848), `Administration.tsx` (5,758). Unreviewable, high blast radius. Split into folder sub-routers over the existing `services/*` layer (§6 of `SIMPLIFICATION_PLAN.md`).
- **One subsystem built like the whole product.** Webhooks = **98 of 263 API test files (37%)** + the 28k-line admin page, for operational notifications. Biggest single over-engineering.
- **Copy-paste where a factory belongs.** 3 near-identical feature-guards (259 lines, each re-declaring the fallback secret); 16 structurally identical `*.manifest.ts`. The `module-registry` pattern already exists to collapse both.
- **Orphans & drift.** `patient-app` is outside `pnpm-workspace.yaml` (drifts from shared types); `middlewares/` (plural, empty stub) shadows `middleware/`.
- **Doc quality.** `replit.md` is the de-facto architecture doc but named for the export origin. The `AI suggestions require human confirmation` policy and branch-isolation invariant are well documented — good.

**Keep as-is (don't over-refactor):** `module-registry`, the `services/*` layering, the manifest *concept*, the generated `lib/*/generated/*` files.

---

## 5. Simplification findings

From the less-is-more pass (detail in `SIMPLIFICATION_PLAN.md`). Two of these double as security fixes:

- **One `getSessionSecret()` accessor** → deletes 6 inline fallbacks *and* closes M2.
- **One DOMPurify print helper** → collapses ~6 duplicated `document.write` blocks *and* closes S2.
- **Delete junk:** `attached_assets/` (6.4 MB / 118 tracked files of pasted Replit build-prompt transcripts), `screenshots/`, `vc-ai-pdfs/` (= B2).
- **Merge:** 3 feature-guards → 1 factory; 16 manifests → 1 data table driven off `module-registry`.
- **Right-size webhooks:** cut to delivery + retry + log unless a customer needs the console; drops the 28k page and most of the 98 tests.
- **Fold `patient-app` into the workspace.**

---

## 6. Sequenced action plan

**Before deployment (this week) — all small:**
1. Rotate Neon creds; remove `PROD_DATABASE_URL` from `.replit`; purge history. (B1)
2. `git rm` the 10 PHI PDFs; gitignore `vc-ai-pdfs/`; purge history. (B2)
3. Pin `NODE_ENV=production`, `SESSION_SECRET`, `CORS_ORIGINS` in the deploy; add a boot assertion for `CORS_ORIGINS`. (B3/B4/S1)
4. Remove `mockup-sandbox` from deployed `[[artifacts]]`. (B5)
5. Replace hardcoded `localhost:8000` in `referral.ts` with `AI_SERVICE_URL`. (B6)
6. Sanitize print handlers via one DOMPurify helper. (S2)

**Next sprint (security hardening):**
7. Validate read-path branch scoping on `:id` GET routes; add a test asserting module-registry ↔ backend `moduleGate` 1:1 coverage. (M1/M3)
8. One `getSessionSecret()` accessor; delete all fallback inlines. (M2 + simplification)
9. Validate outbound webhook URLs against internal IP ranges. (M3)
10. Move refresh tokens to httpOnly cookies. (S3)

**Later (maintainability & simplification):**
11. Split the four backend god-routes + the big frontend pages.
12. Right-size the webhook subsystem; merge feature-guards and manifests.
13. Delete `attached_assets/`/`screenshots/`; fold `patient-app` into the workspace; rename `replit.md` → `ARCHITECTURE.md`.

**Quick wins (<2h, low risk):** #1 line-removal, #2/#13 deletions, #4 config line, #5 find-replace, #8 accessor, the module-gate coverage test.

---

## 7. Open questions / assumptions

- **[assumption]** The Neon URL is current production. If decommissioned/staging, B1 drops to HIGH — rotate regardless.
- **[needs validation]** Deployed env actually sets `NODE_ENV=production`, `SESSION_SECRET`, `CORS_ORIGINS`. B3/B4/S1/R1 all hinge on this. **This is the single most important thing to confirm.**
- **[needs validation]** M1 (read IDOR), M3 (webhook SSRF) — flagged statically, not proven exploitable.
- **[question]** Is `mockup-sandbox` a real product surface or a dev tool? Determines delete vs un-deploy.
- **[question]** Are `vc-ai-pdfs` real patient documents or synthetic seed data? Either way they leave git; it changes breach-reporting obligations.
