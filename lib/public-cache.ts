import { unstable_cache } from 'next/cache'
import { MODERATION_EVENT_TAG, PUBLIC_EVENT_TAG, SUBURB_EVENT_TAG } from '@/lib/http-cache'

/**
 * Drop the shared listings cache after ingest.
 * CDN responses still expire on their s-maxage (at most 10 minutes).
 * This is the ingest/quality/edit bust: it deliberately does NOT
 * touch the warm-only suburb tag — renders cannot refill those
 * families, so busting them on every public invalidation would
 * wipe the guide counts and lists until the next 48-hour warm
 * for a change the age judgement already bounds. Moderation-
 * class visibility changes use invalidateModerationEvents.
 */
export async function invalidatePublicEvents(): Promise<void> {
  const { revalidateTag } = await import('next/cache')
  // Next 16 requires a cache profile. `max` follows the route's own revalidate window.
  revalidateTag(PUBLIC_EVENT_TAG, 'max')
}

/**
 * Drop the warm-only entries (suburb lists/totals, topic
 * totals, city/topic landing data). Only the totals warm
 * calls this, immediately before refilling them: renders
 * cannot refill those families, so invalidating them anywhere
 * else leaves the counts and lists serving last-good forms
 * until the next warm (up to 48 hours under the ingest
 * cadence). See SUBURB_EVENT_TAG.
 */
export async function invalidateSuburbEvents(): Promise<void> {
  const { revalidateTag } = await import('next/cache')
  revalidateTag(SUBURB_EVENT_TAG, 'max')
}

/**
 * Whether a guide payload/memo computed at `computedAt` may
 * serve after a moderation bust at `bustAt`. A payload with no
 * computation time (legacy) cannot prove it postdates the
 * bust, so it may not serve once a bust exists. Pure, so the
 * rule is behaviourally testable without the data cache.
 */
export function payloadUsableAfterBust(computedAt: number | undefined, bustAt: number): boolean {
  if (!bustAt) return true
  return computedAt !== undefined && computedAt > bustAt
}

// The bust instant this process last recorded. The epoch entry
// below is filled by whichever process reads it first after the
// tag expires — normally the busting process itself, which
// refills it immediately in invalidateModerationEvents, so the
// stored value is the bust instant, not a later render's. A
// racing refill in another process stores 0 (it recorded no
// bust); the busting process detects that and expires/refills
// again, bounded, until the stored value is its bust.
export interface ModerationBustState {
  /** The bust instant this process itself last recorded. */
  lastModerationBustAt: number
  epochMemo: { at: number; readAt: number } | null
}

const bustState: ModerationBustState = { lastModerationBustAt: 0, epochMemo: null }

const cachedModerationBustAt = unstable_cache(
  // 0 when the filling process recorded no bust: the entry's
  // first fill must not pose as a bust and degrade every guide.
  async (): Promise<number> => bustState.lastModerationBustAt,
  ['moderation-bust-v1'],
  { revalidate: 50 * 3600, tags: [MODERATION_EVENT_TAG] },
)

/**
 * Read the bust epoch for one process. Within the 15-second
 * memo window the memoised value serves (guide renders do not
 * pay a cache lookup per read); once it lapses the shared
 * epoch is re-read and the later of this process's own bust
 * and the stored value wins. The re-read matters for a
 * process that bust once itself: its own instant must not
 * blind it forever to a later bust recorded by another
 * process, or payloads computed between the two busts would
 * keep serving here. Taking the max also means a racing
 * refill that stored 0 (or an older instant) can never move
 * this process's epoch backwards. Pure over the injected
 * state/reader/clock, so the second-bust reach is
 * behaviourally testable without the data cache.
 */
export async function readModerationBustAt(
  state: ModerationBustState,
  readStored: () => Promise<number>,
  now: number,
): Promise<number> {
  if (state.epochMemo && now - state.epochMemo.readAt < 15_000) {
    return Math.max(state.epochMemo.at, state.lastModerationBustAt)
  }
  const stored = await readStored().catch(() => 0)
  const at = Math.max(state.lastModerationBustAt, stored > 0 ? stored : 0)
  state.epochMemo = { at, readAt: now }
  return at
}

/**
 * The shared instant of the last moderation-class bust, or 0
 * when none has been recorded in this deployment's cache.
 * Memoised in-process for 15 seconds so guide renders do not
 * pay a cache lookup per read; a bust therefore reaches other
 * processes within that window — including a process that
 * recorded an earlier bust itself — and the busting process
 * at once.
 */
export async function moderationBustAt(): Promise<number> {
  return readModerationBustAt(bustState, () => cachedModerationBustAt(), Date.now())
}

/**
 * A moderation-class visibility change (hold, removal,
 * rejection, report-hold, cancellation/duplicate merge from
 * the trust queue): the listing must leave the guide pages
 * promptly, not at the next warm up to 48 hours away. Busts
 * the public tag as before, expires the warm-only suburb tag
 * immediately (not stale-while-revalidate: a render fill
 * refuses, so SWR would keep serving the held listing), and
 * records the bust epoch guide reads judge their memos and
 * fallback-day entries against — the in-process and
 * fallback-day last-good forms the tag expiry cannot reach.
 * Guides degrade to their no-list/no-count forms until the
 * warm stores a post-bust computation; that is the accepted
 * cost of prompt removal.
 */
export async function invalidateModerationEvents(): Promise<void> {
  const { revalidateTag } = await import('next/cache')
  bustState.lastModerationBustAt = Date.now()
  bustState.epochMemo = { at: bustState.lastModerationBustAt, readAt: Date.now() }
  revalidateTag(PUBLIC_EVENT_TAG, 'max')
  revalidateTag(SUBURB_EVENT_TAG, { expire: 0 })
  revalidateTag(MODERATION_EVENT_TAG, { expire: 0 })
  // Refill the epoch entry from this process so the shared
  // value is the bust instant itself. A racing refill in
  // another process (which recorded no bust) can store 0
  // first; expire and refill again until the stored value is
  // this bust, bounded so a broken cache cannot loop here.
  for (let attempt = 0; attempt < 3; attempt++) {
    const stored = await cachedModerationBustAt().catch(() => 0)
    if (stored >= bustState.lastModerationBustAt) break
    revalidateTag(MODERATION_EVENT_TAG, { expire: 0 })
  }
}
