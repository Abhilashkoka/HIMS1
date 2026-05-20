-- Task #591 — Make CRM friendly-number uniqueness per-org instead of global.
--
-- The generateNumber() helper in artifacts/api-server/src/services/crm/crmUtils.ts
-- scopes its MAX(<number>) lookup to a single org, but the underlying columns
-- (`crm_leads.lead_number`, `crm_deals.deal_number`,
-- `crm_proposals.proposal_number`, `crm_contracts.contract_number`) carry a
-- GLOBAL unique constraint. That mismatch means the very first deal minted
-- for a second customer org collides with org #1's DEAL-<year>-00001.
--
-- This migration:
--   1. Drops the legacy single-column unique constraints.
--   2. Adds composite UNIQUE indexes on (org_id, <number>), letting two orgs
--      independently mint identical friendly numbers (e.g. each org gets its
--      own DEAL-2026-00001).
--
-- The DROP/CREATE statements are idempotent so repeated runs are safe.

ALTER TABLE "crm_leads"
  DROP CONSTRAINT IF EXISTS "crm_leads_lead_number_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_leads_org_lead_number_uniq"
  ON "crm_leads" ("org_id", "lead_number");
--> statement-breakpoint

ALTER TABLE "crm_deals"
  DROP CONSTRAINT IF EXISTS "crm_deals_deal_number_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_deals_org_deal_number_uniq"
  ON "crm_deals" ("org_id", "deal_number");
--> statement-breakpoint

ALTER TABLE "crm_proposals"
  DROP CONSTRAINT IF EXISTS "crm_proposals_proposal_number_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_proposals_org_proposal_number_uniq"
  ON "crm_proposals" ("org_id", "proposal_number");
--> statement-breakpoint

ALTER TABLE "crm_contracts"
  DROP CONSTRAINT IF EXISTS "crm_contracts_contract_number_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_contracts_org_contract_number_uniq"
  ON "crm_contracts" ("org_id", "contract_number");
