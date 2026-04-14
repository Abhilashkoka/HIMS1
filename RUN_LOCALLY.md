# HIMS - Local Development Setup Guide

**Hospital Information Management System**
Generated: April 14, 2026

---

## 1. Project Overview

HIMS is a full-stack Hospital Information Management System built as a pnpm monorepo. It consists of:

- **Frontend** — React + Vite web application (TypeScript)
- **API Server** — Express.js backend (TypeScript, built with esbuild)
- **AI Service** — Python FastAPI service (OpenAI integration, pgvector embeddings)
- **ML Prediction Service** — Python FastAPI service (scikit-learn, XGBoost)
- **Roster Optimizer Service** — Python FastAPI service (PuLP, Google OR-Tools)
- **Vision Service** — Python FastAPI service (OpenCV, Tesseract OCR)
- **Shared Libraries** — Database (Drizzle ORM), API spec, shared types

---

## 2. Prerequisites (Software to Install)

| Software | Required Version | Purpose |
|----------|-----------------|---------|
| **Node.js** | v24.x (v24.13.0 used in project) | JavaScript/TypeScript runtime |
| **pnpm** | v10.x (v10.26.1 used in project) | Package manager for Node.js monorepo |
| **Python** | 3.12.x (3.12.12 used in project) | Runtime for AI/ML/Vision services |
| **PostgreSQL** | 16.x | Primary database |
| **Tesseract OCR** | Latest | Required by Vision Service for text recognition |
| **Git** | Latest | Version control |

### Install pnpm (after installing Node.js)
```
npm install -g pnpm@10
```

### PostgreSQL Extensions Required
- **pgvector** — Used by the AI Service for vector embeddings. Must be installed as a PostgreSQL extension.

### System Dependencies (OS-level)
- **Tesseract OCR** with language packs: English (`eng`), Telugu (`tel`), Hindi (`hin`)
  - macOS: `brew install tesseract tesseract-lang`
  - Ubuntu/Debian: `sudo apt install tesseract-ocr tesseract-ocr-eng tesseract-ocr-tel tesseract-ocr-hin`
  - Windows: Download installer from https://github.com/tesseract-ocr/tesseract

---

## 3. Environment Variables

You must set the following environment variables before running the application:

### Required
| Variable | Description | Example |
|----------|-------------|---------|
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://user:password@localhost:5432/hims` |

### Optional (with defaults)
| Variable | Default | Description |
|----------|---------|-------------|
| `SESSION_SECRET` | `fallback-dev-secret` | JWT signing secret for authentication |
| `AI_SERVICE_URL` | `http://localhost:8000` | URL of the AI Service |
| `AI_SERVICE_PORT` | `8090` | Port for AI Service (note: workflow expects 8000) |
| `ML_SERVICE_URL` | `http://localhost:8001` | URL of ML Prediction Service |
| `ML_SERVICE_PORT` | `8002` | Port for ML Service |
| `VISION_SERVICE_URL` | `http://localhost:8002` | URL of Vision Service |
| `VISION_SERVICE_PORT` | `8099` | Port for Vision Service |
| `OPTIMIZER_PORT` | `8001` | Port for Roster Optimizer Service |
| `AI_INTEGRATIONS_OPENAI_API_KEY` | *(empty)* | OpenAI API key (needed for AI features) |
| `AI_INTEGRATIONS_OPENAI_BASE_URL` | *(empty)* | OpenAI base URL |
| `MAX_IMAGE_SIZE` | `10485760` (10 MB) | Max image upload size for Vision Service |
| `TESSERACT_CMD` | `tesseract` | Path to Tesseract binary |
| `TESSERACT_LANGS` | `eng+tel+hin` | OCR language packs |
| `VISION_CORS_ORIGINS` | *(empty)* | Allowed CORS origins for Vision Service |
| `PORT` | *(varies)* | Port for HIMS frontend (Vite dev server) |
| `BASE_PATH` | *(varies)* | Base URL path for HIMS frontend |

---

## 4. Installation Steps

### Step 1: Clone the Repository
```bash
git clone <your-repo-url>
cd <project-directory>
```

### Step 2: Install Node.js Dependencies
```bash
pnpm install
```
This installs all dependencies across the entire monorepo (frontend, API server, and shared libraries).

