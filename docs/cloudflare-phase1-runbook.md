# Cloudflare Phase 1 — staging deploy runbook

Branch `cloudflare/phase1-staging`. Staging only: production stays
on Vercel, DNS does not move, no email is sent, nothing here touches
the production database. Approved by Tama 1 Jan 2027 (Phase 1 leg A:
wiring). Amended same day per RED review (H1–H3, M1–M7, L1–L3) and
BLUE env-inventory addendum. Companion docs:
`cloudflare-cron-mapping.md`, `cloudflare-env-inventory.md`,
`cloudflare-images.md`. Owner-facing steps mirror this sequence in
`OWNER-STEPS.md` (kept outside the branch).

What this branch adds: `open-next.config.ts` (R2 ISR cache + DO
revalidation queue + DO sharded tag cache),
`cloudflare/staging-worker.ts` (fail-closed access gate + noindex
wrapper, the app Worker's entrypoint), `wrangler.jsonc` (app Worker
`vibepeep-staging`), `wrangler.cron.jsonc` +
`cloudflare/cron-worker.ts` (26 triggers, all disabled, gated
`/health`), `cloudflare/prisma-hyperdrive.ts` (pointer to the wired
adapter leg; implementation in `lib/db-hyperdrive.ts`,
decision record `docs/cloudflare-prisma.md`), `lib/sharp-stub.cjs` (CF-build-only),
CF-gated `next.config.js` changes (sharp alias, unoptimized images,
noindex-everywhere), `cloudflare/assets-headers` (asset noindex),
`cf:*` package scripts, `tsconfig.cloudflare.json`, tsconfig/
gitignore exclusions. The Vercel build is unaffected: every
behavioural change is gated on `CF_BUILD=1`, which Vercel never
sets, and the gate wrapper only exists in the Cloudflare entrypoint.

## The one sequence (do not reorder)

The Neon staging branch is a clone of production data, password
hashes included. Everything below exists so that clone is never
reachable from a public, indexable hostname.

1. **Gate first, DB-less.** Deploy the app + cron Workers with no
   database bound and no `DATABASE_URL` secret. The gate wrapper
   refuses every request (503) until `STAGING_GATE_SECRET` is set,
   then demands Basic auth (`staging` / gate secret) or the
   `x-staging-gate` header, and stamps `X-Robots-Tag: noindex,
   nofollow` on every response. Verify: unauthenticated = 401,
   authenticated = 200, noindex header present, cron `/health`
   gated the same way and reporting `"enabled": []`. A DB-less
   deploy before the gate secret exists is allowed and safe
   (fail-closed); it is the only deploy allowed before gate
   verification. Cloudflare Access in front of the workers.dev
   hostname is the recommended second layer (owner step); it does
   not replace the in-Worker gate, which also covers
   service-binding calls Access cannot see.
2. **Neon branch.** Create `cloudflare-staging` off production
   (owner step). Creating the branch binds nothing; the clone sits
   in Neon, unreachable from staging, until step 5.
3. **Hyperdrive, cache-disabled, verified.** Create the Hyperdrive
   config against the branch's DIRECT connection string (no
   `-pooler`), query caching disabled. Verify caching is actually
   disabled by API readback of the config — the dashboard form may
   not offer the toggle, and an assumed-disabled cache is the
   auth read-after-write hazard this step exists to prevent.
   Nothing binds to the config yet.
4. **Prisma adapter leg.** Landed on this branch 2 Jan 2027
   (Prisma 6.19.3 dual-generator + adapter-pg wiring,
   `docs/cloudflare-prisma.md`); exact-head CI green before
   merge (pre-merge gate below). Prisma 7.x remains its own
   leg and a production-cutover gate.
5. **Bind.** Done in config: `wrangler.jsonc` carries the
   `HYPERDRIVE` binding (verified config ID); no
   `DATABASE_URL` secret is set or needed. Next deploy runs
   the smoke checks including `/api/health` turning 200.

Forbidden at every step before 5: binding the Neon clone, setting
`DATABASE_URL` on either Worker, enabling any cron job, setting
mail/payment/ingest credentials, accepting uploads.

## Prerequisites (owner steps, in order — mirrors OWNER-STEPS.md)

1. **Confirm `.env.example` values are placeholders** (spike
   potential-Critical, still open). Nothing in this branch reads
   that file, but it gates any wider sharing of the repo.
2. **Workers Paid (US$5/month)** on the Cloudflare account.
   Required for CPU (Free 10 ms/request vs ~68 ms sign-in
   hashing), 26 cron triggers (Free 5), and ~90 env vars (Free
   64). NOT for bundle size: the Worker limit is 64 MiB on all
   plans since Sep 2026, so the ~24 MB bundle fits Free too.
