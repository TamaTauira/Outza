import 'server-only'
import { AsyncLocalStorage } from 'node:async_hooks'
import { PrismaClient } from '@prisma/client'
import { INTERACTIVE_CONNECTION_LIMIT, JOB_CONNECTION_LIMIT, POOL_TIMEOUT_SECONDS, pooledDatabaseUrl, primaryDatabaseUrl } from './db-url'
import { createHyperdriveClient, hyperdriveConnectionString } from './db-hyperdrive'

function clientFor(connectionLimit: number): PrismaClient {
  // Cloudflare Phase 1 (Prisma adapter leg): on Workers with the
  // HYPERDRIVE binding bound, connect through Hyperdrive via
  // @prisma/adapter-pg — DATABASE_URL is withheld there and is
  // neither required nor consulted. Everywhere else (Vercel,
  // local, build) the binding is absent and construction is the
  // pre-leg path below, unchanged. See lib/db-hyperdrive.ts.
  const hyperdrive = hyperdriveConnectionString()
  if (hyperdrive) return createHyperdriveClient(hyperdrive, connectionLimit)
  // F-13 / B-1 stage 1: prefer DATABASE_URL_RUNTIME (the least-privilege
  // runtime role) when it is set; primaryDatabaseUrl returns
  // DATABASE_URL untouched when it is not, so the fallback path is the
  // pre-split behaviour exactly. See lib/db-url.ts.
  const url = pooledDatabaseUrl(primaryDatabaseUrl(process.env), {
    connectionLimit,
    poolTimeoutSeconds: POOL_TIMEOUT_SECONDS,
  })
  return new PrismaClient(url ? { datasources: { db: { url } } } : undefined)
}

// One interactive client and one job client per warm instance
// (Fluid on Vercel, isolate on Workers). Refresh, the quality pass
// and the image pass run for minutes on the same process that
// serves event pages. They take the job client, via the async
// context below, so a long ingest cannot hold the connections page
// reads need. Both clients' sessions carry the database-side
// statement_timeout set on the role (see
// SERVER_STATEMENT_TIMEOUT_MS in lib/db-url.ts).
//
// Construction is lazy (first property access), not at import
// time: on Workers the Hyperdrive binding only exists inside a
// request context, so an import-time client could never see it —
// and constructing the native-engine client there would throw.
// PrismaClient does not connect in its constructor, so on Vercel
// deferring construction to first use changes only when the env
// is read, not connection behaviour. The real clients are cached
// on globalThis so dev HMR cannot leak pools, as before.
type ClientSlot = { client?: PrismaClient }

const globalForPrisma = globalThis as unknown as {
  prismaSlot?: ClientSlot
  jobPrismaSlot?: ClientSlot
}

const interactiveSlot: ClientSlot = globalForPrisma.prismaSlot ?? {}
const jobSlot: ClientSlot = globalForPrisma.jobPrismaSlot ?? {}
globalForPrisma.prismaSlot = interactiveSlot
globalForPrisma.jobPrismaSlot = jobSlot

function lazyClient(slot: ClientSlot, connectionLimit: number): PrismaClient {
  return new Proxy({} as PrismaClient, {
    get(_target, prop) {
      const client = (slot.client ??= clientFor(connectionLimit))
      const value = Reflect.get(client, prop, client)
      return typeof value === 'function' ? value.bind(client) : value
    },
    has(_target, prop) {
      const client = (slot.client ??= clientFor(connectionLimit))
      return Reflect.has(client, prop)
    },
  })
}

export const interactivePrisma = lazyClient(interactiveSlot, INTERACTIVE_CONNECTION_LIMIT)
export const jobPrisma = lazyClient(jobSlot, JOB_CONNECTION_LIMIT)

const jobContext = new AsyncLocalStorage<PrismaClient>()

export function prismaPool(): 'interactive' | 'job' {
  return jobContext.getStore() ? 'job' : 'interactive'
}

/** Run ingest / quality / image work on the job pool. Page handlers stay on the interactive client. */
export function runWithJobPrisma<T>(fn: () => Promise<T>): Promise<T> {
  return jobContext.run(jobPrisma, fn)
}

// Call sites keep `import { prisma }`. The delegate is resolved when the
// property is read, so a query started inside runWithJobPrisma uses the job
// client and a page request in another async context does not.
export const prisma = new Proxy(interactivePrisma, {
  get(target, prop) {
    const client = jobContext.getStore() ?? target
    const value = Reflect.get(client, prop, client)
    return typeof value === 'function' ? value.bind(client) : value
  },
}) as PrismaClient
