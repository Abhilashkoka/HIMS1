# Overview

This project is a pnpm monorepo for a Hospital Information Management System (HIMS) written in TypeScript. It integrates comprehensive modules for Outpatient (OPD) and Inpatient (IPD) departments, digital prescriptions, lab/radiology reporting, appointment management, and extensive administrative functionalities. The system's primary goal is to streamline hospital operations, enhance patient care through automation, and provide AI-driven clinical assistance for diagnosis suggestions, summarization, drug interaction checks, and semantic search of patient data.

# User Preferences

I prefer detailed explanations.
I want iterative development.
Ask before making major changes.

# System Architecture

## Core Technologies
- **Monorepo**: pnpm workspaces
- **Backend**: Node.js (Express 5) for HIMS API, Python (FastAPI) for AI microservices
- **Frontend**: React 19 + Vite, wouter, TanStack React Query, Recharts, shadcn/ui, Tailwind CSS
- **Database**: PostgreSQL with Drizzle ORM and `pgvector`
- **TypeScript**: Version 5.9
- **Validation**: Zod (Node.js), Pydantic (Python)
- **API Codegen**: Orval for React Query hooks and Zod schemas

## Hybrid Architecture Components
The system utilizes a hybrid architecture consisting of a React frontend, an Express API backend, and a Python FastAPI service dedicated to LLM inference and clinical AI. API consistency is maintained through a centralized OpenAPI specification and a generated React client, with AI requests proxied from Express to FastAPI.

## UI/UX and Design
The frontend features a Swiss minimalist design, employing a pastel color palette and clear sidebar navigation. A mobile Progressive Web App (PWA) is available for offline capabilities and mobile-optimized user experiences.

