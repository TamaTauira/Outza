import type { PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'

/** A query gave up because the pool was full or the statement was cancelled. */
export function isDbSaturation(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== 'object' || depth > 4) return false
  const code = 'code' in err ? String((err as { code?: unknown }).code) : ''
  if (code === 'P2024' || code === 'P2028' || code === 'P1001' || code === 'P1008' || code === 'P1017') return true
  const message = err instanceof Error ? err.message : String(err)
  if (/Timed out fetching a new connection|connection pool|statement timeout|canceling statement due to statement timeout|Unable to start a transaction|Transaction API error/i.test(message)) return true
  return 'cause' in err && isDbSaturation((err as { cause?: unknown }).cause, depth + 1)
}

/**
 * The server-side form of withStatementTimeout, for the seo-server read
 * paths: the caller's budget is enforced by Postgres itself, not only by
 * the client race.
 *
 * The work runs in one interactive transaction opened through the
 * `prisma` proxy, so the proxy's own client selection still applies —
 * $transaction is read through the proxy's get trap and bound to the
 * client the AsyncLocalStorage context selects (the job client inside
 * runWithJobPrisma, the interactive client everywhere else); the
 * transaction client the callback receives belongs to that same client.
 * Inside the transaction, SET LOCAL statement_timeout = budget makes
 * Postgres cancel a statement that reaches the budget (error 57014,
 * "canceling statement due to statement timeout") and roll the
 * transaction back, reclaiming the Neon backend at the budget instead
 * of at the 30s role cap — the abandoned-statement pile-up behind the
 * December saturation loop. SET LOCAL is transaction-scoped, so it
 * cannot leak to another pooled client through the PgBouncer
 * transaction pooler, and it dies with the transaction either way.
 *
 * The outer Promise.race at the same budget is kept: it bounds the
 * time spent WAITING for the transaction to start (pool queue /
 * maxWait), before any SET LOCAL could be issued, exactly as
 * withStatementTimeout bounds a plain read.
 *
 * Prisma's own transaction limits are set so they can never fire
 * first: maxWait mirrors the pools' pool_timeout (15s, lib/db-url.ts)
 * and the transaction timeout sits at 60s — comfortably above the
 * largest budget any caller passes (the totals warm's 25s) — because
 * the statement's own SET LOCAL, not Prisma, is what ends slow work.
 *
 * Saturation classification needs no change: a Postgres cancellation
 * surfaces with the message "canceling statement due to statement
 * timeout", which isDbSaturation's message pattern already matches
 * (it also matches the bare "statement timeout" of the race error).
 */
const SERVER_TIMEOUT_TRANSACTION_TIMEOUT_MS = 60_000
const SERVER_TIMEOUT_TRANSACTION_MAX_WAIT_MS = 15_000

export async function withServerStatementTimeout<T>(timeoutMs: number, run: (db: PrismaClient) => Promise<T>): Promise<T> {
  const budget = Math.max(1, Math.floor(timeoutMs))
  const work = prisma.$transaction(
    async (tx) => {
      // budget is a floored integer computed above, never caller text.
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${budget}`)
      return run(tx as unknown as PrismaClient)
    },
    { maxWait: SERVER_TIMEOUT_TRANSACTION_MAX_WAIT_MS, timeout: SERVER_TIMEOUT_TRANSACTION_TIMEOUT_MS },
  )
  // A lost race leaves `work` running until Postgres cancels its
  // statement at the budget; its eventual rejection is expected and
  // must never surface as an unhandled rejection.
  work.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('statement timeout')
      err.name = 'DbSaturationError'
      reject(err)
    }, budget)
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Stop waiting for a query after `timeoutMs`. An interactive transaction cannot
 * be used here: through the Neon pooler it can stay open until the platform
 * kills the function, which is what held /api/cron/price-enrich for 300s.
 * The caller gets the timeout. A query that already has a connection still
 * ends when the invocation does.
 */
export async function withStatementTimeout<T>(timeoutMs: number, run: (db: PrismaClient) => Promise<T>): Promise<T> {
  const budget = Math.max(1, Math.floor(timeoutMs))
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('statement timeout')
      err.name = 'DbSaturationError'
      reject(err)
    }, budget)
  })
  try {
    return await Promise.race([run(prisma), deadline])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
