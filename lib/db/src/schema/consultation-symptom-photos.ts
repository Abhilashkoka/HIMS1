import {
  pgTable,
  serial,
  integer,
  bigint,
  varchar,
  text,
  boolean,
  jsonb,
  timestamp,
  index,
} from "drizzle-orm/pg-core";

/**
 * Pre-consultation symptom photos.
 *
 * Captured before a doctor sees the patient — by an OPD nurse on a clinic
 * mobile device (`source = 'opd_nurse'`, linked to an `opd_visits` row) or by
 * the patient on their own phone during a Virtual Consultation
 * (`source = 'vc_patient'`, linked to a `vc_consultations` row). The raw image
 * bytes live in object storage (App Storage / GCS) under `object_key`; only the
 * key + metadata + AI findings are persisted here.
 *
 * Each photo is optionally analyzed by the vision-capable LLM (routing resolved
 * via `ai_task_routes`/`resolveModelForTask`). Analysis runs automatically on
 * upload and can be re-run manually. `included_in_soap` controls whether the
 * doctor has chosen to surface the photo (and its AI findings) inside the SOAP
 * note — nothing is shown in the clinical record until the doctor opts in.
 *
 * Org + branch scoped per the project's branch-isolation convention.
 */
export const consultationSymptomPhotosTable = pgTable(
  "consultation_symptom_photos",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull(),
    /** Matches the parent visit/consultation branch; may be NULL for branchless visits. */
    branchId: integer("branch_id"),
    /** 'opd_nurse' | 'vc_patient'. */
    source: varchar("source", { length: 24 }).notNull(),
    /** OPD path: the opd_visits row this photo belongs to. */
    visitId: integer("visit_id"),
    /** VC path: the vc_consultations row this photo belongs to. */
    vcConsultationId: integer("vc_consultation_id"),
    patientId: integer("patient_id"),
    /** In-bucket object key for the stored image bytes. */
    objectKey: varchar("object_key", { length: 512 }).notNull(),
    contentType: varchar("content_type", { length: 128 }),
    fileSize: bigint("file_size", { mode: "number" }),
    /** Optional anatomical site / label entered at capture time. */
    bodySite: varchar("body_site", { length: 128 }),
    caption: varchar("caption", { length: 512 }),
    /** Doctor opt-in: surface this photo + findings inside the SOAP note. */
    includedInSoap: boolean("included_in_soap").notNull().default(false),
    /** pending | analyzing | done | error | unavailable. */
    aiStatus: varchar("ai_status", { length: 24 }).notNull().default("pending"),
    /** Structured AI vision result (findings/overall_impression/etc.). */
    aiFindings: jsonb("ai_findings"),
    /** Concrete provider/model that produced `ai_findings`. */
    aiModel: varchar("ai_model", { length: 128 }),
    aiError: text("ai_error"),
    aiAnalyzedAt: timestamp("ai_analyzed_at", { withTimezone: true }),
    uploadedBy: integer("uploaded_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byVisit: index("consultation_symptom_photos_visit_idx").on(t.visitId),
    byVc: index("consultation_symptom_photos_vc_idx").on(t.vcConsultationId),
    byOrgBranch: index("consultation_symptom_photos_org_branch_idx").on(t.orgId, t.branchId),
  }),
);

export type ConsultationSymptomPhoto = typeof consultationSymptomPhotosTable.$inferSelect;
export type NewConsultationSymptomPhoto = typeof consultationSymptomPhotosTable.$inferInsert;
