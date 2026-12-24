# Neon PostgreSQL Migration, Verification & Vercel Sync Runbook

## 1. Prerequisites
- Local PostgreSQL running (`localhost:5432/tnpsc_study_hub`) with valid `backend/.env` (`DB_ENV=local`).
- PostgreSQL 18 client tools installed (`pg_dump`, `pg_restore`) matching your local server version.
- Fresh Neon credentials placed in **`backend/.env.production.local`** (gitignored):
  - **`DIRECT_URL`**: Neon **direct** connection string (hostname **without** `-pooler`, ending in `?sslmode=require`) for `pg_restore`.
  - **`DATABASE_URL`**: Neon **pooled** connection string (hostname **with** `-pooler`, ending in `?sslmode=require`) for Vercel Serverless runtime.
- Ensure your Neon project storage limit comfortably exceeds the local database footprint (~451 MB across 96 tables).

---

## 2. Step-by-Step Local-to-Neon Migration

### A. Create a Verified Local Backup (Safe / Read-Only)
From the repository root in PowerShell:
```powershell
powershell -ExecutionPolicy Bypass -File backend/scripts/migrate-local-to-neon.ps1 -BackupOnly
```
Or manually with PostgreSQL CLI:
```powershell
pg_dump --format=custom --no-owner --no-acl --file=backend/backups/tnpsc_study_hub_backup.dump "$env:LOCAL_DATABASE_URL"
pg_restore --list backend/backups/tnpsc_study_hub_backup.dump
```

### B. Inspect Target Neon DB Before Writing (Zero-Overwrite Check)
Check Neon connectivity and existing tables/row counts first:
```powershell
cd backend
npm run db:prod:check
npm run db:sync:verify
```
> Review `mismatchCount` and any existing production rows before proceeding.

### C. Restore to Neon Using the Direct Connection URL
Once you confirm Neon quota is sufficient and overriding stale Neon state is intended:
```powershell
powershell -ExecutionPolicy Bypass -File backend/scripts/migrate-local-to-neon.ps1 -ExecuteRestore
```
Or manually:
```powershell
pg_restore --clean --if-exists --no-owner --no-acl --single-transaction --dbname="$env:NEON_DIRECT_URL" backend/backups/tnpsc_study_hub_backup.dump
```

### D. Post-Restore Extension, Sequence & Row-Count Verification
```powershell
cd backend
npm run db:sync:verify
```
Confirm:
- `mismatchCount === 0` across all 96 tables
- `pg_trgm` / required extensions match between Local and Neon
- `questionSummaryComparison` (`total`, `active`, `stagingActive`, `publishedActive`) and `studyNotesComparison` match exactly.

---

## 3. Vercel Environment Variables Checklist

### Backend Vercel Project (`tnpsc-quiz-lval.vercel.app`)
Set in **Vercel Dashboard → Project Settings → Environment Variables** (**Production** & **Preview**):
- `DB_ENV` = `production`
- `NODE_ENV` = `production`
- `DATABASE_URL` = Neon **pooled** URI (`postgresql://...@...-pooler....aws.neon.tech/neondb?sslmode=require`)
- `DIRECT_URL` = Neon **direct** URI (`postgresql://...@....aws.neon.tech/neondb?sslmode=require`)
- `ADMIN_USERNAME` = Owner login username
- `ADMIN_PASSWORD` = Rotated strong owner password
- `ADMIN_JWT_SECRET` = Newly generated random secret (`>= 32` chars)
- `STUDENT_JWT_SECRET` = Distinct newly generated random secret (`>= 32` chars)
- `GOOGLE_CLIENT_ID` = `776146295431-skg2trvc1hspq1u40ekuudkdferrb3cj.apps.googleusercontent.com`
- `GOOGLE_CLIENT_SECRET` = Active Google Cloud OAuth client secret
- `GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI`
- `FRONTEND_URL` / `CORS_ORIGIN` = Comma-separated frontend Vercel URL(s)
- `GEMINI_API_KEY`, `NVIDIA_API_KEY`, `ANTHROPIC_API_KEY` (as needed)

### Frontend Vercel Project
- `VITE_GOOGLE_CLIENT_ID` = `776146295431-skg2trvc1hspq1u40ekuudkdferrb3cj.apps.googleusercontent.com`
- `VITE_API_BASE_URL` *(optional)* = `https://tnpsc-quiz-lval.vercel.app` (root `vercel.json` already proxies `/api/(.*)` same-origin)

---

## 4. Security & Secret Rotation Checklist
Rotate immediately any secret previously pasted in chat logs, screenshots, or old `.env` files:
1. Neon PostgreSQL role password (`neondb_owner`) + update `DATABASE_URL` & `DIRECT_URL` in Vercel and `backend/.env.production.local`.
2. Google OAuth Client Secret (ensure Vercel and local `backend/.env` use only the rotated active secret and revoke the older secret in Google Cloud Console).
3. `NVIDIA_API_KEY` (any key previously shared in prompts/logs).
4. `ADMIN_JWT_SECRET`, `STUDENT_JWT_SECRET`, and `ADMIN_PASSWORD`.
5. Redeploy both Frontend and Backend Vercel projects after updating variables, then verify:
   - `GET https://<frontend>/api/health` → `200` (`mode: "liveness"`)
   - `GET https://<frontend>/api/health?checkDb=1` → `200` (`services.database.status: "connected"`, `isPooled: true`)
   - `POST https://<frontend>/api/admin/login` → `200` JSON with JWT token.
