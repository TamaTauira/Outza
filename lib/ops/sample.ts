/**
 * Deterministic spot-check sampling for bot decisions, plus the pure
 * tallies the undo tripwire reads.
 *
 * The same decision id always lands in or out of the sample, so every
 * surface that samples the same population agrees on the set without
 * storing a flag anywhere. The Monday digest and the admin page share
 * one loader (lib/ops/bot-summary.ts) over the same 7-day window; the
 * tripwire tallies its own 28-day population — undone decisions
 * included — with the same hash.
 */
import type { RuleKey } from '@/lib/ops/types'

/** Fraction of bot decisions surfaced to the owner as spot-check cards. */
export const SAMPLE_RATE = 0.05

/** Decision actions that are bookkeeping, not a judgement on a listing. */
export const BOOKKEEPING_ACTIONS = [
  'digest',
  'undo',
  'geocode-failed',
  'duplicate-score-failed',
  'source-read-failed',
  'safety-email',
  'rule-disabled',
] as const

/** FNV-1a hash bucket, stable across runs and machines. */
export function sampleBucket(id: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % 10_000
}

export function inSample(id: string, rate: number = SAMPLE_RATE): boolean {
  return sampleBucket(id) < Math.round(rate * 10_000)
}

export function sampled<T extends { id: string }>(rows: readonly T[], rate: number = SAMPLE_RATE): T[] {
  return rows.filter((row) => inSample(row.id, rate))
}

/**
 * First row per subject key, up to `cap`. Sampling hashes decision
 * ids, and one listing can carry many decision rows in a week (repeat
 * time-conflict flags, queue-collapse rows for one pair), so the raw
 * sample can show the same subject several times. Callers pass the
 * whole sampled pool, so deduping oversamples past the repeats and
 * the sample still fills to `cap` whenever enough distinct subjects
 * were sampled. Display only: the tripwire tallies the undeduped
 * population, exactly as before.
 */
export function dedupeBySubject<T>(rows: readonly T[], keyOf: (row: T) => string, cap: number): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const row of rows) {
    if (out.length >= cap) break
    const key = keyOf(row)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }
  return out
}

/**
 * Distinct-subject sample drawn only from rows whose subject was
 * actually described. Rows past the caller's describe bound have no
 * subject key, so keying them by target would let repeat subjects
 * back into the sample once the bound is exhausted; excluding them
 * means a pathological week yields fewer than `cap` cards, never
 * repeated ones. Callers fall back to target-level dedupe only when
 * describing failed wholesale and no row has a subject at all.
 */
export function distinctDescribedSample<T extends { id: string }>(
  rows: readonly T[],
  describedIds: ReadonlySet<string>,
  keyOf: (row: T) => string,
  cap: number,
): T[] {
  return dedupeBySubject(rows.filter((row) => describedIds.has(row.id)), keyOf, cap)
}

/** Which rule switch governs decisions of each kind. Unlisted kinds are bookkeeping. */
export const KIND_TO_RULE: Record<string, RuleKey> = {
  EXPIRED_HIDDEN: 'expired_hidden',
  MISSING_COORDS: 'missing_coords',
  TIME_CONFLICT: 'time_conflict',
  DUPLICATE_FLAGGED: 'duplicate_flagged',
  DUPLICATE_REVIEW: 'duplicate_review',
  HELD_EVENT: 'held_events',
  EVENT_REPORT: 'event_reports',
  EVENT_CLAIM: 'claims',
  VENUE_CLAIM: 'claims',
  VENUE_PROFILE: 'venue_profile',
}

export type TripwireTally = { sampled: number; undone: number }

export const TRIPWIRE_MAX_UNDO_RATE = 0.1
export const TRIPWIRE_MIN_SAMPLE = 10

/** Count sampled decisions and their undos, per rule. */
export function tallyByRule(rows: readonly { id: string; kind: string; undoneAt: Date | null }[]): Map<RuleKey, TripwireTally> {
  const out = new Map<RuleKey, TripwireTally>()
  for (const row of rows) {
    const rule = KIND_TO_RULE[row.kind]
    if (!rule || !inSample(row.id)) continue
    const tally = out.get(rule) ?? { sampled: 0, undone: 0 }
    tally.sampled += 1
    if (row.undoneAt) tally.undone += 1
    out.set(rule, tally)
  }
  return out
}

/**
 * A rule trips only on a real signal: at least TRIPWIRE_MIN_SAMPLE
 * sampled decisions in the window and an undo rate strictly over the
 * cap. One undo in a handful of samples never disables anything.
 */
export function tripwireTrips(tally: TripwireTally): boolean {
  if (tally.sampled < TRIPWIRE_MIN_SAMPLE) return false
  return tally.undone / tally.sampled > TRIPWIRE_MAX_UNDO_RATE
}
