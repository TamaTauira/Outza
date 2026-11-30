import { prisma } from '@/lib/prisma'

/**
 * Per-account rate limit for the promoter event image upload
 * (app/api/promoter/events/image). The codebase has no shared rate limiter;
 * its durable counters live in Postgres (verification-code attempt caps,
 * ImageAsset attempts), and auxiliary tables are created lazily at first
 * use (lib/job-watermark.ts). This follows both: a fixed-window counter in
 * a small table the module creates itself, incremented by one atomic
 * upsert so concurrent uploads cannot slip past the cap together.
 *
 * The numbers are deliberately generous for real use — the edit form
 * uploads one image per pick, so a promoter reworking a whole catalogue
 * event by event, retries included, stays under them — while capping the
 * cost of the 8 MB sharp re-encode an abusive account could otherwise
 * run up: 60 uploads an hour, 300 a day, per account. The scope is the
 * account alone: minting fresh promoter accounts to multiply the quota
 * is bounded by the account verification gates elsewhere, not by this
 * counter, and is a moderation problem, not one a rate limit can solve.
 *
 * If the counter store itself fails, the take fails OPEN (and logs):
 * a broken counter must not take down a legitimate feature. The upload
 * still requires a signed-in promoter either way.
 */

export const EVENT_IMAGE_UPLOAD_LIMIT_PER_HOUR = 60
export const EVENT_IMAGE_UPLOAD_LIMIT_PER_DAY = 300
export const UPLOAD_WINDOW_HOUR_MS = 60 * 60 * 1000
export const UPLOAD_WINDOW_DAY_MS = 24 * 60 * 60 * 1000

export type RateWindowState = { windowStart: Date; count: number }
export type RateLimitVerdict = { allowed: boolean; retryAfterSec: number; count: number }

/**
 * Verdict for a take whose post-increment window state is `state`.
 * A window whose start is at least `windowMs` in the past has expired:
 * the take that produced this state opened a fresh window (count restarts
 * at 1 in the upsert), so it is always allowed. Inside a live window the
 * take is allowed while the count stays at or under the limit; a rejected
 * take reports how long is left in the window.
 */
export function rateLimitVerdict(state: RateWindowState, now: Date, limit: number, windowMs: number): RateLimitVerdict {
  const ageMs = now.getTime() - state.windowStart.getTime()
  if (ageMs >= windowMs) return { allowed: true, retryAfterSec: 0, count: 1 }
  const allowed = state.count <= limit
  return {
    allowed,
    retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((windowMs - ageMs) / 1000)),
    count: state.count,
  }
}

let tableReady: Promise<void> | null = null

/**
 * Postgres can raise a unique-violation for one of two concurrent
 * CREATE TABLE IF NOT EXISTS calls (a known pg_class race) even though
 * the statement is nominally idempotent. That error means the table now
 * exists — which is all ensureTable needs — so it is treated as success.
 */
function isAlreadyExistsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; message?: unknown; meta?: { code?: unknown } }
  if (e.code === '23505' || e.meta?.code === '23505') return true
  return typeof e.message === 'string' && /23505|already exists/i.test(e.message)
}

function ensureTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await prisma.$executeRaw`
        CREATE TABLE IF NOT EXISTS "UploadRateLimit" (
          "key" TEXT NOT NULL,
          "windowStart" TIMESTAMP(3) NOT NULL,
          "count" INTEGER NOT NULL DEFAULT 0,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "UploadRateLimit_pkey" PRIMARY KEY ("key")
        )
      `.catch((err) => { if (!isAlreadyExistsError(err)) throw err })
    })().catch((err) => {
      tableReady = null
      throw err
    })
  }
  return tableReady
}

/**
 * Atomically count one attempt against `key`'s fixed window and return the
 * verdict. The upsert resets the window in the same statement when the
 * stored window has expired, mirroring rateLimitVerdict's expiry rule
 * (windowStart <= now - windowMs), so the two can never disagree.
 */
export async function takeRateLimit(key: string, limit: number, windowMs: number, now = new Date()): Promise<RateLimitVerdict> {
  await ensureTable()
  const cutoff = new Date(now.getTime() - windowMs)
  const rows = await prisma.$queryRaw<{ count: number; windowStart: Date }[]>`
    INSERT INTO "UploadRateLimit" ("key", "windowStart", "count", "updatedAt")
    VALUES (${key}, ${now}, 1, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "UploadRateLimit"."windowStart" <= ${cutoff} THEN 1 ELSE "UploadRateLimit"."count" + 1 END,
      "windowStart" = CASE WHEN "UploadRateLimit"."windowStart" <= ${cutoff} THEN ${now} ELSE "UploadRateLimit"."windowStart" END,
      "updatedAt" = ${now}
    RETURNING "count", "windowStart"
  `
  const row = rows[0]
  if (!row) throw new Error('rate limit take returned no row')
  return rateLimitVerdict({ windowStart: new Date(row.windowStart), count: row.count }, now, limit, windowMs)
}

/**
 * The event image upload's two windows, hour first (the burst guard a
 * runaway client hits soonest). A rejection from either is the verdict;
 * the hour take is spent either way, which is the usual fixed-window
 * behaviour and keeps a rejected client from probing for free.
 * Fails open on store errors — see the module comment.
 */
export async function takeEventImageUpload(userId: string): Promise<RateLimitVerdict> {
  try {
    const hour = await takeRateLimit(`event-image:${userId}:hour`, EVENT_IMAGE_UPLOAD_LIMIT_PER_HOUR, UPLOAD_WINDOW_HOUR_MS)
    if (!hour.allowed) return hour
    return await takeRateLimit(`event-image:${userId}:day`, EVENT_IMAGE_UPLOAD_LIMIT_PER_DAY, UPLOAD_WINDOW_DAY_MS)
  } catch (err) {
    console.error('[upload-rate-limit] counter failed; allowing upload', err instanceof Error ? err.message : err)
    return { allowed: true, retryAfterSec: 0, count: 0 }
  }
}
