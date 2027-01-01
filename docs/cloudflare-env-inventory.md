# Cloudflare Phase 1 — staging env var inventory (names only)

Every `process.env` name read by the app at the Phase 1 base
(89 names, grepped from source; values are never recorded
here or anywhere in this branch). `.env.example` values were not
read — the owner question on whether they are placeholders is still
pending, and this inventory does not depend on it.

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

| Name | Class | Staging action |
| --- | --- | --- |
| `ACCESSIBILITY_EMAIL` | var (non-secret) | display/contact value |
| `AI_GATEWAY_API_KEY` | withhold in staging | Vercel AI Gateway coupling; replace with direct provider key in its own leg |
| `AI_GATEWAY_MODEL` | var (non-secret) | with the AI leg above |
| `AI_GATEWAY_SPEND_USD` | var (non-secret) | with the AI leg above |
| `AUTH_SECRET` | secret — `wrangler secret put` | staging-only value (sessions must not cross environments) |
| `AUTH_SMOKE_BASE` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `AWS_ACCESS_KEY_ID` | secret — `wrangler secret put` | read via the AWS SDK default credential chain (lib/aws-config.ts sets no explicit credentials); staging R2 token scoped to the staging bucket only |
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
| `DATABASE_URL` | secret — `wrangler secret put` | Neon **staging branch** URL only, until Hyperdrive binding lands; never production |
| `DATABASE_URL_READONLY` | withhold in staging | ops/read paths stay on production tooling |
| `DATABASE_URL_RUNTIME` | secret — `wrangler secret put` | only if the least-privilege runtime role is replicated on the staging branch |
| `EMAIL_FROM` | var (non-secret) | staging sender identity only, if mail is ever enabled |
| `EMAIL_TEST_INBOX` | var (non-secret) | test-inbox routing for any future staging mail proof |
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
| `INTEL_ENC_KEY` | withhold in staging | intel cron disabled in staging |
| `LEGAL_ENTITY` | var (non-secret) | display/legal value; ABN decision still parked — do not invent |
| `NEON_STORAGE_BYTES` | script/CI only | ops accounting input |
| `NEXTAUTH_SECRET` | secret — `wrangler secret put` | staging-only value, same as AUTH_SECRET handling |
| `NEXT_DIST_DIR` | not applicable on Cloudflare | platform/build var |
| `NEXT_OUTPUT_MODE` | not applicable on Cloudflare | platform/build var |
| `NEXT_PUBLIC_CLIENT_ERROR_TOKEN` | build-time (NEXT_PUBLIC) | set at build time for the staging build; value is public by design |
| `NEXT_PUBLIC_OWNERSHIP_UI` | build-time (NEXT_PUBLIC) | set at build time for the staging build; value is public by design |
| `NEXT_PUBLIC_SITE_URL` | build-time (NEXT_PUBLIC) | set at build time for the staging build; value is public by design |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | build-time (NEXT_PUBLIC) | set at build time for the staging build; value is public by design |
| `NEXT_RUNTIME` | not applicable on Cloudflare | platform/build var |
| `NODE_ENV` | not applicable on Cloudflare | platform/build var |
| `OPS_BACKLOG_DRYRUN` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `OPS_BACKLOG_DRYRUN_PROD` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `OPS_DIGEST_SECRET` | withhold in staging | ops-digest cron disabled in staging |
| `OPS_READ_TOKEN` | withhold in staging | ops read paths stay on production tooling |
| `OPS_RESOLVE_BACKLOG` | script/CI only | not read by the deployed Worker path in Phase 1 |
| `OWNERSHIP_CODE_PEPPER` | secret — `wrangler secret put` | staging-only value |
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
| `VERCEL` | not applicable on Cloudflare | Vercel platform var; code paths reading it must degrade (audit in Phase 2) |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | not applicable on Cloudflare | Vercel platform var; code paths reading it must degrade (audit in Phase 2) |
| `VERCEL_ENV` | not applicable on Cloudflare | Vercel platform var; code paths reading it must degrade (audit in Phase 2) |
| `VERCEL_OIDC_TOKEN` | not applicable on Cloudflare | Vercel platform var; code paths reading it must degrade (audit in Phase 2) |
