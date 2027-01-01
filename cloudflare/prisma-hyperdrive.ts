/**
 * Cloudflare Phase 1 — Prisma + Hyperdrive wiring, READY TO BIND.
 *
 * Status: deliberately NOT imported by the app yet. The Vercel path
 * (lib/db.ts, native query engine, DATABASE_URL) is untouched, and
 * this file lives outside the Next.js build graph (excluded in
 * tsconfig.json) so the branch cannot break the Vercel build or the
 * typecheck ratchet before the database leg is proven.
 *
 * Why not wired yet — the Prisma version question is still open:
 *   - The app is on Prisma 6.7.0 (native Rust query engine, which
 *     cannot run on Workers).
 *   - The spike (leg 2) proved @prisma/adapter-pg + pg bundle, load
 *     and attempt TCP on Workers with Prisma 6.19.3, generator
 *     `prisma-client`, engineType "client", runtime "workerd" — on a
 *     3-model subset schema, NOT the real 114-model schema, and with
 *     no real query (needs the Neon staging branch + Hyperdrive).
 *   - Prisma 6.x security support ended 19 Nov 2026; the target is
 *     7.x. That migration (prisma.config.ts, driver adapter mandatory
 *     everywhere including Vercel during transition, generated-client
 *     import path app-wide, $use removal) is its own leg and is NOT
 *     done here.
 * So this module is the exact shape the wiring takes once the
 * version leg lands; binding it before then would ship an unproven
 * combination (6.7 client + adapter) to staging.
 *
 * Sequence gate (RED H1/H2): binding is the LAST step of the
 * runbook sequence — access gate verified on the DB-less deploy,
 * Neon branch created, Hyperdrive cache-disabled verified by API
 * readback, adapter leg landed, then bind. DATABASE_URL stays
 * withheld from the staging Worker until this leg proves whether
 * it is still needed alongside the Hyperdrive binding.
 *
 * To bind (after the Prisma >=6.16 / 7.x leg, in that leg's PR):
 *   1. yarn add @prisma/adapter-pg@<same version as prisma> pg
 *      (and @types/pg as a devDependency if types are wanted).
 *   2. Uncomment the hyperdrive block in wrangler.jsonc with the
 *      CACHE-DISABLED config ID (default Hyperdrive read caching is
 *      not invalidated on writes — auth hazard).
 *   3. In lib/db.ts clientFor(), branch on the binding:
 *        const env = getCloudflareContext().env  // @opennextjs/cloudflare
 *        if (env.HYPERDRIVE) return createHyperdrivePrisma(env.HYPERDRIVE)
 *      keeping the existing DATABASE_URL construction as the
 *      fallback so Vercel behaviour is byte-for-byte unchanged.
 *      Note the interactive/job two-client split in lib/db.ts: on
 *      Workers both clients share the one Hyperdrive pool; pool
 *      sizing moves from DATABASE_URL params (connection_limit,
 *      pool_timeout — see lib/db-url.ts) to the pg Pool config below.
 *   4. Audit the 4 advisory-lock files: Hyperdrive pools in
 *      transaction mode, so pg_advisory_xact_lock inside an explicit
 *      transaction is supported but session-level pg_advisory_lock
 *      is not (same for session SET; use SET LOCAL).
 *
 * The dynamic imports below use variable specifiers so this file
 * typechecks before the packages are installed; once step 1 lands,
 * replace them with static imports and delete this note.
 */

export interface HyperdriveBinding {
  connectionString: string;
}

interface PrismaClientLike {
  $disconnect(): Promise<void>;
  [key: string]: unknown;
}

export async function createHyperdrivePrisma(
  hyperdrive: HyperdriveBinding,
): Promise<PrismaClientLike> {
  const adapterPgSpecifier: string = "@prisma/adapter-pg";
  const clientSpecifier: string = "@prisma/client";
  const { PrismaPg } = await import(adapterPgSpecifier);
  const { PrismaClient } = await import(clientSpecifier);
  // PrismaPg accepts a pg PoolConfig; Hyperdrive owns the real
  // pooling to Neon, so the local pool stays small. max mirrors the
  // interactive/job split being collapsed onto one binding (step 3).
  const adapter = new PrismaPg({
    connectionString: hyperdrive.connectionString,
    max: 5,
  });
  return new PrismaClient({ adapter }) as PrismaClientLike;
}
