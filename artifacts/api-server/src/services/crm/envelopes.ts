/**
 * Envelope-returning surface for the CRM service layer.
 *
 * The per-entity service modules (accountService, leadService, …) throw
 * rich Errors so internal callers (schedulers, other services) can use
 * try/catch and write tests against `.rejects.toThrow(...)`. Public
 * callers (HTTP routes, jobs that surface results to users) want a
 * stable `{ success, error, code }` contract and *never* want a raw DB
 * error leaking out as a 500.
 *
 * Each export here is a thin wrapper that runs the throwing variant
 * inside `runCrmOp`, which classifies the error message into one of:
 *   not_found | validation | branch_forbidden | conflict | internal
 *
 * Add new wrappers as new public operations land. Internal-only helpers
 * (e.g. `findContractsDueForRenewal`, `recomputeAll`) should stay on
 * the throwing surface — they have no public contract to honour.
 */
import type { CrmServiceResult } from "./types";
import { runCrmOp } from "./types";

import * as accountSvc from "./accountService";
import * as contactSvc from "./contactService";
import * as leadSvc from "./leadService";
import * as dealSvc from "./dealService";
import * as activitySvc from "./activityService";
import * as taskSvc from "./taskService";
import * as campaignSvc from "./campaignService";
import * as proposalSvc from "./proposalService";
import * as contractSvc from "./contractService";
import * as onboardingSvc from "./onboardingService";
import * as partnerSvc from "./partnerService";

// Helper type: extract the resolved value of an async function
type Awaited2<T> = T extends Promise<infer U> ? U : T;
type RetOf<F extends (...a: never[]) => unknown> = Awaited2<ReturnType<F>>;

// ─── accounts ──────────────────────────────────────────────────────────────
export const createAccountResult = (
  ...args: Parameters<typeof accountSvc.createAccount>
): Promise<CrmServiceResult<RetOf<typeof accountSvc.createAccount>>> =>
  runCrmOp(() => accountSvc.createAccount(...args));

export const updateAccountResult = (
  ...args: Parameters<typeof accountSvc.updateAccount>
): Promise<CrmServiceResult<RetOf<typeof accountSvc.updateAccount>>> =>
  runCrmOp(() => accountSvc.updateAccount(...args));

export const softDeleteAccountResult = (
  ...args: Parameters<typeof accountSvc.softDeleteAccount>
): Promise<CrmServiceResult<RetOf<typeof accountSvc.softDeleteAccount>>> =>
  runCrmOp(() => accountSvc.softDeleteAccount(...args));

export const getAccountResult = (
  ...args: Parameters<typeof accountSvc.getAccount>
): Promise<CrmServiceResult<RetOf<typeof accountSvc.getAccount>>> =>
  runCrmOp(() => accountSvc.getAccount(...args));

// ─── contacts ──────────────────────────────────────────────────────────────
export const createContactResult = (
  ...args: Parameters<typeof contactSvc.createContact>
): Promise<CrmServiceResult<RetOf<typeof contactSvc.createContact>>> =>
  runCrmOp(() => contactSvc.createContact(...args));

export const updateContactResult = (
  ...args: Parameters<typeof contactSvc.updateContact>
): Promise<CrmServiceResult<RetOf<typeof contactSvc.updateContact>>> =>
  runCrmOp(() => contactSvc.updateContact(...args));

export const softDeleteContactResult = (
  ...args: Parameters<typeof contactSvc.softDeleteContact>
): Promise<CrmServiceResult<RetOf<typeof contactSvc.softDeleteContact>>> =>
  runCrmOp(() => contactSvc.softDeleteContact(...args));

// ─── leads ─────────────────────────────────────────────────────────────────
export const createLeadResult = (
  ...args: Parameters<typeof leadSvc.createLead>
): Promise<CrmServiceResult<RetOf<typeof leadSvc.createLead>>> =>
  runCrmOp(() => leadSvc.createLead(...args));

export const convertLeadResult = (
  ...args: Parameters<typeof leadSvc.convertLead>
): Promise<CrmServiceResult<RetOf<typeof leadSvc.convertLead>>> =>
  runCrmOp(() => leadSvc.convertLead(...args));

// ─── deals ─────────────────────────────────────────────────────────────────
export const createDealResult = (
  ...args: Parameters<typeof dealSvc.createDeal>
): Promise<CrmServiceResult<RetOf<typeof dealSvc.createDeal>>> =>
  runCrmOp(() => dealSvc.createDeal(...args));

export const changeDealStageResult = (
  ...args: Parameters<typeof dealSvc.changeDealStage>
): Promise<CrmServiceResult<RetOf<typeof dealSvc.changeDealStage>>> =>
  runCrmOp(() => dealSvc.changeDealStage(...args));

export const markDealWonResult = (
  ...args: Parameters<typeof dealSvc.markDealWon>
): Promise<CrmServiceResult<RetOf<typeof dealSvc.markDealWon>>> =>
  runCrmOp(() => dealSvc.markDealWon(...args));

export const markDealLostResult = (
  ...args: Parameters<typeof dealSvc.markDealLost>
): Promise<CrmServiceResult<RetOf<typeof dealSvc.markDealLost>>> =>
  runCrmOp(() => dealSvc.markDealLost(...args));

export const getDealResult = (
  ...args: Parameters<typeof dealSvc.getDeal>
): Promise<CrmServiceResult<RetOf<typeof dealSvc.getDeal>>> =>
  runCrmOp(() => dealSvc.getDeal(...args));

