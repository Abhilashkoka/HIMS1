"""Generate the HIMS Modules & Modular-Install Analysis Word document."""

from docx import Document
from docx.shared import Pt, RGBColor, Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_ALIGN_VERTICAL
from docx.oxml.ns import qn
from docx.oxml import OxmlElement


OUT = "docs/exports/HIMS-Modules-and-Modular-Install-Analysis.docx"

doc = Document()

# ----- Styles -----
styles = doc.styles
normal = styles["Normal"]
normal.font.name = "Calibri"
normal.font.size = Pt(11)

for h, sz in [("Heading 1", 18), ("Heading 2", 14), ("Heading 3", 12)]:
    s = styles[h]
    s.font.name = "Calibri"
    s.font.size = Pt(sz)
    s.font.color.rgb = RGBColor(0x1F, 0x2A, 0x44)


def shade(cell, hex_color):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_color)
    tc_pr.append(shd)


def add_para(text, bold=False, italic=False, size=11):
    p = doc.add_paragraph()
    r = p.add_run(text)
    r.bold = bold
    r.italic = italic
    r.font.size = Pt(size)
    return p


def add_bullet(text):
    doc.add_paragraph(text, style="List Bullet")


def add_table(headers, rows, col_widths=None, header_fill="1F2A44"):
    t = doc.add_table(rows=1, cols=len(headers))
    t.style = "Light Grid Accent 1"
    hdr_cells = t.rows[0].cells
    for i, h in enumerate(headers):
        hdr_cells[i].text = ""
        p = hdr_cells[i].paragraphs[0]
        r = p.add_run(h)
        r.bold = True
        r.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
        r.font.size = Pt(10)
        shade(hdr_cells[i], header_fill)
    for row in rows:
        cells = t.add_row().cells
        for i, val in enumerate(row):
            cells[i].text = ""
            p = cells[i].paragraphs[0]
            r = p.add_run(str(val))
            r.font.size = Pt(10)
    if col_widths:
        for i, w in enumerate(col_widths):
            for cell in t.columns[i].cells:
                cell.width = Inches(w)
    return t


# =====================================================================
# TITLE
# =====================================================================
title = doc.add_paragraph()
title.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = title.add_run("HIMS — Module Map & Modular-Install Analysis")
r.bold = True
r.font.size = Pt(22)
r.font.color.rgb = RGBColor(0x1F, 0x2A, 0x44)

sub = doc.add_paragraph()
sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
sr = sub.add_run("Information document — for decision-making only. No code, schema, or task changes proposed.")
sr.italic = True
sr.font.size = Pt(11)
sr.font.color.rgb = RGBColor(0x55, 0x55, 0x55)

meta = doc.add_paragraph()
meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
meta.add_run("Prepared: April 2026  •  Scope: artifacts/hims, artifacts/api-server, lib/db, supporting Python services").font.size = Pt(9)

doc.add_paragraph()

# =====================================================================
# 1. EXECUTIVE SUMMARY
# =====================================================================
doc.add_heading("1. Executive Summary", level=1)
add_para(
    "This document answers two questions about the HIMS (MedCore) codebase:"
)
add_bullet("Which functional modules exist, and how does data flow between them?")
add_bullet("Is it possible to install only a subset of modules instead of the whole HIMS — and if so, how, with what effort, and at what cost?")

add_para("Headline findings:", bold=True)
add_bullet(
    "The system is large and well-segmented at the FILE level (98 frontend pages, "
    "97 API route files, 33 database schema files split across logical domains), but it is "
    "MONOLITHIC at the BUILD level — the React app is one bundle, and the API server "
    "registers all 97 route files unconditionally at startup."
)
add_bullet(
    "An RBAC-based 'soft' module gate already exists. Switching off a module today hides it "
    "from a user (sidebar + API access), but the module's code still ships in every install "
    "and its database tables still exist."
)
add_bullet(
    "True per-module install — where a hospital that only buys 'OPD + Pharmacy + Billing' "
    "never receives the IPD/Blood-Bank/Fleet code or tables — is achievable but requires "
    "deliberate work in three layers (build, server, schema). Three viable options of "
    "increasing ambition are described in §6."
)
add_bullet(
    "A small foundation tier (Auth, Patients, Doctors, Departments, Branches, RBAC, Settings, "
    "Billing) is non-removable. Everything else can be made optional with the right plumbing."
)

