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
export async function takeFollowAllowance(userId: string, tx?: unknown): Promise<boolean> {
  try {
    // On the follow transaction's own client when given one, so the
    // counter never needs a second pool connection while the
    // per-person lock transaction holds the first.
    const client = tx && typeof tx === 'object' && '$queryRaw' in tx ? (tx as RateLimitClient) : undefined
    const verdict = await takeRateLimit(`follow:new:${userId}`, FOLLOW_HOUR_CAP, 60 * 60 * 1000, new Date(), client)
    return verdict.allowed
  } catch (err) {
    console.error('[follow-allowance] counter failed; allowing follow', err instanceof Error ? err.message : err)
    return true
  }
}
