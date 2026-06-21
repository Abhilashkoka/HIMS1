---
name: Physio patient bills org-scoping
description: How to org-scope physio bills since patient_bills.org_id is unreliable
---

# Org-scoping physio bills

When listing physio bills (types `physio_session` / `physio_package`) from `patient_bills`, do NOT filter by `patient_bills.org_id`.

**Why:** `patient_bills.org_id` defaults to 1 in the schema and is never set by `createPatientBillRow` (`artifacts/api-server/src/services/billing/create-bill.ts`), so it is unreliable for tenant isolation.

**How to apply:** Constrain the set of bill ids via a subquery against the physio tables instead — UNION `physio_billing_packages.package_bill_id` and `physio_session_notes.billing_item_id`, both filtered by `org_id` + `patient_id`. Those physio tables carry the correct org_id. See `GET /physio/billing/patient/:patientId` in `artifacts/api-server/src/routes/physio/billing.ts`.