# =====================================================================
# 2. MODULE INVENTORY
# =====================================================================
doc.add_heading("2. Module Inventory", level=1)
add_para(
    "The codebase contains 13 major functional modules plus a foundation layer. "
    "Each row below summarises which frontend pages, API routes, DB schemas, and backend "
    "services constitute that module."
)

modules = [
    ("Foundation",
     "Auth, Branches/Org Hierarchy, Doctors, Departments, Patients (master), RBAC, Settings, Branding",
     "auth.ts, departments.ts, doctors.ts, patients.ts, rbac.ts, admin.ts, settings.ts, branding.ts",
     "auth, departments, doctors, patients, rbac, settings, branding",
     "REQUIRED — every other module depends on it"),
    ("OPD",
     "OPDModule, OPDConsultation, OPDAppointments, OpdQueue, OPDVisits, OPDInvestigations, OPDMedicalRecords, OPDDischarge, OPDGrievance, OPDCDSS, OPDConsent, OPDNurseAssessment, OPDPharmacy, OPDPrescriptionAI, OPDProcedures, Consultation, Prescriptions, Appointments",
     "opd-visits, opd-queue, opd-appointments, appointments, opd-consent, opd-grievance, opd-cdss, opd-soap-mlc, opd-procedures, opd-prescription-ai, prescriptions, opd-patients",
     "opd-visits, opd-queue, appointments, cases, prescriptions",
     "Heavy → Billing, Pharmacy, Pathology, Radiology"),
    ("IPD",
     "IpdModule, IpdPatient, IpdAdvanceDeposits, OperationTheater (under IPD), UDD/MAR pages",
     "ipd, operation-theater, ipd-advance-deposits",
     "ipd, operation-theater, ipd-advance-deposits, udd",
     "Heavy → Pharmacy (UDD/MAR), Billing (deposits/discharge), Finance"),
    ("Pharmacy",
     "Pharmacy, PharmacyBilling, PharmacyInventory, PharmacyAbdm, PharmacyADE, PharmacyFormulary, PharmacyHighAlert, PharmacyLasa, PharmacyCompounding, PharmacyCounselling, PharmacyCrashCart, PharmacyVialTracking, PharmacyBuffer, PharmacyReports, PharmacyReturns, PharmacyPvgi, PharmacyBranches, MobilePharmacy, DispensingCounter, OtcSales",
     "pharmacy, pharmacy-billing, pharmacy-inventory, pharmacy-abdm, pharmacy-ade, pharmacy-compounding, pharmacy-counselling, pharmacy-crash-cart, pharmacy-formulary, pharmacy-high-alert, pharmacy-integrations, pharmacy-lasa, pharmacy-med-recon, pharmacy-pvgi, pharmacy-reports, pharmacy-returns, pharmacy-udd, pharmacy-vial-tracking, pharmacy-branches",
     "med-reconciliation, udd (shared with IPD)",
     "Heavy → Inventory, OPD/IPD prescriptions, Billing"),
    ("Pathology / Lab",
     "Pathology",
     "pathology, lab-reports",
     "pathology, lab-reports",
     "Light core; depends on OPD/IPD orders + Billing"),
    ("Radiology",
     "Radiology",
     "radiology",
     "(uses pathology + lab-reports)",
     "Light core; mirrors Pathology"),
    ("Billing",
     "Billing, BillAmendments, AccountsReceivable",
     "billing, billing-engine, billing-config, accounts-receivable",
     "billing, billing-engine, billing-config",
     "REVENUE SINK — every clinical module posts here"),
    ("Finance",
     "Finance, FinancialReports, BudgetControl",
     "finance, financial-reports, budget",
     "(uses billing-engine + own ledger tables)",
     "Heavy ← Billing, Inventory (GRN→Invoice), TPA"),
    ("Inventory",
     "Inventory, vendor-portal pages",
     "inventory, inventory-ai, vendor-portal (separate auth)",
     "inventory",
     "Self-contained core; serves Pharmacy + IPD; calls Finance for invoice draft"),
    ("Insurance / TPA / Cashless",
     "PatientInsurance, TpaInsurance, PreAuth, ClaimSubmission, CashlessBilling",
     "patient-insurance, preauth, claim-submission, cashless-billing, tpa-insurance",
     "preauth, cashless-billing",
     "Heavy → Billing, IPD discharge, Finance"),
    ("Government Schemes",
     "GovernmentSchemes",
     "government-schemes",
     "government-schemes",
     "Per-patient txns require Patients + IPD"),
    ("Blood Bank",
     "BloodBank",
     "blood-bank",
     "(blood-bank tables; partly in inventory cluster)",
     "Mostly self-contained"),
    ("Fleet / Ambulance",
     "Fleet, FleetExtended",
     "fleet",
     "(fleet tables)",
     "Self-contained"),
    ("HR & Duty Roster",
     "HumanResources, DutyRoster, duty-roster/* pages",
     "hr, roster, roster-analytics, roster-attendance",
     "hr",
     "Self-contained; cross-cuts staff identity"),
    ("AI Hub",
     "OPDPrescriptionAI, AI panels embedded in clinical pages",
     "ai-hub, ai, opd-prescription-ai, inventory-ai",
     "(no own schema; uses model-outputs/embeddings)",
     "Cross-cutting layer; calls Python services"),
    ("ABDM / FHIR Interoperability",
     "PharmacyAbdm, ABHA flows in Patients/Consultation",
     "abdm-hip, abha, fhir, pharmacy-abdm",
     "(uses patients + consent ledger)",
     "Heavy → Patients, OPD/IPD clinical artefacts"),
    ("Dashboard & Reporting",
     "Dashboard, DashboardManagement, FinancialReports, FraudDashboard",
     "dashboard, dashboard-mgmt, financial-reports, fraud-audit",
     "fraud-audit, report-schedules",
     "Cross-cutting reader of every module"),
    ("Webhooks & Public API",
     "admin/WebhookSubscriptions, admin/WebhookSubscriptionDetail, admin/CancellationMappings",
     "public-api",
     "webhook-default-views (+ webhook_saved_views, shared_view_events)",
     "Cross-cutting subscriber to domain events from every module"),
    ("Referral Management",
     "ReferralManagement",
     "referral",
     "(referral tables in patients cluster)",
     "Light; bridges OPD/IPD ↔ external providers"),
    ("Audit & Activity Trail",
     "AuditTrail",
     "(audit logging via middleware in every route)",
     "activity-log",
     "Cross-cutting"),
]

