# SOURONEYE V2 — Autonomous Recruitment Intelligence Platform

Rebuilt cleanly from scratch with:
- Single TypeScript Express API (`server/api.ts`) + isolated background worker (`server/worker.ts`)
- Persistent Postgres job queue (`background_jobs`) + 1M-company-ready concurrent Daily Radar (`server/services/radarEngine.ts`)
- Strict Supabase RLS where shared pools (`master_companies`, `master_jobs`, `people`) and `api_credit_ledger` are server-write-only
- Modular React 19 + Vite 6 + Tailwind v4 frontend (`src/`)

## First-Time Database Setup
1. Open your Supabase project SQL Editor and run `supabase/migrations/0001_initial_schema.sql`.
2. In Supabase Auth → Providers/Settings, turn **OFF** "Allow new users to sign up".
3. Bootstrap your Super Admin login:
   ```bash
   npx tsx scripts/bootstrap_admin.ts you@domain.com "StrongPassword123!" "Your Name"
   ```

## Deploy to VPS (`/var/www/souroneye`, port `8081`)
```bash
git push origin main
node scripts/vps.cjs push-env
node scripts/vps.cjs exec "cd /var/www/souroneye && git pull && docker compose build && docker compose up -d"
```
