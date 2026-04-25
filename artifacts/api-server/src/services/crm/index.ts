/**
 * CRM Services barrel — re-exports the per-entity service modules so callers
 * can import from a single path:
 *
 *   import { createLead, changeDealStage, startCrmSchedulers } from
 *     "../services/crm";
 *
 * The barrel itself does no work at import time other than module loading,
 * so it is safe to consume from routes, schedulers, and tests alike.
 */
export * from "./types";
export * from "./crmUtils";
export * as hmisAdapter from "./hmisAdapter";
export * as crmAi from "./crmAiService";
export * as accountService from "./accountService";
export * as contactService from "./contactService";
export * as leadService from "./leadService";
export * as dealService from "./dealService";
export * as activityService from "./activityService";
export * as taskService from "./taskService";
export * as campaignService from "./campaignService";
export * as proposalService from "./proposalService";
export * as contractService from "./contractService";
export * as onboardingService from "./onboardingService";
export * as partnerService from "./partnerService";
export * as healthScoreService from "./healthScoreService";
export * as crmEnvelopes from "./envelopes";
export { startCrmSchedulers } from "./crmSchedulers";