t = add_table(
    ["Module", "Frontend pages (representative)", "API routes (representative)", "DB schema files", "Coupling"],
    modules,
    col_widths=[1.0, 1.7, 1.7, 1.0, 1.1],
)

doc.add_paragraph()
add_para(
    "Note: 'Foundation' is not optional. Every other module imports auth, branch-scope, RBAC "
    "permission middleware, and at minimum the patients table.",
    italic=True, size=10,
)

# =====================================================================
# 3. INTER-MODULE DATA FLOW
# =====================================================================
doc.add_heading("3. Inter-Module Data Flow", level=1)
add_para(
    "Modules link to each other through three mechanisms: "
    "(a) direct function imports between route files, "
    "(b) cross-schema foreign keys at the database level, and "
    "(c) domain events emitted on the public-api event bus."
)

doc.add_heading("3.1 Direct cross-route function calls", level=2)
add_bullet("inventory.ts → finance.ts — `createDraftInvoiceFromGrns` (procurement → AP)")
add_bullet("ipd.ts → ipd-advance-deposits.ts — `checkBillingClearanceForDischarge` (gates discharge on financial clearance)")
add_bullet("appointments.ts & lab-reports.ts → health-checkup-billing.ts — `updateCheckupServiceByOrder`")
add_bullet("Every route → services/public-api/domain-events.ts — emits typed events (`emitVisitCreated`, `emitBillingPosted`, `emitPatientCreated`, `emitLabResultFinalised`, etc.)")
add_bullet("ABDM routes → services/abdm/* — gateway calls, consent-ledger writes, FHIR bundle building")
add_bullet("ai-hub.ts → services/aiHub.ts — fan-out to Python ML/Vision services")
add_bullet("Every route → middleware/require-permission + lib/branch-scope (RBAC + multi-tenancy)")