// ─── activities ────────────────────────────────────────────────────────────
export const createActivityResult = (
  ...args: Parameters<typeof activitySvc.createActivity>
): Promise<CrmServiceResult<RetOf<typeof activitySvc.createActivity>>> =>
  runCrmOp(() => activitySvc.createActivity(...args));

export const softDeleteActivityResult = (
  ...args: Parameters<typeof activitySvc.softDeleteActivity>
): Promise<CrmServiceResult<RetOf<typeof activitySvc.softDeleteActivity>>> =>
  runCrmOp(() => activitySvc.softDeleteActivity(...args));

// ─── tasks ─────────────────────────────────────────────────────────────────
export const createTaskResult = (
  ...args: Parameters<typeof taskSvc.createTask>
): Promise<CrmServiceResult<RetOf<typeof taskSvc.createTask>>> =>
  runCrmOp(() => taskSvc.createTask(...args));

export const completeTaskResult = (
  ...args: Parameters<typeof taskSvc.completeTask>
): Promise<CrmServiceResult<RetOf<typeof taskSvc.completeTask>>> =>
  runCrmOp(() => taskSvc.completeTask(...args));

// ─── campaigns ─────────────────────────────────────────────────────────────
export const createCampaignResult = (
  ...args: Parameters<typeof campaignSvc.createCampaign>
): Promise<CrmServiceResult<RetOf<typeof campaignSvc.createCampaign>>> =>
  runCrmOp(() => campaignSvc.createCampaign(...args));

export const launchCampaignResult = (
  ...args: Parameters<typeof campaignSvc.launchCampaign>
): Promise<CrmServiceResult<RetOf<typeof campaignSvc.launchCampaign>>> =>
  runCrmOp(() => campaignSvc.launchCampaign(...args));

export const pauseCampaignResult = (
  ...args: Parameters<typeof campaignSvc.pauseCampaign>
): Promise<CrmServiceResult<RetOf<typeof campaignSvc.pauseCampaign>>> =>
  runCrmOp(() => campaignSvc.pauseCampaign(...args));

// ─── proposals ─────────────────────────────────────────────────────────────
export const createProposalResult = (
  ...args: Parameters<typeof proposalSvc.createProposal>
): Promise<CrmServiceResult<RetOf<typeof proposalSvc.createProposal>>> =>
  runCrmOp(() => proposalSvc.createProposal(...args));

export const sendProposalResult = (
  ...args: Parameters<typeof proposalSvc.sendProposal>
): Promise<CrmServiceResult<RetOf<typeof proposalSvc.sendProposal>>> =>
  runCrmOp(() => proposalSvc.sendProposal(...args));

export const acceptProposalResult = (
  ...args: Parameters<typeof proposalSvc.acceptProposal>
): Promise<CrmServiceResult<RetOf<typeof proposalSvc.acceptProposal>>> =>
  runCrmOp(() => proposalSvc.acceptProposal(...args));

export const rejectProposalResult = (
  ...args: Parameters<typeof proposalSvc.rejectProposal>
): Promise<CrmServiceResult<RetOf<typeof proposalSvc.rejectProposal>>> =>
  runCrmOp(() => proposalSvc.rejectProposal(...args));

// ─── contracts ─────────────────────────────────────────────────────────────
export const createContractResult = (
  ...args: Parameters<typeof contractSvc.createContract>
): Promise<CrmServiceResult<RetOf<typeof contractSvc.createContract>>> =>
  runCrmOp(() => contractSvc.createContract(...args));

export const updateContractStatusResult = (
  ...args: Parameters<typeof contractSvc.updateContractStatus>
): Promise<CrmServiceResult<RetOf<typeof contractSvc.updateContractStatus>>> =>
  runCrmOp(() => contractSvc.updateContractStatus(...args));

// ─── onboardings ───────────────────────────────────────────────────────────
export const createOnboardingResult = (
  ...args: Parameters<typeof onboardingSvc.createOnboarding>
): Promise<CrmServiceResult<RetOf<typeof onboardingSvc.createOnboarding>>> =>
  runCrmOp(() => onboardingSvc.createOnboarding(...args));

export const createHmisOrgForOnboardingResult = (
  ...args: Parameters<typeof onboardingSvc.createHmisOrgForOnboarding>
): Promise<
  CrmServiceResult<RetOf<typeof onboardingSvc.createHmisOrgForOnboarding>>
> => runCrmOp(() => onboardingSvc.createHmisOrgForOnboarding(...args));

export const updateOnboardingTaskStatusResult = (
  ...args: Parameters<typeof onboardingSvc.updateOnboardingTaskStatus>
): Promise<
  CrmServiceResult<RetOf<typeof onboardingSvc.updateOnboardingTaskStatus>>
> => runCrmOp(() => onboardingSvc.updateOnboardingTaskStatus(...args));

// ─── partners ──────────────────────────────────────────────────────────────
export const createPartnerResult = (
  ...args: Parameters<typeof partnerSvc.createPartner>
): Promise<CrmServiceResult<RetOf<typeof partnerSvc.createPartner>>> =>
  runCrmOp(() => partnerSvc.createPartner(...args));

export const createReferralResult = (
  ...args: Parameters<typeof partnerSvc.createReferral>
): Promise<CrmServiceResult<RetOf<typeof partnerSvc.createReferral>>> =>
  runCrmOp(() => partnerSvc.createReferral(...args));

export const updatePartnerResult = (
  ...args: Parameters<typeof partnerSvc.updatePartner>
): Promise<CrmServiceResult<RetOf<typeof partnerSvc.updatePartner>>> =>
  runCrmOp(() => partnerSvc.updatePartner(...args));
