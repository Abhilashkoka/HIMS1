import { eq, sql } from "drizzle-orm";
import {
  db,
  bedBlockingRequestsTable,
  ipdAdvanceDepositsTable,
  bedsTable,
  paymentReceiptsTable,
} from "@workspace/db";
import { emitAdvanceDepositReceived } from "../public-api/domain-events";

interface SequenceRow {
  seq: string;
}

async function generateDepositNumber(branchId?: number): Promise<string> {
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS ipd_advance_deposit_seq`);
  const result = await db.execute(
    sql`SELECT nextval('ipd_advance_deposit_seq') as seq`,
  );
  const seq = String(
    (result.rows[0] as unknown as SequenceRow).seq,
  ).padStart(4, "0");
  return `ADV/${year}/${branch}/${seq}`;
}

async function generateReceiptNumber(branchId?: number): Promise<string> {
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS payment_receipt_seq`);
  const result = await db.execute(
    sql`SELECT nextval('payment_receipt_seq') as seq`,
  );
  const seq = String(
    (result.rows[0] as unknown as SequenceRow).seq,
  ).padStart(4, "0");
  return `RCP/${year}/${branch}/${seq}`;
}

export interface BlockBedOnPaymentInput {
  bedBlockingRequestId: number;
  amountMajor: number;
  paymentMode: string;
  paymentReference?: string | null;
  orgId: number;
  branchId?: number | null;
  cashierId?: number | null;
  patientId?: number | null;
}

export interface BlockBedOnPaymentResult {
  deposit: {
    id: number;
    depositNumber: string | null;
    depositType: string | null;
    patientId: number | null;
    admissionId: number | null;
    bedBlockingId: number | null;
    amount: string | null;
    paymentMode: string | null;
    paymentReference: string | null;
    createdAt: Date | null;
    receiptId: number | null;
  };
  receiptId: number;
  receiptNumber: string;
}

export async function blockBedOnPayment(
  input: BlockBedOnPaymentInput,
): Promise<BlockBedOnPaymentResult> {
  const [request] = await db
    .select()
    .from(bedBlockingRequestsTable)
    .where(eq(bedBlockingRequestsTable.id, input.bedBlockingRequestId));
  if (!request) {
    throw new Error(
      `Bed blocking request ${input.bedBlockingRequestId} not found`,
    );
  }

  if (
    input.patientId != null &&
    request.patientId !== input.patientId
  ) {
    throw new Error(
      `Patient mismatch: intent patient ${input.patientId} does not own bed blocking request ${input.bedBlockingRequestId}`,
    );
  }

  if (request.status !== "PENDING_PAYMENT") {
    throw new Error(
      `Cannot pay for bed blocking request in status: ${request.status}`,
    );
  }

  const advanceRequired = Number(request.advanceRequired) || 0;
  if (advanceRequired > 0 && input.amountMajor < advanceRequired) {
    throw new Error(
      `Minimum advance required is ${request.advanceRequired}`,
    );
  }

  if (request.expiresAt && new Date(request.expiresAt) < new Date()) {
    await db
      .update(bedBlockingRequestsTable)
      .set({
        status: "EXPIRED",
        cancelledReason:
          "Auto-expired: advance not collected within timeout period",
      })
      .where(eq(bedBlockingRequestsTable.id, input.bedBlockingRequestId));
    throw new Error(
      "Bed blocking request has expired. Please create a new one.",
    );
  }

  const depositNumber = await generateDepositNumber(
    input.branchId ?? undefined,
  );
  const [deposit] = await db
    .insert(ipdAdvanceDepositsTable)
    .values({
      depositNumber,
      patientId: request.patientId,
      bedBlockingId: input.bedBlockingRequestId,
      depositType: "pre_admission",
      amount: String(input.amountMajor),
      paymentMode: input.paymentMode,
      paymentReference: input.paymentReference || null,
      createdBy: input.cashierId || null,
    })
    .returning();

  const receiptNumber = await generateReceiptNumber(
    input.branchId ?? undefined,
  );
  const [receipt] = await db
    .insert(paymentReceiptsTable)
    .values({
      receiptNumber,
      billId: null,
      patientId: request.patientId,
      paymentMode: input.paymentMode,
      amount: String(input.amountMajor),
      paymentReference: input.paymentReference || null,
      isAdvancePayment: true,
      advanceDepositId: deposit.id,
      cashierId: input.cashierId || null,
      branchId: input.branchId || null,
      notes: `Pre-admission advance for bed blocking #${input.bedBlockingRequestId}`,
    })
    .returning();

  await db
    .update(ipdAdvanceDepositsTable)
    .set({ receiptId: receipt.id })
    .where(eq(ipdAdvanceDepositsTable.id, deposit.id));

  await db
    .update(bedBlockingRequestsTable)
    .set({
      advanceCollected: String(input.amountMajor),
      status: "BED_BLOCKED",
    })
    .where(eq(bedBlockingRequestsTable.id, input.bedBlockingRequestId));

  await db
    .update(bedsTable)
    .set({
      status: "reserved",
      patientId: request.patientId,
    })
    .where(eq(bedsTable.id, request.bedId));

  emitAdvanceDepositReceived({
    orgId: input.orgId,
    deposit: {
      id: deposit.id,
      deposit_number: deposit.depositNumber,
      deposit_type: deposit.depositType,
      patient_id: deposit.patientId,
      admission_id: deposit.admissionId,
      bed_blocking_id: deposit.bedBlockingId,
      amount: deposit.amount,
      payment_mode: deposit.paymentMode,
      payment_reference: deposit.paymentReference,
      created_at: deposit.createdAt,
    },
    receipt: { id: receipt.id, receipt_number: receiptNumber },
    branchId: input.branchId ?? null,
    depositBalanceAfter: null,
  });

  return {
    deposit: { ...deposit, receiptId: receipt.id },
    receiptId: receipt.id,
    receiptNumber,
  };
}
