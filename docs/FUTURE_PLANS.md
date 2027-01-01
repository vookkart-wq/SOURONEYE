# SouronEye — Future Plans & 1M-Company Scaling Roadmap

> **Last updated:** 2027-01-01 (HEAD: `c7deb22`, live at `https://souroneye.io`)
> **Purpose:** Persistent reference so any future session can pick up scaling, performance, and polish work without losing context.

---

## 1. Current Baseline (Live State)

| Metric | Value (2027-01-01) |
|---|---|
| Repo / App | `SOURONEYE` (V2 only — do **not** touch V1 `HireRadar`) |
| Live URL | `https://souroneye.io` (`/var/www/souroneye`, Docker: `api`, `worker`, `web`) |
| Clients | `Apex Search Partners` (`994` active) + `Souroneye` (`4,791` active) |
| `master_companies` | `~6,026` total (`5,785` `active_pool`, `200` `blacklisted`, `41` `failed`), **`21 MB`** |
| `master_jobs` | `~10,311` (`10,278` `ACTIVE`, `10,163` JEV-classified = `98.9%`), **`46 MB`** |
| `people` | `~45,499` rows, **`98 MB`** (`rosters_pending = 0`) |
| `client_tams` / `background_jobs` | `~6,026` rows (`1.2 MB`) / `~12` rows (`240 kB`) |
| Total Postgres size | **`180 MB`** (Supabase **Free** tier limit: `500 MB`) |
| VPS | Hostinger KVM 2 (`2 vCPU` / `7.75 GiB` RAM — idle: ~`110 MiB` worker, ~`108 MiB` api) |
| Worker concurrency | `direct=50`, `stage2Jobs=25` (`STAGE2_JOB_CONCURRENCY=25` in VPS `.env`), `stage2Roster=3`, `bgJobs=10` |
| Radar sweep | Every `4h`, `24h` lookback, `BATCH_SIZE=150`, `CONCURRENCY=10`, `~41` batches, `~7–8 min` |

### Already Completed (Do Not Redo)
- Streaming CSV upload + Postgres `COPY` (`tamStreamIngest.ts`).
- 5-lane sliding worker pool with `SKIP LOCKED` and partial claim indexes.
- Radar `1,000`-row silent truncation bug fixed (`4928fda`).
- Export `people` roster `1,000`-row silent truncation bug fixed (`4928fda`).
- Radar retry jitter + small batch stagger (`d1499dc`) and duplicate `Force Reset Stuck Lock` link removed.
- `AI & Prompts` hidden from all non-super-admins (and in Client View); roles simplified to 3 (`Super Admin`, `Agency Admin`, `Team Member`) (`642eb73`).
- `BATCH_SIZE` raised `50 → 150` (adaptive split `150 → 30 → 6 → 1`), verified LinkedIn honors `#100`, `#150`, and `#250` (`b471f8f`).
- Immediate `res.destroy()` abort on `429` / `5xx` / `999` + `[ProxyTelemetry]` logging every `250` requests (`b471f8f`).
- Durable `radar_sweep_batch` retry queue (20m delay, 3 attempts, 15/30/45m backoff) + failed baseline scans flagged `baseline_scan_incomplete` and queued for retry without re-fetching company pages (`b471f8f`).
- Plan A (`job_detail`, `~8 KB`) retries `5×` on `429`/transient errors without spilling into Plan B (`job_view`, `~30 KB`); Plan B only fires on `200` missing description or `404` confirmation with `retries: 1` (`c7deb22`).
- Successful `radar_sweep_batch` retries atomically decrement `radar_sweep_runs.errors_count` and add `new_jobs_found` (also syncing `daily_radar_schedule.lastResult`) (`c7deb22`).

---

## 2. Measured Facts & Benchmarks (Reference)

- **LinkedIn endpoint sizes (gzipped `200` vs uncompressed `429`):**
  - `company` (`/company/...`): `~41.0 KB` (`gzip`)
  - `job_list` (`seeMoreJobPostings/search`): `~2.1–2.9 KB` (`gzip`)
  - `job_detail` / Plan A (`jobPosting/{id}`): `~7.4–9.7 KB` (`gzip`)
  - `job_view` / Plan B (`/jobs/view/{id}`): `~28.6–31.4 KB` (`gzip`) — **3.8× heavier**, identical description length/criteria/applicants on 4/4 paired checks.
  - `HTTP 429` error body: **`24.1 KB` uncompressed (`NONE`)** — now aborted immediately via `res.destroy()`.