## Key Feature Specifications
- **Comprehensive Modules**: Includes Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, HR, Inventory, Pharmacy, and Settings.
- **Prescription System**: Supports digital and manual prescriptions with integrated test ordering.
- **Billing System**: Features auto-generated bills, payment tracking, invoice generation, a central payment engine, OPD billing queue, concession workflows, and comprehensive financial reports.
- **Government ID & Case System**: Integrates and validates `aadhaarNumber` and `abhaId`, including ABHA ID generation.
- **Pathology LIS**: Provides age/gender-adjusted reference ranges, delta checks, two-level authorization, QC Log, Critical Value Alerts, and PDF report generation.
- **Inventory Management**: Manages item masters, vendors, indents, purchase orders, stock ledger, transfers, issuance, returns, expiry tracking, and narcotic/controlled substance registers.
- **IPD Management**: Includes bed management (hierarchical organization) and advance deposit management with full lifecycle tracking.
- **Authentication & Authorization**: JWT-based authentication with a 22-role RBAC system (including fleet_manager, fleet_dispatcher, driver, radiology_admin, radiology_technician), branch scoping, and server-side session management.
- **Administration / Master Setup**: Dedicated `/admin` page for Organization Profile, Branch Management, User Management, and Department Master.
- **Pharmacy Module**: Encompasses drug database, interaction/allergy checking, rack location, dispensing workflow, OTC sales, billing, inventory, and specialized modules like Unit Dose Dispensing (UDD), Multidose Vial Tracking, Medication Reconciliation, Formulary Committee, Pharmacovigilance, Buffer Stock, IV Admixture, LASA/High-Alert Drug Management, ADE/Medication Error Reporting, and ABDM/e-Prescription Integration.
- **Patient Insurance & TPA Management**: Handles patient insurance registration, policy verification, pre-authorization management, cashless billing, claim submission, accounts receivable, and TPA reports/analytics.
- **Fraud Detection & Audit Controls**: Automated fraud detection, manual reporting, alert investigation workflow, immutable audit trails, and bill amendment controls.
- **Emergency Drug & Crash Cart Management**: Manages inventory, daily checks, seal management, and compliance for crash carts.
- **Fleet & Ambulance Management (Stage 1-10)**: At `/fleet` with 14 tabs, 25 DB tables. Stage 1-3 (Foundation, Emergency Dispatch, Inter-Hospital Transfers): Dashboard, Vehicles, Drivers, Crew, Emergency Dispatch, Transfers, Config. Stage 4 (Patient Transport): Scheduled/non-emergency transport bookings with recurring series support (dialysis/chemotherapy), rate calculation, billing integration. Stage 5 (Mortuary Transport): Dead body vehicle management with clearance gate (hard block - all clearances required before dispatch: hospital clearance, no dues, police NOC for MLC, inter-state permits), embalming tracking. Stage 6 (Admin Fleet): Administrative vehicle bookings with approval workflow (dept_head/admin_manager), staff transport routes with shift-based scheduling, trip execution with odometer/expense tracking, cost center allocation. Stage 7 (Fuel Management): Fuel log entry with auto-calculated mileage, anomaly detection (>30% below expected mileage, fill without trip, multiple fills same day, sudden mileage drop), fuel dashboard with per-vehicle consumption analysis. Stage 8 (Maintenance): Preventive/breakdown/accident maintenance records, breakdown reporting with vehicle status auto-update, document compliance matrix (insurance/fitness/PUC/permit expiry tracking with color-coded alerts). Stage 9 (Billing): Rate master (flat_rate/per_km/base_plus_per_km/package models, patient categories, GST, after-hours surcharges), fleet invoices, rate calculator API. Stage 10 (Analytics): Emergency response KPIs, fleet utilization, driver performance, maintenance cost analysis, monthly fuel trends, GPS location tracking. RBAC ENFORCED: fleet_manager, fleet_dispatcher, driver roles with module-level permissions applied via requireWriteRole middleware on all 42 write routes (fleet, fleet_dispatch, fleet_admin, fleet_billing, fleet_maintenance, fleet_fuel, fleet_analytics). All GET routes allow any authenticated user; all POST/PUT routes require appropriate fleet role. Non-fleet roles (nurse, receptionist, etc.) get "Write access denied" on fleet write operations. All 25 tables: fleet_config, fleet_vehicles, fleet_drivers, fleet_crew_members, fleet_vehicle_equipment_checks, fleet_drug_kit_inventory, fleet_emergency_calls, fleet_call_status_timeline, fleet_pre_hospital_vitals, fleet_pre_hospital_interventions, fleet_transfer_requests, fleet_transfer_checklist_items, fleet_transport_bookings, fleet_recurring_booking_series, fleet_mortuary_transport, fleet_admin_bookings, fleet_staff_transport_routes, fleet_staff_transport_trips, fleet_fuel_logs, fleet_fuel_cards, fleet_maintenance_records, fleet_breakdown_reports, fleet_rate_master, fleet_invoices, fleet_vehicle_location_log. Backend: artifacts/api-server/src/routes/fleet.ts (60+ endpoints). Frontend: artifacts/hims/src/pages/Fleet.tsx + FleetExtended.tsx.
- **Blood Bank Management (Stage 1-9)**: At `/blood-bank` with 39 tabs, 33 DB tables. Full lifecycle from donor registration through transfusion, hemovigilance, and regulatory compliance.
- **Radiology Management (Stage 1-10)**: At `/radiology` with 24 tabs, 26 DB tables. Stage 1 (Master Setup): 10 tabs, 11 DB tables. Stage 2 (Walk-in Registration): 3 tabs, 3 DB tables. Stage 3 (Order Management): Order Queue + Create Order, 1 DB table (radiology_orders). Stage 4 (Scheduling): Slot Scheduling + Appointments, 2 DB tables (radiology_slots, radiology_appointments). Stage 5 (Check-in & Safety Screening): Check-in tab, 1 DB table (radiology_checkins). Stage 6 (Image Acquisition): Acquisition tab with technologist worklist, radiation dose recording (kVp/mA/CTDIvol/DLP/DAP/effective dose), contrast administration tracking, image quality assessment (optimal/acceptable/suboptimal/repeat), 1 DB table (radiology_acquisitions). Stage 7 (Radiologist Reporting): Reporting tab with radiologist worklist (urgency-prioritized), report editor (technique/comparison/findings/impression/recommendations), template application, abnormal/critical classification, critical finding notifications with escalation workflow (patient call -> doctor call -> in-charge -> dept head), immutable finalization, amendment workflow (new version), amendment history. 3 DB tables (radiology_reports, radiology_report_amendments, radiology_critical_notifications). Stage 8 (Report Delivery): Delivery tab with multi-channel dispatch (WhatsApp/SMS/email/portal), print tracking with duplicate marking, CD/DVD burn status, counter collection with collector identity verification, portal link with expiry and view tracking, doctor delivery (email/WhatsApp), access audit log. 2 DB tables (radiology_report_deliveries, radiology_report_access_log). Stage 9 (IPD Workflows): IPD Workflows tab with portable study requests (full transport tracking pipeline: requested -> assigned -> in_transit -> at_bedside -> imaging -> completed), ICU standing orders (daily/alternate_day/weekly/twice_daily/custom frequency, execution tracking with next-due calculation, deactivation). 2 DB tables (radiology_portable_requests, radiology_icu_standing_orders). Backend: `radiology.ts`. Sidebar: Radiation icon. Stage 10 (Quality, Reports & Analytics): Billing tab (billing gate check, walk-in payment, corporate charge, TPA claim) + Analytics tab (Walk-in KPIs, Daily Register, Walk-in Revenue, Referrer Analytics, Corporate Health Checkup, Delivery Status, Self-Referral Audit, Modality Utilization). 1 DB table (radiology_order_bills).

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio