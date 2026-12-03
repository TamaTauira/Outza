/** Reaction kinds. Going also writes Attendance so friends-going stays one list. */

import { parseLocalSaveId } from './local-shared'

export const REACTION_KINDS = ['HOT', 'LOVE', 'INTERESTED', 'EXCITED', 'GOING'] as const
export type ReactionKind = (typeof REACTION_KINDS)[number]

export const REACTION_LABEL: Record<ReactionKind, { emoji: string; label: string }> = {
  HOT: { emoji: '🔥', label: 'Hot' },
  LOVE: { emoji: '❤️', label: 'Love it' },
  INTERESTED: { emoji: '👀', label: 'Interested' },
  EXCITED: { emoji: '🎉', label: 'Excited' },
  GOING: { emoji: '🙌', label: 'Going' },
}

/** Writes allowed per signed-in person per hour, across add and change. */
export const REACTION_HOUR_CAP = 30

export function isReactionKind(value: unknown): value is ReactionKind {
  return typeof value === 'string' && (REACTION_KINDS as readonly string[]).includes(value)
}

export function reactionRateLimited(writesInLastHour: number): boolean {
  return writesInLastHour >= REACTION_HOUR_CAP
}

/**
 * Total reactions across all kinds an event or listing needs before the
 * vibe strip shows at all. Below it the page shows no strip — never a row
 * of five zeroes on a fresh listing. One number, retunable here.
 */
export const REACTION_STRIP_THRESHOLD = 10

export function reactionTotal(counts: Record<ReactionKind, number>): number {
  return REACTION_KINDS.reduce((sum, kind) => sum + (counts[kind] ?? 0), 0)
}

export function reactionStripVisible(total: number): boolean {
  return total >= REACTION_STRIP_THRESHOLD
}

/** One row per person, event and kind. Turning a kind off removes that row only. */
export function reactionWrite(input: { active: boolean; turnOn: boolean }): 'add' | 'remove' | 'unchanged' {
  if (input.turnOn && input.active) return 'unchanged'
  if (!input.turnOn && !input.active) return 'unchanged'
  return input.turnOn ? 'add' : 'remove'
}

/**
 * Where a reaction lands. Event pages pass a real Event id. A Local listing
 * detail page passes the listing's per-date save id (local-<listingId>-<date>);
 * the reaction belongs to the listing itself, so the date is dropped here.
 * Anything else is treated as an Event id and misses there if unknown.
 */
export type ReactionTarget = { type: 'event'; eventId: string } | { type: 'local'; listingId: string }

export function reactionTarget(id: string): ReactionTarget {
  const local = parseLocalSaveId(id)
  return local ? { type: 'local', listingId: local.listingId } : { type: 'event', eventId: id }
}