3. **Cloudflare API token** for wrangler, created by Tama, handed
   over via the secure capture flow (never in git, never in
   chat). Permissions — this list and OWNER-STEPS.md Step 3 are
   the same list; change both or neither:
   - Account → Workers Scripts → Edit
   - Account → Workers R2 Storage → Edit
   - Account → Queues → Edit
   - Account → Hyperdrive → Edit
   - Account → Account Settings → Read
   - Account → Workers Tail → Read
   No KV, no D1 (tag cache is Durable Objects; nothing here uses
   KV/D1 — re-add only in the leg that proves a need), no Zone
   permissions (workers.dev needs none). **TTL 30 days**, then
   rotate or revoke; Phase 1 does not need a longer-lived token.
   **Blast radius, plainly:** these permissions are account-wide
   and cannot be scoped to one Worker or bucket. Workers Scripts
   Edit can deploy or delete every Worker in the account; R2 Edit
   can read and delete objects in every bucket, including the
   production media bucket; Queues/Hyperdrive Edit likewise.
   The controls are the 30-day TTL, vault-only storage, and
   revocation when Phase 1 ends — not scoping, because Cloudflare
   does not offer finer scoping for these.
4. **Gate secret + DB-less deploy.** Tama supplies the staging
   gate password via secure capture; it is set as
   `STAGING_GATE_SECRET` on both Workers after the first deploy
   (see Secrets for ordering). Optional-but-recommended before
   step 5 of the sequence: Cloudflare Access application on the
   staging hostname (owner dashboard step, email one-time PIN).
5. **Neon staging branch + Hyperdrive config ID** (sequence steps
   2–3). The connection string goes Neon → Cloudflare form only;
   only the config ID comes back.
6. **Say-so on the Yahoo SMTP test send** before any mail
   credential is set on staging. Not needed for this deploy: mail
   jobs are disabled and mail secrets are withheld.

## One-time resource creation

```bash
wrangler r2 bucket create vibepeep-staging-cache
wrangler queues create vibepeep-staging-cron
wrangler queues create vibepeep-staging-cron-dlq
```

## Dependencies

`@opennextjs/cloudflare` and `wrangler` are intentionally **not**
added to `package.json` in this leg: adding them without
regenerating `yarn.lock` breaks CI's `yarn install --immutable`.
Install them in the deploy environment (versions proven in the
spike), or land them with a regenerated lockfile in the dependency
leg:

```bash
npm install --no-save @opennextjs/cloudflare@1.21.2 wrangler@^4.177.0
```

## Build-time values (NEXT_PUBLIC_* — baked in, rebuild to change)

Set these in the build environment for every staging build
(`yarn cf:build` / `cf:deploy:staging`). Names and staging values;
none is secret:

```bash
NEXT_PUBLIC_SITE_URL=https://vibepeep-staging.vibepeep-staging.workers.dev
#   Staging canonical origin. Without it, canonical/OG/sitemap
#   URLs fall back to the production origin — wrong for parity
#   checks and an indexing footgun on a gated clone.
NEXT_PUBLIC_OWNERSHIP_UI=1
#   Explicit parity value (code treats anything but "0" as on).
# NEXT_PUBLIC_TURNSTILE_SITE_KEY — leave UNSET. The staging
#   hostname is not a Turnstile widget domain; unset (with
#   TURNSTILE_SECRET_KEY also withheld) disables Turnstile on
#   staging cleanly. A staging test key pair is the alternative
#   if the contact form itself is under test.
# NEXT_PUBLIC_CLIENT_ERROR_TOKEN — leave UNSET (client-error
#   reporting off on staging; CLIENT_ERROR_TOKEN likewise unset).
```

Server-side URL vars take the same staging origin when set
(`SITE_URL`, `AUTH_URL`, `NEXTAUTH_URL` — see env inventory);
`NEXT_PUBLIC_SITE_URL` above is the one canonical resolution
reads first.

## Secrets (names only — see cloudflare-env-inventory.md)

Minimum for the DB-less staging boot. `DATABASE_URL` is
deliberately absent: withheld until the Prisma adapter leg lands
and proves what it needs (sequence step 5). Mail, payments,
ingest, Google/Apple and storage credentials are withheld by
design.

Env-check reconciliation (`lib/env-check.ts`): the boot-fatal set
is `DATABASE_URL` (present), `CRON_SECRET` and
`OPS_DIGEST_SECRET` (present, ≥16 chars), and at least one of
`AUTH_SECRET`/`NEXTAUTH_SECRET` (≥16). The throw only arms when
`VERCEL_ENV=production`, which staging must never set — on
Cloudflare the check warns and never throws, so a withheld
`DATABASE_URL` is a logged warning, not a crash, and DB-backed
routes fail until the bind. Every other fatal name gets a real
staging value or a staging-safe dummy, exactly:

| Name | Staging value |
| --- | --- |
| `STAGING_GATE_SECRET` | Real staging gate password (owner-supplied), ≥16 chars, BOTH Workers |
| `AUTH_SECRET` | Staging-only random, ≥16 chars |
| `NEXTAUTH_SECRET` | **The same value as `AUTH_SECRET`** — they are aliases for one secret; different values sign/verify sessions inconsistently across code paths that read different aliases. (Env-check will warn `AUTH_SECRET+NEXTAUTH_SECRET` share a value; that one pair is expected — ignore it, no other pair may share.) |
| `CRON_SECRET` | Staging-only random, ≥16 chars, BOTH Workers, same value |
| `OPS_DIGEST_SECRET` | Staging-only dummy random, ≥16 chars, distinct from every other secret (ops-digest cron stays disabled; this exists only to satisfy env-check without copying production) |
| `DATABASE_URL` | **Withheld** until sequence step 5 (see above) |

Ordering (wrangler 4, verified against current docs):
`wrangler secret put` on a Worker that has never been deployed
offers to create a placeholder Worker interactively — do not rely
on that in scripted runs. Deploy first (the gate fail-closes with
503 until its secret exists, so the window is safe), then put
secrets; each `secret put` creates a new version and deploys it
immediately, so the gate opens on the `STAGING_GATE_SECRET` put.
A later `wrangler deploy` leaves secrets in place. Never declare
a secret's name in `vars`: deploying a var with a secret's name
replaces and deletes the secret.

```bash
yarn cf:deploy:staging        # DB-less, gate fail-closed (503)
yarn cf:cron:deploy:staging   # cron Worker, all 26 jobs disabled
wrangler secret put STAGING_GATE_SECRET
wrangler secret put STAGING_GATE_SECRET --config wrangler.cron.jsonc
wrangler secret put AUTH_SECRET
wrangler secret put NEXTAUTH_SECRET   # same value as AUTH_SECRET
wrangler secret put CRON_SECRET
wrangler secret put CRON_SECRET --config wrangler.cron.jsonc
wrangler secret put OPS_DIGEST_SECRET # staging dummy, distinct
# Optional, only when the corresponding surface is being tested:
# wrangler secret put COMMUNITY_CODE_PEPPER
# wrangler secret put OWNERSHIP_CODE_PEPPER
# wrangler secret put CLIENT_ERROR_TOKEN
# AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY stay UNSET until the
# upload/sharp degradation leg proves out (pre-enable gates).
```

## Smoke checks (descriptive User-Agent — workers.dev Browser
Integrity Check blocks default automation UAs)

GET, not HEAD, for page/ISR checks: HEAD responses carry no body
and do not prove the page rendered or the ISR cache served it.
(The one HEAD in this system is OpenNext's internal revalidation,
which is not a smoke check.)

```bash
UA="vibepeep-staging-smoke/1.0"
BASE=https://vibepeep-staging.vibepeep-staging.workers.dev
CRON=https://vibepeep-staging-cron.vibepeep-staging.workers.dev
# Gate: unauthenticated must 401 with noindex; never 200.
curl -s -A "$UA" -o /dev/null -w "%{http_code}\n" $BASE/
curl -s -A "$UA" -D - $BASE/ -o /dev/null | grep -i "x-robots-tag"  # noindex, nofollow
# Authenticated (gate header; browsers use Basic staging/<secret>):
curl -s -A "$UA" -H "x-staging-gate: $STAGING_GATE_SECRET" $BASE/ -o /dev/null -w "%{http_code}\n"
curl -s -A "$UA" -H "x-staging-gate: $STAGING_GATE_SECRET" $BASE/local -o /dev/null -w "%{http_code}\n"
curl -s -A "$UA" -H "x-staging-gate: $STAGING_GATE_SECRET" $BASE/login -o /dev/null -w "%{http_code}\n"
# Health: 503 {"status":"unhealthy"} is CORRECT while DB-less;
# 200 {"status":"healthy"} only after sequence step 5 (bind).
curl -s -A "$UA" -H "x-staging-gate: $STAGING_GATE_SECRET" $BASE/api/health
# Cron health: gated; unauthenticated 401, authenticated enabled [].
curl -s -A "$UA" $CRON/health -o /dev/null -w "%{http_code}\n"
curl -s -A "$UA" -H "x-staging-gate: $STAGING_GATE_SECRET" $CRON/health
# Middleware origin check (proxy.ts): cross-origin POST must 403
# (authenticated, so the gate is not what refuses it).
curl -s -A "$UA" -H "x-staging-gate: $STAGING_GATE_SECRET" -X POST -H "Origin: https://evil.example" $BASE/api/health
# ISR: repeat authenticated GET / and confirm x-nextjs-cache: HIT
# from the R2 cache on the second response.
curl -s -A "$UA" -H "x-staging-gate: $STAGING_GATE_SECRET" -D - $BASE/ -o /dev/null | grep -i "x-nextjs-cache"
curl -s -A "$UA" -H "x-staging-gate: $STAGING_GATE_SECRET" -D - $BASE/ -o /dev/null | grep -i "x-nextjs-cache"
```