doc.add_heading("3.2 Cross-schema foreign keys (selected critical edges)", level=2)
add_table(
    ["From schema (table)", "→ To schema (table)", "Meaning"],
    [
        ("operation-theater (ot_cases)", "patients, doctors, cases, auth_branches", "OT case binds a patient + surgeon in a branch"),
        ("ipd-advance-deposits", "ipd (admissions), billing-engine (payment_receipts)", "Deposit ledger ties IPD admission to billing receipt"),
        ("fraud-audit", "cashless-billing (insurance_bills), preauth, ipd (admissions)", "Fraud rules read across TPA + IPD"),
        ("inventory (indents/issues)", "patients, departments", "Patient-specific consumables"),
        ("government-schemes (txn tables)", "ipd (admissions), patients", "Scheme transactions per admission"),
        ("prescriptions", "patients, doctors, opd-visits", "Prescription belongs to a visit"),
        ("billing (bill_items)", "patients, opd-visits / ipd (admissions), billing-engine", "Every clinical event posts here"),
        ("public-api (api_keys, webhook_subscriptions)", "auth (org/user)", "API keys scoped to org"),
        ("activity-log", "auth_users (any tenant table)", "Audit envelope on all writes"),
    ],
    col_widths=[1.7, 1.7, 2.6],
)

doc.add_heading("3.3 End-to-end workflow chains (which modules cannot be removed without breaking which)", level=2)

add_para("Workflow A — Outpatient visit to revenue:", bold=True)
add_para(
    "Appointment (Appointments) → OPD Queue (OPD) → Consultation (OPD) → "
    "Prescription (OPD) → Pharmacy dispense (Pharmacy) → Lab/Radiology orders "
    "(Pathology/Radiology) → Bill items posted (Billing) → GL post + AR (Finance)."
)

add_para("Workflow B — Inpatient admission to discharge:", bold=True)
add_para(
    "Admission (IPD) → Bed allocation (IPD) → Advance deposits (IPD/Billing) → "
    "Daily charges + UDD/MAR (IPD + Pharmacy) → Investigations (Pathology/Radiology) → "
    "OT (IPD/OT) → Discharge clearance (IPD calls Billing) → Final bill (Billing) → GL post (Finance)."
)

add_para("Workflow C — Procurement to payment:", bold=True)
add_para(
    "Indent (Inventory) → PO (Inventory) → Vendor delivery + GRN (Inventory + Vendor Portal) → "
    "Auto-draft Purchase Invoice (Inventory → Finance) → 3-way match (Finance) → "
    "Vendor Payment (Finance) → GL post (Finance)."
)

add_para("Workflow D — Cashless / Insurance:", bold=True)
add_para(
    "Patient insurance link (Insurance) → Pre-auth request (PreAuth) → "
    "Cashless bill (Cashless Billing) → Claim submission (Claim Submission) → "
    "Settlement → GL post (Finance) + Fraud rules (Fraud Audit)."
)

add_para("Workflow E — ABDM consent + FHIR push:", bold=True)
add_para(
    "ABHA link (Patients/ABDM) → Consent artefact (ABDM ledger) → "
    "Inbound HI Request (ABDM HIP webhook) → Bundle build (FHIR + clinical data from OPD/IPD/Pharmacy/Lab) → "
    "Encrypted push (HIU)."
)

add_para("Workflow F — Domain event → external webhook:", bold=True)
add_para(
    "Any domain emit (e.g. emitVisitCreated from OPD) → public-api fan-out → "
    "Webhook subscription matching (Webhooks) → external partner POST + retries."
)

# =====================================================================
# 4. DEPENDENCY TIERS
# =====================================================================
doc.add_heading("4. Dependency Tiers (what removes break what)", level=1)
add_table(
    ["Tier", "Modules", "Removability"],
    [
        ("0 — Foundation",
         "Auth, RBAC, Branches/Org Hierarchy, Departments, Doctors, Patients (master), Settings, Branding",
         "NOT removable — every other module imports these"),
        ("1 — Core Transactional",
         "OPD, IPD, Billing",
         "Removing any one breaks most clinical and financial workflows. Treat as a 'core bundle'."),
        ("2 — Clinical Support",
         "Pharmacy, Pathology, Radiology, Inventory",
         "Each can be omitted at install if the hospital does not run that service. Inventory becomes optional only if Pharmacy is also omitted (Pharmacy stocks come from Inventory)."),
        ("3 — Specialty / Optional",
         "Blood Bank, Fleet, HR, Duty Roster, Operation Theater (sub-module of IPD), Government Schemes",
         "Fully optional per hospital. Self-contained except for staff-identity links (HR)."),
        ("4 — Financial / Compliance Add-ons",
         "Finance (full ledger), TPA/Insurance/Cashless, Pre-Auth, Claim Submission, Budget Control, Accounts Receivable, Fraud Audit",
         "Optional but interlinked. If Finance is omitted, Inventory's auto-draft-invoice and IPD's discharge-clearance must be neutralised."),
        ("5 — Cross-cutting Layers",
         "AI Hub, ABDM/FHIR, Dashboard Mgmt, Webhooks/Public API, Audit Trail, Reporting",
         "Optional add-ons. Each can be turned off individually with low blast radius."),
    ],
    col_widths=[1.3, 3.0, 2.7],
)