- **Observed `429` rate:** ~`65%–71%` across **all** LinkedIn endpoints (`job_list`, `job_detail`, `job_view`).
  - `CONC=10` (`4/10` OK, `6/10` `429`, `4.9s`) vs `CONC=5` (`4/10` OK, `6/10` `429`, `7.5s`) — **same 60% rate**, so `429`s come from exit IPs, not concurrency. Do **not** drop concurrency to `5`.
  - Country check (small `10`-call sample each): `default` `70%` 429, `us` `70%` 429, `de` `70%` 429, `gb` `40%` 429 — re-test with a larger sample (e.g. `50` calls each) before switching exit country.
- **Batch ID position test (Microsoft placed dead last behind silent companies):**
  - `#100` of `100`: `200` (`963` chars) — returned Microsoft.
  - `#150` of `150`: `200` (`1,400` chars) — returned Microsoft.
  - `#250` of `250`: `200` (`2,241` chars) — returned Microsoft.
- **Live `[ProxyTelemetry]` before `c7deb22` (`1,750` requests over ~7h):**
  - `wire=5.26 MB`, `200=579`, `429=1,171`, `aborted=1,171` (saved `~28 MB` of `429` HTML).
  - `job_list: 686 (0.48 MB, 429=459)`, `job_detail: 731 (1.91 MB, 429=476)`, `job_view: 333 (2.86 MB, 429=236)`.
- **Retry effectiveness (`13:06` sweep):** `6/6` failed batches auto-retried and completed cleanly (`5` on attempt 1, `1` on attempt 2, catching `+1` extra job) → `41/41` coverage, `0` final errors.
- **Full agency CSV ready to upload (after Supabase Pro):** `master_agencies_1_to_50.csv` (`39,017` rows; first `5,000` already uploaded as `Souroneye`).

---

## 3. Priority Code Roadmap (Before 100k–1M Companies)

### Priority 1 — Hot / Warm / Cold Tiered Radar Scanning (Step 3)
Cuts daily sweep workload by **~4×–8×** while keeping the `4h` speed promise for active hirers.