Then watch `wrangler tail` (both Workers) through one cron firing
boundary (e.g. minute 22) and confirm the cron Worker logs
`disabled, no-op` lines and nothing else.

## Pre-enable / pre-parity gates (RED M1, M3, M4, M5)

None of these blocks the DB-less deploy; each blocks the thing it
names. Do not waive by silence.

- **M1 — queue idempotency, per job class, before enabling.**
  The cron queue retries (max 3) and the consumer re-GETs the app
  route; a job that sends mail (or writes) and then 5xx/times out
  will run again. Before ANY job path joins
  `CRON_ENABLED_PATHS`, prove that job's idempotency under a
  forced retry — email class first and strictest (digest/
  watchlist/reminders must dedupe on their sent-logs, proven by a
  double-fire test against the staging branch, not by reading
  code). Ingest/db-write classes need the same proof for their
  write paths. One job at a time, evidence in the enable change.
- **M3 — uploads stay off staging until sharp degradation is
  proven.** The two upload routes receive the throwing sharp stub
  under CF_BUILD; until their error handling is verified to
  degrade cleanly (own leg, real files, staging bucket), do not
  set `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` on staging and
  do not accept or test uploads there. See
  `docs/cloudflare-images.md`.
- **M4 — exact-head CI green before any main merge.** This branch
  (and the adapter/dependency legs after it) merges to main only
  with CI green on the exact head commit being merged — not a
  nearby commit, not a local build. Leg A's local build was on a
  neighbouring tree; that is not merge evidence.
- **M5 — typecheck the Worker code.** `cloudflare/` is excluded
  from the app tsconfig; `yarn cf:typecheck`
  (`tsconfig.cloudflare.json`) covers it. Run it in every change
  touching `cloudflare/`; wiring it into CI is part of the
  dependency leg (with the lockfile), before parity sign-off.

## Rollback

Production is untouched throughout, so rollback is deletion.
Order matters: delete the cron Worker before its queues (a queue
with a consumer attached refuses deletion), and expect the R2
bucket delete to FAIL while ISR cache objects exist — empty it
first (dashboard, or scripted object deletes) or simply leave the
bucket; it costs ~nothing and rollback does not require its
deletion. Deleting Workers does not delete the Neon branch or the
Hyperdrive config; remove those in their consoles if abandoning
staging entirely (branch deletion does not touch production).

```bash
wrangler delete --config wrangler.cron.jsonc
wrangler delete --config wrangler.jsonc
# Optional, only if abandoning staging entirely:
wrangler queues delete vibepeep-staging-cron-dlq
wrangler queues delete vibepeep-staging-cron
# Fails while non-empty — empty first or leave it (see above):
wrangler r2 bucket delete vibepeep-staging-cache
```

Vercel keeps serving production; Neon production data never moved.

## Probe workers (spike leftovers) — CLOSED

`vibepeep-prisma-probe` and `vibepeep-smtp-probe` were deleted and
verified 404 (Phase 1 leg C, 1 Jan 2027). Nothing to do; do not
recreate public probe Workers. Any future probe runs behind the
staging gate or not at all.

## NOT TESTED in leg A (do not claim otherwise)

- Deployed staging URL (needs the owner token above); leg A
  verifies build + local workerd preview only. The RED-fix
  amendment re-verifies gate/noindex/cron-health behaviour in
  local preview; deployed behaviour is still NOT TESTED.
- Real Prisma query/transaction/advisory lock via Hyperdrive to
  the Neon staging branch (sequence steps 2–5; 6.7 native engine
  cannot run on Workers, target 7.x).
- ISR revalidation cycle end-to-end on Cloudflare (R2 cache + DO
  queue + tag cache firing on a real revalidate — including the
  gate wrapper's internal-revalidation exception against a real
  DO firing), auth flows, visual parity, upload-route sharp-stub
  degradation.
- Yahoo SMTP AUTH/send from Workers (owner say-so pending).
- Cron consumer calling the app with a job enabled (all disabled
  by design; first enable is its own reviewed step, M1 gate).
- Cloudflare Access layer (owner dashboard step, not yet done).