# =====================================================================
# 5. CURRENT MODULARITY STATE
# =====================================================================
doc.add_heading("5. What modularity exists today", level=1)
add_table(
    ["Layer", "Mechanism today", "What it actually achieves"],
    [
        ("RBAC permission gate",
         "rbac_modules.is_active flag in DB; requireRbac middleware on every route; sidebar filters by hasPermission(moduleKey)",
         "Hides a module from a user / blocks API calls. Does NOT remove code or tables."),
        ("RBAC manifest auto-registration",
         "artifacts/api-server/src/rbac/manifests/* + auto-register.ts",
         "Permissions seeded automatically at boot. Hook point exists for module-level gating."),
        ("API route mounting",
         "routes/index.ts: ~95 router.use(...) calls, all unconditional",
         "All routes always live. No per-install subset."),
        ("Frontend route registration",
         "App.tsx: static <Route> elements, all pages statically imported",
         "All pages always in bundle. No code-splitting per module."),
        ("Sidebar navigation",
         "Hard-coded array in Sidebar.tsx, filtered by RBAC at runtime",
         "Can hide a module entry; cannot prevent user typing the URL."),
        ("Settings table",
         "app_settings — currently org branding only",
         "Could host module-enabled flags; not used that way today."),
        ("DB schema",
         "33 schema files, all imported by lib/db/src/schema/index.ts; drizzle migrations apply ALL tables",
         "Every install creates every table whether the module is used or not."),
        ("Build / bundle",
         "Single Vite client bundle (~all pages), single esbuild server bundle",
         "No tree-shaken module subsets exist."),
        ("Python AI services",
         "Already separate processes (ai-service, ml-service, vision-service, optimizer)",
         "These ARE physically separable today and can be omitted by simply not running their workflow."),
    ],
    col_widths=[1.7, 2.7, 2.6],
)

add_para(
    "Bottom line on the current state: there IS a working module concept, but it is "
    "USER-LEVEL (RBAC), not INSTALL-LEVEL. A hospital that pays only for OPD still receives "
    "all the IPD / Pharmacy / Blood-Bank / Fleet code on disk and all those tables in the database.",
    italic=True,
)

# =====================================================================
# 6. OPTIONS FOR MODULAR INSTALL
# =====================================================================
doc.add_heading("6. Options to enable per-module installation", level=1)
add_para(
    "Three viable options of increasing ambition. Each builds on the previous one. "
    "Effort is qualitative (Days/Weeks/Months) and assumes one engineer working full-time."
)

# ---- OPTION A ----
doc.add_heading("Option A — 'Soft-disable at runtime' (lightest)", level=2)
add_para("What it is:", bold=True)
add_para(
    "Use the existing RBAC module-active flag as a tenant-level switch. "
    "Add an enabled_modules JSON column on the org/branch record (or app_settings). "
    "Sidebar, routes, and read endpoints all consult it; disabled modules return 404 / hidden."
)
add_para("Effort:", bold=True)
add_para("~1–2 weeks. No build changes, no schema removals.")
add_para("What you gain:", bold=True)
add_bullet("A 'sales SKU' concept — one binary, many configurations.")
add_bullet("Per-tenant module enablement (multi-tenant SaaS pattern).")
add_bullet("Easy to flip a module on/off for a customer mid-contract.")
add_para("What you do NOT gain:", bold=True)
add_bullet("Smaller install footprint — full code still ships.")
add_bullet("Smaller database — every table still exists per tenant.")
add_bullet("Reduced attack surface — disabled routes still load in memory.")