### Step 3: Set Up the Database
1. Create a PostgreSQL 16 database:
```bash
createdb hims
```

2. Enable the pgvector extension (required for AI Service):
```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

3. Set the `DATABASE_URL` environment variable:
```bash
export DATABASE_URL="postgresql://user:password@localhost:5432/hims"
```

4. Push the database schema using Drizzle:
```bash
pnpm --filter @workspace/db run push
```

5. Seed the database with initial data (pathology tests, etc.):
```bash
pnpm run seed
```

### Step 4: Install Python Dependencies
Each Python service has its own `requirements.txt`. It's recommended to use virtual environments:

```bash
# AI Service
cd artifacts/ai-service
python -m venv venv
source venv/bin/activate   # On Windows: venv\Scripts\activate
pip install -r requirements.txt
deactivate

# ML Prediction Service
cd ../ml-service
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
deactivate

# Roster Optimizer Service
cd ../optimizer
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
deactivate

# Vision Service
cd ../vision-service
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
deactivate
```

---

## 5. Running the Application

You need to start **6 services** (each in its own terminal or use a process manager):

### Terminal 1: API Server (Express.js) — Port 8080
```bash
cd artifacts/api-server
pnpm run dev
```
This builds the server with esbuild and starts it. The API listens on the port specified by the `PORT` env var (default behavior from artifact config).

### Terminal 2: HIMS Frontend (React/Vite)
```bash
cd artifacts/hims
PORT=3000 BASE_PATH="/" pnpm run dev
```
The frontend proxies `/api` requests to `http://localhost:8080`.

### Terminal 3: AI Service (Python FastAPI) — Port 8000
```bash
cd artifacts/ai-service
source venv/bin/activate
python main.py
```

### Terminal 4: ML Prediction Service (Python FastAPI) — Port 8002
```bash
cd artifacts/ml-service
source venv/bin/activate
python main.py
```

### Terminal 5: Roster Optimizer Service (Python FastAPI) — Port 8001
```bash
cd artifacts/optimizer
source venv/bin/activate
python main.py
```

### Terminal 6: Vision Service (Python FastAPI) — Port 8099
```bash
cd artifacts/vision-service
source venv/bin/activate
python main.py
```

---

## 6. Build Commands

| Command | What It Does |
|---------|-------------|
| `pnpm run build` | Typechecks and builds all packages in the monorepo |
| `pnpm run typecheck` | Runs TypeScript type checking across the workspace |
| `pnpm --filter @workspace/api-server run build` | Builds the API server (esbuild bundle) |
| `pnpm --filter @workspace/hims run build` | Builds the frontend for production |
| `pnpm --filter @workspace/db run push` | Pushes database schema to PostgreSQL |
| `pnpm --filter @workspace/db run push-force` | Force-pushes database schema (caution: destructive) |
| `pnpm run seed` | Seeds the database with initial data |

---

## 7. Project Structure

```
workspace/
├── artifacts/
│   ├── hims/               # React + Vite frontend
│   ├── api-server/         # Express.js API backend
│   ├── ai-service/         # Python FastAPI — AI/LLM features
│   ├── ml-service/         # Python FastAPI — ML predictions
│   ├── optimizer/          # Python FastAPI — Roster optimization
│   └── vision-service/     # Python FastAPI — OCR & image processing
├── lib/
│   ├── db/                 # Drizzle ORM schema & database connection
│   ├── shared/             # Shared TypeScript types
│   ├── api-zod/            # API validation schemas (Zod)
│   ├── api-spec/           # API specification & codegen (Orval)
│   └── api-client-react/   # React Query API client hooks
├── scripts/                # Utility scripts
├── package.json            # Root workspace config
├── pnpm-workspace.yaml     # pnpm workspace definition
├── tsconfig.base.json      # Shared TypeScript config
└── pnpm-lock.yaml          # Dependency lockfile
```

---

## 8. Service Port Summary

| Service | Default Port |
|---------|-------------|
| API Server (Express) | 8080 |
| HIMS Frontend (Vite) | Set via `PORT` env var |
| AI Service (FastAPI) | 8090 (config default) / 8000 (workflow) |
| ML Prediction Service | 8002 |
| Roster Optimizer | 8001 |
| Vision Service | 8099 |

