import { FOLLOW_HOUR_CAP } from '@/lib/app-follows'
import { takeRateLimit, type RateLimitClient } from '@/lib/upload-rate-limit'

/**
 * The new-follow hourly allowance as every follow door (app and web)
 * spends it: one take against the durable atomic counter
 * (UploadRateLimit, the public limiter's store) per new follow.
 * Counting attempts in a fixed window — not surviving follow rows —
 * means unfollowing never refunds the allowance, and the atomic
 * upsert means parallel attempts cannot both slip past the cap.
 * Fails open on counter errors, mirroring lib/public-rate-limit: a
 * broken counter must not take down following, and the per-person
 * advisory lock in lib/app-follows still serialises duplicates.
 */
type SavepointClient = RateLimitClient & {
  $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>
}

/**
 * Run the counter take inside a savepoint on the follow transaction.
 * A counter error inside a Postgres transaction poisons it (every
 * later statement fails 25P02), so a bare catch-and-allow would turn
 * the follow itself into a 500 — the opposite of fail-open. Rolling
 * back to the savepoint clears the aborted state; the follow then
 * proceeds and commits. Exported for the simulated-failure test.
 */
/**
 * The follow transaction is aborted and could not be cleared:
 * proceeding would only fail at commit (or worse, half-apply).
 * Declared, not swallowed — the caller lets the transaction roll
 * back whole and the door answers its ordinary failure, rather
 * than a fail-open allow inside a poisoned transaction.
 */
export class AllowanceTxAbortedError extends Error {
  constructor() { super('follow transaction aborted; allowance savepoint could not clear it') }
}

export async function withAllowanceSavepoint(
  client: SavepointClient | undefined,
  take: () => Promise<boolean>,
): Promise<boolean> {
  if (!client || typeof client.$executeRaw !== 'function') {
    try {
      return await take()
    } catch (err) {
      console.error('[follow-allowance] counter failed; allowing follow', err instanceof Error ? err.message : err)
      return true
    }
  }
  // Every throw point fails open, and the cap verdict, once reached,
  // is never bypassed by savepoint housekeeping:
  // - SAVEPOINT itself throws: the transaction may be untouched or
  //   aborted; try to clear any aborted state, then allow.
  // - take() throws: roll back to the savepoint (guarded), release
  //   (guarded), allow.
  // - RELEASE throws after a verdict: the verdict stands — a cap
  //   refusal (false) must not become an allow because cleanup
  //   failed. Best-effort rollback/release to clear aborted state,
  //   then return the verdict.
  const quietly = async (run: () => Promise<unknown>) => { try { await run(); return true } catch { return false } }
  // Recovered means the rollback itself landed: only then is the
  // transaction usable again and fail-open honest. A rollback
  // that also throws leaves an aborted transaction — declared
  // via AllowanceTxAbortedError so it rolls back whole.
  const recover = async () => {
    const rolled = await quietly(() => client.$executeRaw`ROLLBACK TO SAVEPOINT follow_allowance`)
    await quietly(() => client.$executeRaw`RELEASE SAVEPOINT follow_allowance`)
    if (rolled) return
    // The savepoint may never have existed (its own creation was
    // the failure) on an otherwise healthy transaction: probe
    // before declaring the transaction aborted.
    const usable = await quietly(() => client.$executeRaw`SELECT 1`)
    if (!usable) throw new AllowanceTxAbortedError()
  }
  let verdict: boolean
  try {
    await client.$executeRaw`SAVEPOINT follow_allowance`
  } catch (err) {
    console.error('[follow-allowance] savepoint failed; allowing follow', err instanceof Error ? err.message : err)
    await recover()
    return true
  }
  try {
    verdict = await take()
  } catch (err) {
    console.error('[follow-allowance] counter failed; allowing follow', err instanceof Error ? err.message : err)
    await recover()
    return true
  }
  try {
    await client.$executeRaw`RELEASE SAVEPOINT follow_allowance`
  } catch (err) {
    console.error('[follow-allowance] savepoint release failed; verdict stands', err instanceof Error ? err.message : err)
    await recover()
  }
  return verdict
}

export async function takeFollowAllowance(userId: string, tx?: unknown): Promise<boolean> {
  // On the follow transaction's own client when given one, so the
  // counter never needs a second pool connection while the
  // per-person lock transaction holds the first.
  const client = tx && typeof tx === 'object' && '$queryRaw' in tx ? (tx as SavepointClient) : undefined
  return withAllowanceSavepoint(client, async () => {
    const verdict = await takeRateLimit(`follow:new:${userId}`, FOLLOW_HOUR_CAP, 60 * 60 * 1000, new Date(), client)
    return verdict.allowed
  })
}