- **Schema additions on `master_companies`:**
  - `radar_tier TEXT NOT NULL DEFAULT 'hot'` (`'hot' | 'warm' | 'cold'`)
  - `last_job_posted_at TIMESTAMPTZ` (updated **only** when Radar discovers a genuinely new job — **not** derived from `active_jobs_count`, so companies with stale jobs from initial upload still cool down)
  - `next_radar_scan_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - Partial composite index on `(status, next_radar_scan_at, id)` where `status = 'active_pool' AND linkedin_company_id IS NOT NULL`
- **Tier rules:**
  - **Hot:** uploaded `<7 days` ago **OR** `last_job_posted_at >= NOW() - 7 days` → scanned at Settings interval (e.g. `4h` / `6h`), `24h` lookback.
  - **Warm:** quiet `7–30 days` → scanned every `48h`, `48h` (or `7d` buffer) lookback.
  - **Cold:** quiet `30+ days` → scanned every `7 days`, `7d` lookback.
  - **Auto-promote:** finding even **1** new job on a Warm or Cold company immediately sets `radar_tier = 'hot'`, `last_job_posted_at = NOW()`, and schedules next check at the Hot interval.
- **Edge cases already decided:**
  - Failed (`429`) batches do **not** advance `next_radar_scan_at` and route through the existing `radar_sweep_batch` retry queue (so a Cold company never waits another 7 days after a failed check).
  - Tier lives on `master_companies` (shared across all clients — 1 scan feeds everyone).
  - Changing Settings frequency (`4h → 6h / 24h`) updates the **Hot** tier interval only.
- **Example daily workload at `100,000` companies (`150`/batch):**
  - Hot (`20k`, `4h`): `134 × 6 = 804 reqs/day`
  - Warm (`30k`, `48h`): `200 / 2 = 100 reqs/day`
  - Cold (`50k`, `7d`): `334 / 7 = 48 reqs/day`
  - **Total: `~952 reqs/day`** vs `4,002 reqs/day` without tiers (scales ×10 at 1M: `~9.5k` vs `~40k/day`).
- **Optional UI:** small `Hot / Warm / Cold` counts strip inside Settings → Platform & Radar.

### Priority 2 — Multi-Worker Radar Sharding *(Biggest 1M Blocker)*
- **Problem:** `executeDailyRadarScan` currently runs inside **1 single loop** behind 1 global lock (`acquire_radar_scan_lock`, `CONCURRENCY=10`). At `~8 min` per `5,785` companies, linear scale is **`~23 hours` for `1M` companies** — extra VPSs sit idle waiting on the lock.
- **Fix:** Have a lightweight scheduler/dispatcher query due `master_companies` in keyset chunks, group them into `150`-ID batches by lookback window, and enqueue `radar_sweep_batch` rows in `background_jobs` so multiple worker containers/VPSs drain them in parallel using `SKIP LOCKED`.
- Also track `runId` + `batches_total` accurately (note: per-1,000-row chunking currently yields `41` batches instead of `39` because `1,000` doesn't divide evenly by `150` — carrying the remainder across DB pages fixes that cosmetic mismatch).

### Priority 3 — Scale Indexes, Counts & Automated Cleanup
- **`people` indexes (fixes Decision Makers timeout):** Decision Makers already hits Supabase's statement timeout at `45.5k` rows for Apex (`5,698`) because there is no `created_at` index (`ORDER BY created_at DESC` sorts the entire `98 MB` table).
  - Add `idx_people_created_at_desc` on `people (created_at DESC)` and `idx_people_company_created_desc` on `people (company_id, created_at DESC)`.
  - Consider a client-scoped query/RPC that filters via `client_tams` first before sorting.
  - Display a real error state in `PeopleDirectoryTable.tsx` when a query fails instead of `"No contacts matched your filters"`.
- **Job Board / Overview live counts at 100k–250k+ jobs:** Current Option A live counts are fast at `~10k` jobs, but should switch to cached/incremental counters once a single client crosses `~100k+` active jobs.
- **Post-sweep `refresh_metrics_summary(NULL)`:** Full recount after every sweep will get expensive at `1M` rows — switch to incremental updates or a slower scheduled cadence (e.g. hourly/daily).
- **Automated pruning / archiving job:** `idx_background_jobs_finished_cleanup` already exists, but no worker job cleans up:
  - Old completed/failed `background_jobs` (e.g. `>14–30 days`)
  - Old `radar_sweep_runs` (e.g. `>60–90 days`)
  - Very old `CLOSED` `master_jobs` (archive or prune after retention window to keep Postgres lean).

---

## 4. Nice-to-Have / Polish Backlog

- **Export speed for 300+ jobs (`server/services/exportService.ts`):**
  - Bump Stage 1 (AI contact picking) and Stage 3 (LeadOcean enrich) concurrency from `5 → 15–20`.
  - Skip re-enriching verified safe-to-send `catch_all` contacts on repeat exports (currently only skips `email_status === 'verified'`).
  - Stop loading `select('*')` (full `raw_data`) for unpicked employees during roster reads.
  - Check Reoon's max emails per bulk task and chunk if 500+ missing contacts × 15 patterns exceeds task limits.
- **Second LeadOcean API key rotation:** Currently uses 1 key (~`25 req/s`); adding rotation across the 2nd key doubles roster/enrich throughput if ever needed.
- **Overview visual readability pass (`Overview` dashboard):**
  - Bump top 5 KPI hero numbers up `~6–8px` for stronger hierarchy.
  - Bump tiny `9–11px` micro-labels/subtitles (`buildup.ca • 19 emp`, timestamps, `LinkedIn ↗`, card headers) up `~1–2px`.
  - Give `Top Hiring Accounts` and `Most Recent Jobs` panels slightly more height to fill bottom empty space and avoid mid-row clipping.
- **Minor enrichment optimization (`enrichmentEngine.ts`):** Skip re-fetching the full `41 KB` company page if `linkedin_company_id` is already set (only affects manual re-enrich of the ~`170` companies missing headcount).
- **Larger DataImpulse `gb` vs `default`/`us`/`de` sample:** Run 50 calls each (only if faster sweeps are desired) to verify whether UK exit IPs genuinely lower the `429` rate from `~70%` to `~40%`.
- **Optional per-sweep proxy telemetry persistence:** Right now `[ProxyTelemetry]` logs to Docker stdout every `250` requests only (not stored in DB/UI; fine as-is unless cost tracking is wanted later).

---

## 5. Infrastructure & User-Side Checklist

- [ ] **Upgrade Supabase to Pro (`$25/mo`, `8 GB` base)** **before** uploading the remaining `~34,000` agencies (current DB is already `180 MB / 500 MB`).
- [ ] **Storage planning for 1M companies:** At the current agency mix (`~180 MB` per `6,026` companies), `1M` active companies could reach **`~20–30 GB`** in Postgres (Supabase Pro supports paid disk expansion past `8 GB`; keeping compact `raw_data` + pruning old `CLOSED` jobs helps).
- [ ] **Compute upgrades before 100k–1M:** Supabase `Medium`/`Large` compute + `4–8 vCPU` VPS (or multiple worker VPSs once Priority 2 sharding is built).
- [ ] **DataImpulse 1 TB top-up** (planned `$800`) — note `c7deb22` and `b471f8f` already cut wasted bandwidth massively.
- [ ] **Supabase Auth Site URL** → confirm set to `https://souroneye.io`.
- [ ] **Hostinger firewall** → confirm only ports `22 / 80 / 443` are open.
