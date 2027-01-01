# Cloudflare Phase 1 — cron mapping (staging)

The 26 Vercel Cron schedules in `vercel.json`, mapped to the staging
cron Worker (`wrangler.cron.jsonc` + `cloudflare/cron-worker.ts`).
Schedules are UTC and copied verbatim; nothing is rescheduled in
Phase 1.

**Staging behaviour for every job below is DISABLED (logged no-op)**
until its path is added to `CRON_ENABLED_PATHS` in
`wrangler.cron.jsonc`. The classes explain why, and what must be true
before enabling:

- **ingest** — fetches external sources and writes the database.
  Enable only once the app Worker is bound to the Neon *staging*
  branch (never production), and source API keys are staging-scoped
  or consciously shared read-only keys.
- **db-write** — mutates application data. Same staging-branch
  precondition.
- **email** — sends mail. Enable only with staging-only
  SMTP/Resend credentials and a recipient guard; production mail
  credentials must never be set on the staging Worker. The Yahoo
  SMTP-from-Workers question is still unproven (spike leg 3:
  transport proven, send NOT TESTED, owner say-so pending).
- **probe** — read-mostly checks, and still NOT safe to enable:
  the synthetic route probes the canonical (production) site
  URLs, not its own hostname (observed in local preview, leg A).
  Enabling it on staging would probe production hourly and may
  raise production-shaped alerts. It is not a first-enable
  candidate; enable only after its targets and alert destination
  are made staging-aware, in that change's own review.

## 48-hour source-refresh parity

The 13 refresh chunks trigger **daily** at 20:02–20:29 UTC, exactly
as in `vercel.json`. The app epoch-gates them to one burst per
48 hours (`lib/refresh-cadence.ts`; enforced in
`lib/cron-refresh.ts` for cron-secret calls, owner decision
1 Jan 2027 while not live to the public). The cron Worker therefore
calls the plain path with the `CRON_SECRET` bearer and **no query
string — `?force=1` bypasses the gate and must never be added**.
Do not convert the daily triggers into a 48-hour cron expression:
cron cannot express it, and the in-app gate is the single source of
truth (reverting to the tiered/hourly cadence at the live-domain
move is an app-side change that must not require touching triggers).

## Pre-enable gate: idempotency per job class (RED M1)

The queue retries a failed delivery up to 3 times and the consumer
re-GETs the app route each time. A job that completes its side
effect (mail sent, rows written) and then 5xx/times out WILL run
again. Before any path joins `CRON_ENABLED_PATHS`, that job's
idempotency under a forced retry must be proven — email class
first and strictest: digest/watchlist/trial-reminders/
promoter-reports/venue-monthly/owner-alerts/ops-digest must dedupe
on their sent-logs, proven by a double-fire test against the
Neon staging branch (same message delivered twice, one email),
not by reading code. Ingest and db-write classes need the same
double-fire proof for their write paths. One job at a time;
evidence lands in the enable change. Until then every row below
stays disabled, and `IN_PROCESS_SCHEDULER` stays unset on staging
so nothing bypasses this allowlist from inside the app Worker.

## Queue design

`scheduled()` enqueues `{ path, scheduledTime }` onto the
`vibepeep-staging-cron` queue; the consumer (same Worker,
`max_batch_size: 1`, `max_retries: 3`, DLQ
`vibepeep-staging-cron-dlq`) performs the GET to the app Worker over
the `APP` service binding with `Authorization: Bearer $CRON_SECRET`
(the header `lib/cron-auth.ts` already accepts from Vercel Cron).
Cron triggers alone have no retries; the queue adds bounded retries,
a dead-letter queue, and a visible backlog. Batch size 1 preserves
the vercel.json chunk spacing — chunks never fan out in parallel,
which matters for the shared job connection pool and the
6-simultaneous-outgoing-connections limit per Worker invocation.
5xx responses retry; 4xx (auth/config faults) ack and log.
The allowlist is re-checked at consume time, so clearing
`CRON_ENABLED_PATHS` also stops already-queued work.
There is deliberately no manual-trigger HTTP door.

## Mapping table

| Path | Schedule (UTC) | Class | Staging behaviour |
| --- | --- | --- | --- |
| `/api/cron/intel` | `22 16 * * *` | ingest | disabled |
| `/api/cron/quality` | `22 17 * * *` | db-write (image/quality pass) | disabled |
| `/api/cron/ops-resolve` | `30 * * * *` | db-write | disabled |
| `/api/cron/watchlist` | `22 22 * * *` | email | disabled |
| `/api/cron/trial-reminders` | `22 23 * * *` | email | disabled |
| `/api/cron/refresh/ticketmaster` | `2 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/frontier` | `4 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/city-of-sydney` | `6 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/humanitix` | `8 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/moshtix` | `10 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/oztix` | `12 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/ticketek` | `14 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/eventbrite` | `16 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/popular-regulars` | `18 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/brisbane` | `20 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/finalize` | `23 20 * * *` | db-write (48h-gated cycle close) | disabled |
| `/api/cron/refresh/local-import` | `25 20 * * *` | ingest (48h-gated) | disabled |
| `/api/cron/refresh/totals-warm` | `29 20 * * *` | db-write/cache-warm (48h-gated) | disabled |
| `/api/cron/price-enrich` | `31 20 * * *` | ingest/db-write | disabled |
| `/api/cron/digest` | `22 21 * * *` | email | disabled |
| `/api/cron/promoter-reports` | `22 21 * * SUN` | email | disabled |
| `/api/cron/venue-monthly` | `31 17 1 * *` | email | disabled |
| `/api/cron/owner-alerts` | `24 * * * *` | email/alerts | disabled |
| `/api/cron/ops-digest` | `0 22 * * SUN` | email | disabled |
| `/api/cron/synthetic` | `31 * * * *` | probe | disabled — probes PRODUCTION URLs; do not enable on staging (see probe class above) |
| `/api/cron/sponsorships` | `22 * * * *` | db-write | disabled |

Not scheduled in `vercel.json` and therefore not registered here:
`/api/cron/backfill-display` and `/api/cron/linked-fill` (manual/
admin-triggered routes). If they ever gain a Vercel schedule, add
the trigger, the `CRON_MAP` entry, and a row here in the same change.
