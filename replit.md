# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Hospital Information Management System (HIMS) with OPD and IPD modules, digital prescriptions, lab reports, appointments, and settings.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **Frontend**: React 19 + Vite, wouter routing, TanStack React Query, Recharts, shadcn/ui, Tailwind CSS
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Architecture

- `artifacts/hims` - React frontend (HIMS web app, previewPath: "/")
- `artifacts/api-server` - Express API server (port 8080, previewPath: n/a)
- `lib/api-spec` - OpenAPI spec + codegen config
- `lib/api-client-react` - Generated React Query hooks and Zod schemas
- `lib/db` - Drizzle ORM schema and database connection

## Frontend Pages

- **Dashboard** (`/`) - Stats cards, OPD trends chart, department breakdown, recent activity, live queue status
- **Patients** (`/patients`) - Patient list with search, add patient dialog
- **Patient Detail** (`/patients/:id`) - Patient overview with vitals, timeline, prescriptions, lab reports
- **OPD Queue** (`/opd`) - Queue management with waiting/active/appointments tabs, consultation workspace
- **Consultation** (`/opd/consultation/:queueId`) - Full consultation page with 11 tabs: Overview, Visits, Vitals, Lab Investigation, Medication (digital/manual prescriptions with Save & Print), Procedures/Operations, Charges & Billing (generate & print bills), Payments, Virtual Consultations, Treatment History, Timeline
- **Visit History** (`/opd/visits`) - All OPD visit records
- **Prescriptions** (`/opd/prescriptions`) - Digital prescription management
- **Pathology** (`/pathology`) - Pathology test catalog (20 tests), reports management with status tracking
- **Radiology** (`/radiology`) - Radiology test catalog (20 tests), reports management with status tracking
- **IPD Module** (`/ipd`) - Bed management grid, admissions list, admit/discharge
- **Appointments** (`/appointments`) - Schedule, complete, cancel appointments
- **Lab Reports** (`/lab-reports`) - Lab report list with status badges
- **Doctors** (`/doctors`) - Doctor directory
- **Settings** (`/settings`) - Hospital info, schedule, notifications, display preferences (4 tabs)

## Prescription System

- Digital and manual prescription types
- Medication table: category, name, dosage, frequency, duration, route, instructions
- Pathology and radiology test ordering (checkboxes from test catalogs)
- Notification roles: Admin, Accountant, Doctor, Pharmacist, Pathologist, Radiologist, Receptionist, Nurse
- Header/footer notes, diagnosis, surgery recommendations
- Save & Print with formatted print layout (XSS-safe HTML escaping)
- Creating a prescription with pathology/radiology tests auto-creates lab_reports entries

## Billing System

- Bills table with auto-generated bill numbers (BILL-00001)
- Bill items stored as JSONB (description, category, quantity, unitPrice, amount)
- Payment status tracking (pending, partial, paid)
- Generate & Print Bill from consultation charges tab
- Print-friendly invoice layout

## Database Schema

14 tables: patients, departments, doctors, opd_queue, opd_visits, prescriptions, lab_reports, wards, beds, ipd_admissions, appointments, vitals, settings, activity_log, pathology_tests, radiology_tests, bills

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

## Design

Swiss minimalist design with pastel color palette (blue, green, lemon, pink). Clean sidebar navigation with grouped OPD and IPD sub-items.

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
