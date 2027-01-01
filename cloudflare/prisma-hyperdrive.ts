/**
 * Cloudflare Phase 1 — Prisma + Hyperdrive: WIRED (adapter leg,
 * 2 Jan 2027). This file is now a pointer, not the implementation.
 *
 * Where the wiring actually lives:
 *   - prisma/schema.prisma — generator `clientWorkerd`
 *     (prisma-client, engineType "client", runtime "workerd",
 *     output lib/generated/prisma, gitignored) alongside the
 *     Vercel `prisma-client-js` generator, same schema.
 *   - next.config.js — CF_BUILD=1 only: Turbopack alias
 *     '@prisma/client' -> lib/generated/prisma/client.ts, so the
 *     Worker bundle contains the Rust-free WASM-compiler client
 *     and no native query-engine binary. Vercel never sets
 *     CF_BUILD and keeps the native client.
 *   - lib/db-hyperdrive.ts — reads the HYPERDRIVE binding from
 *     OpenNext's request context and builds the client with
 *     @prisma/adapter-pg + pg. Binding present = Hyperdrive wins
 *     unconditionally; DATABASE_URL is withheld from the staging
 *     Worker and never consulted on the Workers path.
 *   - lib/db.ts / lib/ops/summary.ts — the two PrismaClient
 *     construction sites; both branch on the binding, otherwise
 *     the pre-leg DATABASE_URL construction verbatim. Clients are
 *     constructed lazily (first use), because the binding only
 *     exists inside a request context.
 *   - wrangler.jsonc — hyperdrive binding HYPERDRIVE ->
 *     0949374f65fa4007a89cd4848a8f8565 (Neon cloudflare-staging,
 *     query caching disabled, probe-verified 1 Jan 2027:
 *     event.count=146674, $transaction + pg_try_advisory_xact_lock).
 *
 * Version decision: Prisma 6.19.3 for this leg; 7.x is a separate
 * sized leg (adapter mandatory on Vercel too, prisma.config.ts,
 * generated-client imports across ~34 files, pool-semantics
 * change). Rationale + 7.x checklist: docs/cloudflare-prisma.md.
 * 6.x security support ended 19 Nov 2026, so the 7.x leg is a
 * production-cutover gate, not an optional tidy-up.
 *
 * Advisory locks: Hyperdrive pools in transaction mode —
 * pg_advisory_xact_lock inside an explicit transaction works
 * (probe-proven); session-level pg_advisory_lock / SET do not
 * survive pooling, the same constraint Neon PgBouncer already
 * imposes on the Vercel path.
 */

export {};
