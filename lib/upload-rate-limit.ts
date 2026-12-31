import { prisma } from '@/lib/prisma'
import type { PrismaClient } from '@prisma/client'

/** The query surface the counter needs; a transaction client satisfies it. */
export type RateLimitClient = Pick<PrismaClient, '$queryRaw'>

/**
 * Per-account rate limit for the promoter event image upload
 * (app/api/promoter/events/image). The codebase has no shared rate limiter;
 * its durable counters live in Postgres (verification-code attempt caps,
 * ImageAsset attempts), and auxiliary tables are provisioned by SQL
 * files and only probed at first use (lib/job-watermark.ts). This
 * follows both: a fixed-window counter in a small table provisioned by
 * prisma/sql/20261231_ensure_aux_tables.sql, incremented by one atomic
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
export type RateLimitVerdict = { allowed: boolean; retryAfterSec: number; count: number; windowStart: Date }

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
  if (ageMs >= windowMs) return { allowed: true, retryAfterSec: 0, count: 1, windowStart: state.windowStart }
  const allowed = state.count <= limit
  return {
    allowed,
    retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((windowMs - ageMs) / 1000)),
    count: state.count,
    windowStart: state.windowStart,
  }
}

let tableReady: Promise<void> | null = null

/**
 * Probe-only (F-13 stage-2 retirement, 31 Dec 2026): the table
 * exists in production, so this only verifies it is there; the
 * runtime database role must not need DDL rights. A missing table
 * throws loudly here; callers that fail open (upload, login throttle)
 * keep doing so, with this message in the log.
 */
function ensureTable(client: RateLimitClient = prisma): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      try {
        await client.$queryRaw`SELECT 1 FROM "UploadRateLimit" LIMIT 1`
      } catch (err) {
        throw new Error(
          '[upload-rate-limit] required table "UploadRateLimit" is missing or unreadable. ' +
          'Provision it as the database owner (prisma/sql/20261231_ensure_aux_tables.sql, ' +
          'after a snapshot); the app no longer creates tables at runtime. ' +
          `Probe error: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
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
export async function takeRateLimit(key: string, limit: number, windowMs: number, now = new Date(), client: RateLimitClient = prisma): Promise<RateLimitVerdict> {
  await ensureTable(client)
  const cutoff = new Date(now.getTime() - windowMs)
  const rows = await client.$queryRaw<{ count: number; windowStart: Date }[]>`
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

export type RateLimitPeek = { count: number; retryAfterSec: number }

/**
 * Pure peek verdict: a key's live failure/attempt count, without taking
 * from it. A window that has expired reads as zero — the next take would
 * open a fresh window — and a live window reports how long is left in it.
 */
export function rateLimitPeekVerdict(state: RateWindowState | null, now: Date, windowMs: number): RateLimitPeek {
  if (!state) return { count: 0, retryAfterSec: 0 }
  const ageMs = now.getTime() - state.windowStart.getTime()
  if (ageMs >= windowMs) return { count: 0, retryAfterSec: 0 }
  return { count: state.count, retryAfterSec: Math.max(1, Math.ceil((windowMs - ageMs) / 1000)) }
}

/**
 * Read one key's live-window state WITHOUT counting an attempt. The login
 * throttle (lib/login-rate-limit) judges on this before it lets a password
 * compare run; the compare's outcome is what gets counted, via takeRateLimit.
 */
export async function peekRateLimit(key: string, windowMs: number, now = new Date()): Promise<RateLimitPeek> {
  await ensureTable()
  const rows = await prisma.$queryRaw<{ count: number; windowStart: Date }[]>`
    SELECT "count", "windowStart" FROM "UploadRateLimit" WHERE "key" = ${key}
  `
  const row = rows[0]
  return rateLimitPeekVerdict(row ? { windowStart: new Date(row.windowStart), count: row.count } : null, now, windowMs)
}

/** Give one counted attempt back, but only inside the exact window
 *  it was taken from: a reservation refunded after its window rolled
 *  over must not decrement the fresh window's count (that would hand
 *  back an attempt somebody else just spent). The password-change
 *  throttle reserves before the bcrypt compare and refunds on
 *  success, so only failures stay counted.
 *
 *  Idempotent per `refundId`: the caller retries a refund whose
 *  outcome is ambiguous (a store error may land after the decrement
 *  committed), and a bare decrement would then refund twice,
 *  erasing a real failure from the count. The decrement therefore
 *  rides a one-shot marker row in the same table — inserted in the
 *  same statement, ON CONFLICT DO NOTHING — and only the attempt
 *  that actually inserts the marker decrements. Retries of the
 *  same logical refund reuse its id and are no-ops; each distinct
 *  refund mints its own. Markers are swept once their window is a
 *  week old (the retry loop they guard finishes in seconds), in
 *  the same statement, so the table does not grow without bound. */
export async function refundRateLimit(key: string, windowStart: Date, refundId: string): Promise<void> {
  await ensureTable()
  const now = new Date()
  const markerCutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
  await prisma.$executeRaw`
    WITH marker AS (
      INSERT INTO "UploadRateLimit" ("key", "windowStart", "count", "updatedAt")
      VALUES (${`rate-refund:${refundId}`}, ${windowStart}, 0, ${now})
      ON CONFLICT ("key") DO NOTHING
      RETURNING "key"
    ),
    sweep AS (
      DELETE FROM "UploadRateLimit"
      WHERE "key" LIKE 'rate-refund:%' AND "windowStart" < ${markerCutoff}
      RETURNING "key"
    )
    UPDATE "UploadRateLimit"
    SET "count" = GREATEST("count" - 1, 0), "updatedAt" = ${now}
    WHERE "key" = ${key} AND "windowStart" = ${windowStart}
      AND EXISTS (SELECT 1 FROM marker)
  `
}

/** Clear one key's counter outright — a successful sign-in wipes the failure count that preceded it. */
export async function resetRateLimit(key: string): Promise<void> {
  await ensureTable()
  await prisma.$executeRaw`DELETE FROM "UploadRateLimit" WHERE "key" = ${key}`
}

export type EventImageUploadVerdict = RateLimitVerdict & { limitedBy?: 'hour' | 'day' }

/**
 * The event image upload's two windows, hour first (the burst guard a
 * runaway client hits soonest). A rejection names the window that
 * produced it in `limitedBy` — the caller phrases its message from
 * that, never from the retry-after length (a day-window rejection late
 * in its window has a short retry-after but is still the day limit).
 * The hour take is spent either way, which is the usual fixed-window
 * behaviour and keeps a rejected client from probing for free.
 * Fails open on store errors — see the module comment.
 */
export async function takeEventImageUpload(userId: string): Promise<EventImageUploadVerdict> {
  try {
    const hour = await takeRateLimit(`event-image:${userId}:hour`, EVENT_IMAGE_UPLOAD_LIMIT_PER_HOUR, UPLOAD_WINDOW_HOUR_MS)
    if (!hour.allowed) return { ...hour, limitedBy: 'hour' }
    const day = await takeRateLimit(`event-image:${userId}:day`, EVENT_IMAGE_UPLOAD_LIMIT_PER_DAY, UPLOAD_WINDOW_DAY_MS)
    if (!day.allowed) return { ...day, limitedBy: 'day' }
    return day
  } catch (err) {
    console.error('[upload-rate-limit] counter failed; allowing upload', err instanceof Error ? err.message : err)
    return { allowed: true, retryAfterSec: 0, count: 0, windowStart: new Date() }
  }
}