---

## 9. Python Dependencies (Full List)

### AI Service (`artifacts/ai-service/requirements.txt`)
- fastapi==0.115.6
- uvicorn[standard]==0.34.0
- httpx==0.28.1
- openai==1.59.3
- psycopg2-binary==2.9.10
- pgvector==0.3.6
- sqlalchemy==2.0.36
- pydantic==2.10.4
- python-dotenv==1.0.1
- numpy==2.2.1

### ML Prediction Service (`artifacts/ml-service/requirements.txt`)
- fastapi==0.115.0
- uvicorn==0.30.6
- scikit-learn==1.5.2
- xgboost==2.1.1
- pandas==2.2.3
- numpy==1.26.4
- joblib==1.4.2
- psycopg2-binary==2.9.9
- pydantic==2.9.2

### Roster Optimizer (`artifacts/optimizer/requirements.txt`)
- fastapi>=0.100.0
- uvicorn>=0.23.0
- pydantic>=2.0.0
- PuLP>=2.7.0
- ortools>=9.7.0

### Vision Service (`artifacts/vision-service/requirements.txt`)
- fastapi==0.115.6
- uvicorn[standard]==0.34.0
- opencv-python-headless==4.10.0.84
- numpy==2.2.1
- pytesseract==0.3.13
- scikit-image==0.24.0
- Pillow==11.1.0
- python-multipart==0.0.20
- pydantic==2.10.4

---

## 10. Key Node.js Dependencies

### Root Workspace
- typescript ~5.9.2
- prettier ^3.8.1
- docx, exceljs, xlsx (document generation)

### Frontend (HIMS)
- react 19.1.0, react-dom 19.1.0
- vite ^7.3.0
- tailwindcss ^4.1.14
- Radix UI components (accordion, dialog, dropdown, tabs, toast, etc.)
- recharts ^2.15.2 (charts)
- wouter ^3.3.5 (routing)
- react-hook-form ^7.55.0
- framer-motion ^12.23.24
- jspdf, jspdf-autotable (PDF generation)
- jsbarcode (barcode generation)
- html5-qrcode (QR code scanning)
- socket.io-client (real-time updates)

### API Server
- express ^5
- drizzle-orm ^0.45.1
- jsonwebtoken ^9.0.3
- bcryptjs ^3.0.3
- socket.io ^4.8.3
- pdfkit ^0.18.0
- pino / pino-http (logging)
- cors, cookie-parser
- bwip-js (barcode generation)

### Shared Libraries
- drizzle-orm, drizzle-kit, drizzle-zod (database ORM)
- pg ^8.20.0 (PostgreSQL client)
- zod (schema validation)
- @tanstack/react-query (API client)
- orval (API codegen)

---

## 11. Notes & Considerations

1. **Replit-Specific Plugins**: The frontend uses `@replit/vite-plugin-cartographer`, `@replit/vite-plugin-dev-banner`, and `@replit/vite-plugin-runtime-error-modal`. These are only active in Replit's environment and will be skipped locally (gated by `REPL_ID` check), except the runtime error modal which is always included — you may want to remove it for local use.

2. **OpenAI API Key**: The AI Service requires an OpenAI API key (`AI_INTEGRATIONS_OPENAI_API_KEY`) and base URL (`AI_INTEGRATIONS_OPENAI_BASE_URL`) for LLM features. Without these, AI-powered features will not function.

3. **Database Schema**: The project uses Drizzle ORM with a substantial schema (30+ tables covering patients, appointments, billing, pathology, inventory, HR, IPD, OPD, and more). Make sure to run `push` and `seed` commands.

4. **pgvector Extension**: The AI Service uses PostgreSQL's pgvector extension for vector similarity search. Install it on your local PostgreSQL instance before starting the AI Service.

5. **Lockfile**: The project includes `pnpm-lock.yaml`. Use `pnpm install --frozen-lockfile` for reproducible installs.

6. **TypeScript**: The project targets ES2022 and uses `bundler` module resolution. The base config is in `tsconfig.base.json`.

7. **The application is a monorepo** managed by pnpm workspaces. Internal packages reference each other via `workspace:*` protocol.