# ---- OPTION B ----
doc.add_heading("Option B — 'Code-split + conditional mount' (medium)", level=2)
add_para("What it is:", bold=True)
add_para(
    "Convert frontend pages to React.lazy() so each module ships as a separate JS chunk; the chunk is fetched only when the user navigates to it. "
    "On the server, wrap each router.use(...) in routes/index.ts in a conditional based on a build-time flag or env-driven module list. "
    "Build a small 'module registry' object that is the single source of truth for which modules to mount."
)
add_para("Effort:", bold=True)
add_para("~3–5 weeks. Mostly mechanical refactor; must add tests for the disabled path of cross-module callers (Inventory's call into Finance, IPD's call into Billing-clearance).")
add_para("What you gain:", bold=True)
add_bullet("Drastically faster initial page load — the user only downloads the modules they have access to.")
add_bullet("Can ship a 'small build' (env vars listing only the modules included) for clinics with limited compute.")
add_bullet("Disabled modules occupy zero memory in the API server.")
add_bullet("Foundation for true 'plugin' architecture later.")
add_para("What you do NOT gain:", bold=True)
add_bullet("Database is still one big schema — disabled modules' tables still exist (but stay empty).")
add_bullet("Cross-module callers (e.g. Inventory→Finance) need a clean 'graceful no-op' fallback, otherwise omitting Finance crashes Inventory's GRN flow.")

# ---- OPTION C ----
doc.add_heading("Option C — 'True modular packages + per-module schema' (heaviest)", level=2)
add_para("What it is:", bold=True)
add_para(
    "Promote each functional module to its own pnpm workspace package: lib/modules/opd, lib/modules/ipd, lib/modules/pharmacy, etc. "
    "Each module owns its own Drizzle schema files (with FK references to foundation tables only), its own API routes, its own React pages, and its own RBAC manifest. "
    "The api-server and the React app become thin shells that compose modules from a manifest. "
    "Migrations are run per-module so a customer who never installs Blood Bank never gets the blood_bank tables in their database."
)
add_para("Effort:", bold=True)
add_para("~3–6 months. This is a structural refactor and touches every cross-module import (~35 known hot edges). High value, high cost.")
add_para("What you gain:", bold=True)
add_bullet("True per-customer install — the binary, the schema, and the bundle all match the SKU purchased.")
add_bullet("Independent versioning — Pharmacy v3.2 can ship while Billing stays on v2.9.")
add_bullet("Clean architectural boundaries — no more accidental cross-module imports.")
add_bullet("Foundation for a plugin/marketplace model in the future (third-party modules).")
add_bullet("Smaller blast radius for security and compliance audits per module.")
add_para("What you take on:", bold=True)
add_bullet("Inter-module communication must move from direct imports to a defined contract layer (events, typed RPC, or a shared 'platform' SDK).")
add_bullet("Cross-schema foreign keys must be rethought — either dropped (keep referential integrity in app code) or formalised through a shared 'core schema' package.")
add_bullet("CI complexity grows — each module needs its own test matrix and migration smoke test.")
add_bullet("Operational complexity grows — deploy pipelines per SKU.")

# =====================================================================
# 7. RECOMMENDED PROCESS
# =====================================================================
doc.add_heading("7. Recommended decision process", level=1)
add_para(
    "Before committing to any of the three options above, walk through the following checklist. "
    "The right answer depends on the commercial model, not just the engineering."
)

