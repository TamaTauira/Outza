# Cloudflare Phase 1 — staging deploy runbook

Branch `cloudflare/phase1-staging`. Staging only: production stays
on Vercel, DNS does not move, no email is sent, nothing here touches
the production database. Approved by Tama 1 Jan 2027 (Phase 1 leg A:
wiring). Companion docs: `cloudflare-cron-mapping.md`,
`cloudflare-env-inventory.md`, `cloudflare-images.md`.

What this branch adds: `open-next.config.ts` (R2 ISR cache + DO
revalidation queue + DO sharded tag cache), `wrangler.jsonc` (app
Worker `vibepeep-staging`), `wrangler.cron.jsonc` +
`cloudflare/cron-worker.ts` (26 triggers, all disabled),
`cloudflare/prisma-hyperdrive.ts` (adapter wiring ready to bind,
not yet imported), `lib/sharp-stub.cjs` (CF-build-only), CF-gated
`next.config.js` changes, `cf:*` package scripts, tsconfig/gitignore
exclusions. The Vercel build is unaffected: every behavioural change
is gated on `CF_BUILD=1`, which Vercel never sets.

## Prerequisites (owner steps, in order)

1. **Confirm `.env.example` values are placeholders** (spike
   potential-Critical, still open). Nothing in this branch reads
   that file, but it gates any wider sharing of the repo.
2. **Workers Paid (US$5/month)** on the Cloudflare account. Required
   for bundle size (>3 MiB gzip), SSR CPU, and 26 cron triggers.
3. **Cloudflare API token** for wrangler, created by Tama and stored
   through the secure connector/vault flow (never in git, never in
   chat): Workers Scripts Edit + R2 Edit + Queues Edit + Account
   Settings Read, scoped to the one account.
4. **Neon staging branch** (e.g. `cloudflare-staging`) branched from
   production, and its **direct** connection string. Then a
   **Hyperdrive config** in the Cloudflare dashboard pointing at
   that branch with **query caching disabled**; keep the config ID
   for the commented block in `wrangler.jsonc`. Until the Prisma
   version leg lands, the app instead reads the staging-branch URL
   from the `DATABASE_URL` Worker secret — either way, staging data
   only, never the production URL.
5. **Say-so on the Yahoo SMTP test send** (spike leg 3) before any
   mail credential is set on staging. Not needed for this deploy:
   mail jobs are disabled and mail secrets are withheld.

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

## Secrets (names only — see cloudflare-env-inventory.md)

Minimum for a first staging boot. Values are staging-only; mail,
payments, ingest and Google secrets are withheld by design.

```bash
wrangler secret put DATABASE_URL        # Neon staging-branch URL
wrangler secret put AUTH_SECRET         # staging-only
wrangler secret put NEXTAUTH_SECRET     # staging-only
wrangler secret put CRON_SECRET         # staging-only, >=16 chars
wrangler secret put CRON_SECRET --config wrangler.cron.jsonc   # same value
# Optional, only when the corresponding surface is being tested:
# wrangler secret put COMMUNITY_CODE_PEPPER
# wrangler secret put OWNERSHIP_CODE_PEPPER
# wrangler secret put CLIENT_ERROR_TOKEN
# wrangler secret put AWS_ACCESS_KEY_ID        # staging-bucket R2 token
# wrangler secret put AWS_SECRET_ACCESS_KEY
```

## Deploy sequence

```bash
yarn cf:deploy:staging        # CF_BUILD=1 opennextjs-cloudflare build && wrangler deploy
yarn cf:cron:deploy:staging   # cron Worker, all 26 jobs disabled
```

Expected app URL:
`https://vibepeep-staging.vibepeep-staging.workers.dev`
(subdomain created during the spike). Cron health:
`https://vibepeep-staging-cron.vibepeep-staging.workers.dev/health`
must report `"enabled": []`.

## Smoke checks (descriptive User-Agent — workers.dev Browser
Integrity Check blocks default automation UAs)

```bash
UA="vibepeep-staging-smoke/1.0"
BASE=https://vibepeep-staging.vibepeep-staging.workers.dev
curl -sI -A "$UA" $BASE/ | head -20          # 200; note x-nextjs-cache
curl -sI -A "$UA" $BASE/local                # 200
curl -sI -A "$UA" $BASE/login                # 200
curl -s  -A "$UA" $BASE/api/health           # healthy once DB bound
# Middleware origin check (proxy.ts): cross-origin POST must 403
curl -s -A "$UA" -X POST -H "Origin: https://evil.example" $BASE/api/health
# ISR: repeat GET / and confirm x-nextjs-cache: HIT from the R2 cache
```

Then watch `wrangler tail` (both Workers) through one cron firing
boundary (e.g. minute 22) and confirm the cron Worker logs
`disabled, no-op` lines and nothing else.

## Rollback

Production is untouched throughout, so rollback is deletion:

```bash
wrangler delete --config wrangler.cron.jsonc
wrangler delete --config wrangler.jsonc
# Optional, only if abandoning staging entirely:
wrangler r2 bucket delete vibepeep-staging-cache
wrangler queues delete vibepeep-staging-cron
wrangler queues delete vibepeep-staging-cron-dlq
```

Vercel keeps serving production; Neon production data never moved.

## Probe worker cleanup (spike leftovers)

The spike left two public probe Workers running. Delete them once
Phase 1 staging is up (or immediately — nothing depends on them):

```bash
wrangler delete --name vibepeep-prisma-probe
wrangler delete --name vibepeep-smtp-probe
```

## NOT TESTED in leg A (do not claim otherwise)

- Deployed staging URL (needs the owner token above); leg A
  verifies build + local workerd preview only.
- Real Prisma query/transaction/advisory lock via Hyperdrive to the
  Neon staging branch (needs prerequisites 4 + the Prisma version
  leg; 6.7 native engine cannot run on Workers, target 7.x).
- ISR revalidation cycle end-to-end on Cloudflare (R2 cache + DO
  queue + tag cache firing on a real revalidate), auth flows,
  visual parity, upload-route sharp-stub degradation.
- Yahoo SMTP AUTH/send from Workers (owner say-so pending).
- Cron consumer calling the app with a job enabled (all disabled
  by design; first enable is its own reviewed step).
