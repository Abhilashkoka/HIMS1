# Overview

This project is a pnpm workspace monorepo implementing a comprehensive Hospital Information Management System (HIMS) using TypeScript. It integrates OPD and IPD modules, supports digital prescriptions, manages lab and radiology reports, handles appointments, and provides extensive administrative settings. The system aims to streamline hospital operations, improve patient care, and introduce AI-driven clinical assistance. Key capabilities include patient and visit management, digital prescriptions, a full-fledged Laboratory Information System (LIS), Radiology module, IPD management, Operation Theater booking, AI-powered features for diagnosis and summarization, a robust billing system, and integration of government IDs and a case management system. The project utilizes a hybrid architecture with a Node.js Express backend for core HIMS logic and a Python FastAPI AI microservice for advanced AI functionalities. Data is persisted in PostgreSQL with Drizzle ORM and `pgvector` for vector embeddings. The frontend is built with React 19, Vite, and Tailwind CSS, following a Swiss minimalist design with a pastel color palette.

# User Preferences

I prefer detailed explanations.
I want iterative development.
Ask before making major changes.

# System Architecture

## Core Technologies
- **Monorepo**: pnpm workspaces
- **Backend**: Node.js (Express 5) for core HIMS API, Python (FastAPI) for AI microservices
- **Frontend**: React 19 + Vite, wouter for routing, TanStack React Query, Recharts, shadcn/ui, Tailwind CSS
- **Database**: PostgreSQL with Drizzle ORM and `pgvector` extension
- **TypeScript**: Version 5.9
- **Validation**: Zod (Node.js), Pydantic (Python)
- **API Codegen**: Orval for generating React Query hooks and Zod schemas from OpenAPI spec

## Hybrid Architecture Components
- `artifacts/hims`: React frontend application.
- `artifacts/api-server`: Express API server for HIMS logic and AI request proxy.
- `artifacts/ai-service`: Python FastAPI microservice for LLM inference, RAG, and clinical AI.
- `lib/api-spec`: Centralized OpenAPI specification.
- `lib/api-client-react`: Generated React Query hooks and Zod schemas.
- `lib/db`: Drizzle ORM schema and database connection management.

## AI Service Communication
The Express backend proxies AI-related requests to the FastAPI microservice for diagnosis suggestions, clinical text summarization, drug interaction checks, lab result interpretation, and semantic search of patient data via vector embeddings.

## UI/UX and Design
The frontend adopts a Swiss minimalist design with a pastel color palette (blue, green, lemon, pink) and features clean sidebar navigation.

## Key Feature Specifications

### Frontend Pages
Comprehensive modules for Dashboard, Patient Management, OPD & IPD, Pathology LIS, Radiology, Operation Theater, Appointments, and extensive Settings.

### Prescription System
Supports digital and manual prescriptions, integrates pathology and radiology test ordering, and features formatted print layouts.

### Billing System
Manages auto-generated bills with detailed JSONB items, tracks payment statuses, and generates invoices.

### Government ID & Case System
Integrates `aadhaarNumber` and `abhaId` with server-side validation and implements a `cases` table for sequential case numbering.

### Pathology LIS - Result Entry & QC
Features age/gender-adjusted reference ranges with auto-flagging, delta checks, two-level authorization for result approval, enhanced QC Log, and Critical Value Alerts. Auto-generates PDF reports.

### Lab Report Sync (Pathology -> IPD/OPD)
Synchronizes pathology results to the `lab_reports` table for IPD/OPD visibility, with status transitions and PDF generation.

### Human Resources Module
A full HR management system with sub-modules for Employee Master, Attendance & Biometrics, Leave Management, Payroll, Duty Roster, Recruitment, Training & Certifications, Compliance, Separation / Exit Management, Analytics & Reports, and Performance Appraisal.

### Inventory Management System
A comprehensive inventory management module with sub-tabs for Dashboard, Item Master, Vendors, Indents, Purchase Orders, GRN, Stock Ledger, Transfers, Disposal, and Reports.
- **Item Master**: Enhanced with sub-category hierarchical filtering, HSN/SAC code lookup (39 codes), CSV bulk import with template download, expiry/batch tracking filters, 7 item types (medicine, surgical, equipment, reagent, general, perishable, fmcg).
- **Categories**: 15 top-level categories + 44 sub-categories (hospital + retail).
- **Stock**: 65 items across pharmaceuticals, surgical, equipment, pathology consumables, and radiology consumables with 6 vendors.
- **Vendor Master**: Full vendor management with GSTIN/PAN, payment terms, lead time, vendor type, rating. Vendor detail view with 4 tabs (Overview, Item Mapping, Rate Contracts, Performance). Vendor-item mapping with preferred vendor flags and vendor item codes. Rate contract management with validity dates, min/max order qty, GST rates, and terms. Vendor performance tracking with monthly on-time delivery %, rejection rate, quality/delivery/overall scores, and trend charts. 38 vendor-item mappings, 19 rate contracts, 33 monthly performance records seeded.

### Authentication & Authorization Module
JWT-based authentication with role-based access control (RBAC) across 9 roles, branch scoping, and server-side session management.

### Database Schema
Comprises 66+ tables covering all aspects of HIMS, including patient data, departmental information, appointments, billing, pathology, radiology, OT, HR management, inventory management, authentication, and AI-related embeddings.

# External Dependencies

- **AI Provider**: OpenAI (via Replit AI Integrations)
- **PDF Generation**: `pdfkit`, `bwip-js`
- **Authentication**: `bcryptjs`, `jsonwebtoken`
- **SMS Integration**: Twilio