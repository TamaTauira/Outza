# Cloudflare Phase 1 — staging env var inventory (names only)

Every env name read by the app at the Phase 1 base (100 names:
89 from `process.env` reads plus 11 found via `env.*` parameter
reads in the BLUE review; values are never recorded here or
anywhere in this branch). Three Phase 1 additions the app itself
does not read are listed separately at the end. `.env.example`
values were not read — the owner question on whether they are
placeholders is still pending, and this inventory does not depend
on it.

Rules:
- Secrets go in with `wrangler secret put <NAME>` (app Worker) or
  `wrangler secret put <NAME> --config wrangler.cron.jsonc` (cron
  Worker). Never in `wrangler.jsonc` vars, never in git.
- Staging gets staging-only values for anything session- or
  data-bearing. Production credentials — above all mail and
  payments — are withheld, not copied.
- `NEXT_PUBLIC_*` values are baked in at build time; changing one
  means rebuilding, not `wrangler secret put`.
- A name absent from staging must fail safe: mail, ingest and
  payments paths stay disabled by absence as well as by the cron
  allowlist.
- Env-check fatal set (`lib/env-check.ts`): `DATABASE_URL`,
  `CRON_SECRET`, `OPS_DIGEST_SECRET`, `AUTH_SECRET`/
  `NEXTAUTH_SECRET` — reconciled name-by-name in the runbook's
  Secrets table. `DATABASE_URL` is withheld until the Prisma
  adapter leg lands; the throw only arms under
  `VERCEL_ENV=production`, which staging must never set.
- `IN_PROCESS_SCHEDULER` must stay unset on staging (below).

