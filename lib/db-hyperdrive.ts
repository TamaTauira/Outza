import 'server-only'
import { PrismaClient } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'

/**
 * Cloudflare Phase 1 — Prisma over Hyperdrive (adapter leg).
 *
 * On Workers, OpenNext sets the request's Cloudflare context on
 * `globalThis[Symbol.for('__cloudflare-context__')]` (an
 * AsyncLocalStorage-backed getter installed by the OpenNext worker
 * entrypoint; the same symbol `@opennextjs/cloudflare`'s
 * `getCloudflareContext()` reads). Reading the symbol directly
 * keeps `@opennextjs/cloudflare` out of the app import graph, so
 * the Vercel bundle gains no Cloudflare runtime code: there the
 * symbol is simply absent and every caller falls back to the
 * pre-leg DATABASE_URL construction, unchanged.
 *
 * The context only exists inside a request (module top level sees
 * `undefined`), which is why lib/db.ts constructs its clients
 * lazily on first use rather than at import time.
 *
 * When the HYPERDRIVE binding is present it wins unconditionally:
 * DATABASE_URL is withheld from the staging Worker and must never
 * be required — or honoured — on the Workers path, so a stray
 * secret cannot silently point staging at a direct connection.
 * Hyperdrive owns the real pooling to Neon (cache-disabled config,
 * verified by readback before binding — see
 * docs/cloudflare-phase1-runbook.md); the local pg pool below only
 * bounds how many connections one isolate holds open to Hyperdrive,
 * mirroring the interactive/job split sizes from lib/db-url.ts.
 *
 * Advisory locks: Hyperdrive pools in transaction mode, so
 * `pg_advisory_xact_lock` inside an explicit transaction works
 * (proven by the 1 Jan probe) but session-level
 * `pg_advisory_lock` / session `SET` do not survive pooling —
 * same constraint Neon PgBouncer already imposes on Vercel.
 */

interface HyperdriveBinding {
  connectionString: string
}

interface CloudflareRequestContext {
  env?: {
    HYPERDRIVE?: HyperdriveBinding
    [key: string]: unknown
  }
}

const CLOUDFLARE_CONTEXT_SYMBOL = Symbol.for('__cloudflare-context__')

/** Hyperdrive connection string when running on Workers with the
 *  binding bound; `undefined` everywhere else (Vercel, local dev,
 *  build-time/static generation, DB-less staging). Never throws:
 *  a malformed context must degrade to the DATABASE_URL path, not
 *  take page reads down with it. */
export function hyperdriveConnectionString(): string | undefined {
  try {
    const context = (globalThis as Record<symbol, unknown>)[
      CLOUDFLARE_CONTEXT_SYMBOL
    ] as CloudflareRequestContext | undefined
    const connectionString = context?.env?.HYPERDRIVE?.connectionString
    return typeof connectionString === 'string' && connectionString.length > 0
      ? connectionString
      : undefined
  } catch {
    return undefined
  }
}

/** Prisma client backed by @prisma/adapter-pg + pg through
 *  Hyperdrive. In a CF_BUILD the '@prisma/client' import above is
 *  aliased to the Rust-free generated client (next.config.js);
 *  this constructor is only reached when the binding exists, so
 *  the Vercel (native engine) client is never constructed with an
 *  adapter. `connectionLimit` mirrors the pool sizes the Vercel
 *  path encodes in the DATABASE_URL (lib/db-url.ts);
 *  connectionTimeoutMillis mirrors its connect_timeout=15 /
 *  pool_timeout budget. */
export function createHyperdriveClient(
  connectionString: string,
  connectionLimit: number,
): PrismaClient {
  const adapter = new PrismaPg({
    connectionString,
    max: connectionLimit,
    connectionTimeoutMillis: 15_000,
  })
  return new PrismaClient({ adapter })
}