steps = [
    ("Step 1 — Define the SKUs",
     "List the actual sales packages you intend to sell (e.g. 'Clinic Lite' = OPD + Pharmacy + Billing; 'Hospital Standard' = + IPD + Lab + Radiology + Inventory; 'Hospital Pro' = + TPA + Finance + ABDM). The number of distinct SKUs determines whether soft-disable is enough."),
    ("Step 2 — Test the SKUs against the dependency tiers in §4",
     "If every SKU includes Tier 0 + Tier 1 + at least Pharmacy/Lab, Option A is sufficient. If you need to ship a stripped 'OPD-only' build to thousands of small clinics with constrained compute, Option B starts to pay for itself. If you want third parties (or your own implementation partners) to write modules, Option C is the only one that scales."),
    ("Step 3 — Audit the cross-module hot edges",
     "There are roughly 35 hard cross-module imports in the API today (the most consequential are Inventory→Finance and IPD→Billing). For each, decide: (a) is the called function part of the FOUNDATION (move it to lib/shared), (b) should it become a domain event (publish/subscribe instead of direct call), or (c) is it a graceful no-op when the target module is absent?"),
    ("Step 4 — Decide the database story",
     "Two viable approaches: (i) one big schema with empty tables for disabled modules — simple, no migration changes; (ii) per-module migrations applied conditionally based on the SKU manifest — clean, but requires migration tooling work. Option A and B usually pick (i); Option C usually picks (ii)."),
    ("Step 5 — Pick a pilot module",
     "Whichever option is chosen, prove it on ONE module first. Recommended pilot: Blood Bank or Fleet — they are the most self-contained Tier 3 modules in §4 and the lowest-risk learning ground. Do NOT pick a Tier 1/2 module first."),
    ("Step 6 — Define the module manifest format",
     "A module manifest needs at minimum: id, displayName, RBAC permissions, route mount path, sidebar entry, schema files to include in migration, and a list of declared events (subscribed and emitted). This becomes the contract every future module follows."),
    ("Step 7 — Migrate the remaining modules in dependency order",
     "Tier 5 (cross-cutting) → Tier 3 (specialty) → Tier 4 (financial add-ons) → Tier 2 (clinical support) → Tier 1 (core). Do Tier 1 last, when the patterns are well-understood."),
]

for s, body in steps:
    add_para(s, bold=True)
    add_para(body)

# =====================================================================
# 8. AT-A-GLANCE COMPARISON
# =====================================================================
doc.add_heading("8. At-a-glance comparison of the three options", level=1)
add_table(
    ["Dimension", "Option A: Soft disable", "Option B: Code-split + conditional mount", "Option C: True modular packages"],
    [
        ("Effort", "1–2 weeks", "3–5 weeks", "3–6 months"),
        ("Smaller install size?", "No", "Yes (frontend bundle)", "Yes (everything)"),
        ("Smaller database?", "No", "No", "Yes"),
        ("Per-tenant SKU enforcement", "Yes (runtime)", "Yes (runtime + bundle)", "Yes (build + runtime + DB)"),
        ("Risk to existing flows", "Low", "Medium", "High"),
        ("Sets up a plugin marketplace?", "No", "Partially", "Yes"),
        ("Unblocks security audits per module?", "No", "Partially", "Yes"),
        ("When to choose", "You sell 2–3 SKUs and want a quick win.", "You sell many SKUs and load time matters.", "You want third-party / partner modules, or true per-customer install."),
    ],
    col_widths=[1.7, 1.7, 2.0, 2.1],
)

# =====================================================================
# 9. FILE-LEVEL APPENDIX
# =====================================================================
doc.add_heading("9. Appendix — Where to look in the codebase", level=1)
add_table(
    ["Concern", "Files to read"],
    [
        ("How routes are mounted today", "artifacts/api-server/src/app.ts, artifacts/api-server/src/routes/index.ts"),
        ("How the frontend declares pages", "artifacts/hims/src/App.tsx, artifacts/hims/src/components/layout/Sidebar.tsx"),
        ("RBAC module-active flag", "lib/db/src/schema/rbac.ts, artifacts/api-server/src/rbac/auto-register.ts, artifacts/api-server/src/rbac/manifests/*"),
        ("Cross-module hot edges (examples)", "artifacts/api-server/src/routes/inventory.ts (createDraftInvoiceFromGrns), artifacts/api-server/src/routes/ipd.ts (checkBillingClearanceForDischarge), artifacts/api-server/src/routes/lab-reports.ts (updateCheckupServiceByOrder)"),
        ("Domain event bus", "artifacts/api-server/src/services/public-api/domain-events.ts, services/public-api/webhooks.ts"),
        ("Branch isolation rules", "replit.md (section 'Branch Isolation (Mandatory)'), docs/branch-isolation-audit.md"),
        ("Drizzle schema index", "lib/db/src/schema/index.ts (every table is registered here)"),
        ("Build configuration", "artifacts/hims/vite.config.ts, artifacts/api-server/build.mjs, pnpm-workspace.yaml"),
        ("Python AI services (already separable)", "artifacts/ai-service/, artifacts/ml-service/, artifacts/vision-service/, artifacts/optimizer/"),
    ],
    col_widths=[2.0, 5.5],
)

# Save
import os
os.makedirs(os.path.dirname(OUT), exist_ok=True)
doc.save(OUT)
print(f"Wrote {OUT}")