| Name | Class | Staging action |
| --- | --- | --- |
| `ACCESSIBILITY_EMAIL` | var (non-secret) | display/contact value |
| `AI_GATEWAY_API_KEY` | withhold in staging | Vercel AI Gateway coupling; replace with direct provider key in its own leg |
| `AI_GATEWAY_MODEL` | var (non-secret) | with the AI leg above |
| `AI_GATEWAY_SPEND_USD` | var (non-secret) | with the AI leg above |
| `APPLE_APP_CLIENT_IDS` | withhold in staging | native-app Apple audiences; unset = Apple app auth unconfigured (fail-closed), same rule as GOOGLE_APP_CLIENT_IDS |
| `AUTH_SECRET` | secret — `wrangler secret put` | staging-only value, ≥16 chars (sessions must not cross environments); NEXTAUTH_SECRET must carry the SAME value |
| `AUTH_SMOKE_BASE` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `AUTH_URL` | var (non-secret) | staging origin `https://vibepeep-staging.vibepeep-staging.workers.dev` if set (canonical resolution fallback; NEXT_PUBLIC_SITE_URL is read first) |
| `AWS_ACCESS_KEY_ID` | secret — withheld until upload leg | read via the AWS SDK default credential chain (lib/aws-config.ts sets no explicit credentials); do NOT set until sharp-stub upload degradation is proven (runbook M3), then staging R2 token scoped to the staging bucket only |
| `AWS_SECRET_ACCESS_KEY` | secret — `wrangler secret put` | with AWS_ACCESS_KEY_ID |
| `AWS_BUCKET_NAME` | var (non-secret) | staging bucket name only — never the production media bucket for writes |
| `AWS_ENDPOINT_URL_S3` | var (non-secret) | R2 S3 endpoint for the staging bucket |
| `AWS_FOLDER_PREFIX` | var (non-secret) | staging prefix |
| `AWS_REGION` | var (non-secret) | R2 uses "auto" |
| `BING_SITE_VERIFICATION` | var (non-secret) | staging should stay noindex/unverified; leave unset unless deliberately testing |
| `BUSINESS_ABN` | var (non-secret) | only when the parked ABN decision lands; do not invent |
| `CENSUS_ALLOW_PROD` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `CI` | not applicable on Cloudflare | platform/build var |
| `CLIENT_ERROR_TOKEN` | secret — `wrangler secret put` | staging-only value |
| `COMMUNITY_CODE_PEPPER` | secret — `wrangler secret put` | staging-only value |
| `CONTACT_EMAIL` | var (non-secret) | display/contact value |
| `CRON_SECRET` | secret — `wrangler secret put` | staging-only value; set on BOTH Workers (app + cron), >=16 chars (lib/cron-auth.ts) |
| `DATABASE_URL` | **withheld until adapter leg** | do NOT set on staging in Phase 1 wiring; only at runbook sequence step 5, only if the adapter leg proves it necessary, and then the Neon **staging branch** URL only — never production. Env-check warns (never throws off Vercel production) while absent |
| `DATABASE_URL_READONLY` | withhold in staging | ops/read paths stay on production tooling |
| `DATABASE_URL_RUNTIME` | secret — `wrangler secret put` | only if the least-privilege runtime role is replicated on the staging branch |
| `EMAIL_FROM` | var (non-secret) | staging sender identity only, if mail is ever enabled |
| `EMAIL_TEST_INBOX` | var (non-secret) | test-inbox routing for any future staging mail proof |
| `EVENT_REACTIONS` | var (non-secret) | feature flag, default on; leave unset for parity (explicit `1` also parity) |
| `FAULT_ALERT_EXTRA_RECIPIENTS` | withhold in staging | alerts disabled in staging |
| `GH_TOKEN` | script/CI only | CI only |
| `GITHUB_EVENT_NAME` | script/CI only | CI only |
| `GITHUB_EVENT_PATH` | script/CI only | CI only |
| `GITHUB_TOKEN` | script/CI only | CI only |
| `GOOGLE_APP_CLIENT_IDS` | withhold in staging | native-app token doors stay pointed at production |
| `GOOGLE_CLIENT_ID` | var (non-secret) | only together with the secret above |
| `GOOGLE_CLIENT_SECRET` | withhold in staging | Google sign-in needs staging redirect URIs registered first; until then leave unset |
| `GOOGLE_SITE_VERIFICATION` | var (non-secret) | leave unset on staging (see above) |
| `IMPACT_ACCOUNT_SID` | withhold in staging | affiliate/ingest disabled in staging |
| `IMPACT_AUTH_TOKEN` | withhold in staging | affiliate/ingest disabled in staging |
| `IMPACT_TICKETEK_CATALOG_ID` | withhold in staging | affiliate/ingest disabled in staging |
| `IN_PROCESS_SCHEDULER` | var (non-secret) — MUST stay unset | opts into the in-process scheduler (instrumentation.ts); setting it on staging would run jobs inside the app Worker, bypassing the cron allowlist. Never set on either staging Worker |
| `INTEL_ENC_KEY` | withhold in staging | intel cron disabled in staging |
| `LEGAL_ENTITY` | var (non-secret) | display/legal value; ABN decision still parked — do not invent |
| `NEON_STORAGE_BYTES` | script/CI only | ops accounting input |
| `NEXTAUTH_SECRET` | secret — `wrangler secret put` | **same value as AUTH_SECRET** (aliases for one secret; differing values sign/verify inconsistently). Expected env-check shared-value warning for this pair only |
| `NEXTAUTH_URL` | var (non-secret) | staging origin (same value as AUTH_URL) if set; never the production origin on staging |
| `NEXT_DIST_DIR` | not applicable on Cloudflare | platform/build var |
| `NEXT_OUTPUT_MODE` | not applicable on Cloudflare | platform/build var |
| `NEXT_PUBLIC_CLIENT_ERROR_TOKEN` | build-time (NEXT_PUBLIC) | leave UNSET for staging builds (client-error reporting off; CLIENT_ERROR_TOKEN likewise unset) |
| `NEXT_PUBLIC_OWNERSHIP_UI` | build-time (NEXT_PUBLIC) | staging build value `1` (explicit parity; code treats anything but `0` as on) |
| `NEXT_PUBLIC_SITE_URL` | build-time (NEXT_PUBLIC) | staging build value `https://vibepeep-staging.vibepeep-staging.workers.dev` (staging canonical origin; unset falls back to production origin) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | build-time (NEXT_PUBLIC) | leave UNSET for staging builds (hostname is not a Turnstile widget domain; pairs with withheld TURNSTILE_SECRET_KEY) |
| `NEXT_RUNTIME` | not applicable on Cloudflare | platform/build var |
| `NODE_ENV` | not applicable on Cloudflare | platform/build var |
| `OPS_BACKLOG_DRYRUN` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `OPS_BACKLOG_DRYRUN_PROD` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `OPS_DIGEST_SECRET` | secret — staging dummy | env-check fatal name, so staging gets a staging-only dummy random ≥16 chars, distinct from all other secrets; ops-digest cron stays disabled and the production value is never copied |
| `OPS_READ_TOKEN` | withhold in staging | ops read paths stay on production tooling |
| `OPS_RESOLVE_BACKLOG` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `OWNERSHIP_CODE_PEPPER` | secret — `wrangler secret put` | staging-only value |
| `OWNERSHIP_UI` | var (non-secret) | server ownership-UI flag; leave unset for parity (falls back to VENUE_MANAGEMENT, then NEXT_PUBLIC_OWNERSHIP_UI) |
| `OWNER_EMAIL` | var (non-secret) | only if owner-alerts is ever enabled; staging-safe recipient |
| `OZTIX_ALGOLIA_KEY` | withhold in staging | ingest disabled in staging |
| `PEEP_CDP` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `PEEP_URL` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `PORT` | not applicable on Cloudflare | platform/build var |
| `PRICE_REVALIDATE` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `PRICE_REVALIDATE_PROD` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `REPAIR_DRY` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `REPAIR_FROM` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `REPAIR_SKIP_RETAG` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `REPAIR_TO` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `RESEND_API_KEY` | withhold in staging | fallback sender; same rule as SMTP_PASS |
| `RESEND_FROM_EMAIL` | withhold in staging | with RESEND_API_KEY |
| `RESEND_WEBHOOK_SECRET` | withhold in staging | no Resend webhook points at staging |
| `RETAG_DRY` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `S3_ENDPOINT` | var (non-secret) | staging R2 endpoint |
| `S3_PUBLIC_BASE_URL` | var (non-secret) | staging public base; derivative URLs must not silently point at production media for writes |
| `SEED_ADMIN_EMAIL` | withhold in staging | seeding is a local/script act, not a Worker var |
| `SEED_ADMIN_PASSWORD` | withhold in staging | never on a deployed Worker |
| `SITE_URL` | var (non-secret) | staging origin (same value as AUTH_URL) if set; canonical resolution reads NEXT_PUBLIC_SITE_URL first |
| `SMTP_HOST` | var (non-secret) | only if/when a staging mail leg is approved |
| `SMTP_PASS` | withhold in staging | mail jobs disabled; production Yahoo credentials must never sit on staging |
| `SMTP_PORT` | var (non-secret) | only if/when a staging mail leg is approved |
| `SMTP_USER` | withhold in staging | with SMTP_PASS |
| `STRIPE_SECRET_KEY` | withhold in staging | payments dormant; no keys on staging |
| `STRIPE_WEBHOOK_SECRET` | withhold in staging | payments dormant |
| `SUPPORT_EMAIL` | var (non-secret) | display/contact value |
| `TICKETEK_FEED_AUTH` | withhold in staging | ingest disabled in staging |
| `TICKETEK_FEED_URL` | withhold in staging | ingest disabled in staging |
| `TICKETEK_IMAGES_ALLOWED` | var (non-secret) | harmless flag; set only if Ticketek ingest is ever enabled on staging |
| `TICKETMASTER_API_KEY` | withhold in staging | ingest disabled in staging |
| `TRIAL_PERIOD_DAYS` | var (non-secret) | leave unset (default 30); payments dormant on staging |
| `TURNSTILE_SECRET_KEY` | secret-class — withhold in staging | withhold (with NEXT_PUBLIC_TURNSTILE_SITE_KEY unset, Turnstile is cleanly off on staging); alternative is a staging-only test key pair if the contact form is under test — never the production secret |
| `VERCEL` | not applicable on Cloudflare | Vercel platform var; code paths reading it must degrade (audit in Phase 2) |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | not applicable on Cloudflare | Vercel platform var; code paths reading it must degrade (audit in Phase 2) |
| `VERCEL_ENV` | not applicable on Cloudflare | Vercel platform var; code paths reading it must degrade (audit in Phase 2) |
| `VERCEL_OIDC_TOKEN` | not applicable on Cloudflare | Vercel platform var; code paths reading it must degrade (audit in Phase 2) |
| `VENUE_MANAGEMENT` | var (non-secret) | legacy alias in the ownership-UI flag chain; leave unset |
| `VERCEL_URL` | not applicable on Cloudflare | Vercel platform var; only read for preview canonical origin under VERCEL_ENV=preview, which staging never sets |

## Phase 1 additions (not read by the app itself)

| Name | Class | Staging handling |
| --- | --- | --- |
| `CF_BUILD` | build-time only | `1` in the staging build environment only; gates every CF-only change in next.config.js. Never set on Vercel, never a Worker var/secret |
| `STAGING_GATE_SECRET` | secret — `wrangler secret put` | staging gate password, ≥16 chars, SAME value on app + cron Workers; unset/short = gate refuses everything (fail-closed). Owner-supplied via secure capture |
| `VIBEPEEP_ENV` | var (non-secret) | `staging` in wrangler.jsonc vars; arms the gate wrapper — any other value refuses every request |
