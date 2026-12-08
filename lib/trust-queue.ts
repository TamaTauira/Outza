/** What the Trust & listings queue counts, and what Approve / Dismiss does. Pure, so tests do not need a database. */

export const QUEUE_FLAG_ACTIONS = [
  'DUPLICATE_FLAGGED',
  'DUPLICATE_REVIEW',
  'EXPIRED_HIDDEN',
  'TIME_CONFLICT',
  'MISSING_COORDS',
  'SUSPECT_IMAGE',
  'SOURCE_FAILURE',
  'SOURCE_CHANGED',
  'SOURCE_MISSING',
] as const

export function flagIssueLabel(action: string): string {
  switch (action) {
    case 'DUPLICATE_FLAGGED': return 'Flagged duplicate'
    case 'DUPLICATE_REVIEW': return 'Possible duplicate'
    case 'EXPIRED_HIDDEN': return 'Expired listings'
    case 'TIME_CONFLICT': return 'Conflicting times'
    case 'MISSING_COORDS': return 'Missing venue coordinates'
    case 'SUSPECT_IMAGE': return 'Suspect image'
    case 'SOURCE_FAILURE': return 'Repeated source failure'
    case 'SOURCE_CHANGED': return 'Source changed'
    case 'SOURCE_MISSING': return 'Missing source'
    default: return 'Quality check'
  }
}

export type QueueKind = 'report' | 'claim' | 'flag'
export type QueueAction = 'approve' | 'dismiss'

export function pendingTotal(counts: { reports: number; claims: number; flags: number }): number {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0)
  return n(counts.reports) + n(counts.claims) + n(counts.flags)
}

/** Pulls the kept listing id out of a duplicate-flag audit line. */
export function duplicatePrimaryId(detail: string | null | undefined): string | null {
  // The quality pass words the two duplicate audit kinds differently:
  // DUPLICATE_FLAGGED lines say "Likely duplicate of", DUPLICATE_REVIEW
  // lines say "Possible duplicate of". Both name the kept listing.
  const match = detail?.match(/(?:Likely|Possible) duplicate of ([A-Za-z0-9]+) \(/)
  return match?.[1] ?? null
}

/**
 * True when two (flagged, kept) id pairs name the same two listings, in
 * either orientation: a later pass can flag a pair from the other side
 * when the ranking flips which listing is kept. Pure, so the queue guard
 * that relies on it can be tested without a database.
 */
export function sameDuplicatePair(
  a: { eventId: string; primaryId: string },
  b: { eventId: string; primaryId: string },
): boolean {
  return (
    (a.eventId === b.eventId && a.primaryId === b.primaryId) ||
    (a.eventId === b.primaryId && a.primaryId === b.eventId)
  )
}

export function queueDecision(kind: QueueKind, action: QueueAction): { status: string; effect: 'close-report' | 'approve-claim' | 'reject-claim' | 'review-flag' } {
  if (kind === 'report') return { status: action === 'approve' ? 'RESOLVED' : 'DISMISSED', effect: 'close-report' }
  if (kind === 'claim') return { status: action === 'approve' ? 'APPROVED' : 'REJECTED', effect: action === 'approve' ? 'approve-claim' : 'reject-claim' }
  return { status: action === 'approve' ? 'APPROVED' : 'DISMISSED', effect: 'review-flag' }
}

/** Approving a "cancelled" report is the one report that changes the listing itself. */
export function reportListingEffect(reason: string, action: QueueAction): 'cancel' | 'none' {
  return action === 'approve' && reason === 'CANCELLED' ? 'cancel' : 'none'
}

export function toggleSelection(selected: string[], key: string): string[] {
  return selected.includes(key) ? selected.filter((id) => id !== key) : [...selected, key]
}

/** Select all when any are missing. Clear when every visible key is already selected. */
export function toggleAll(selected: string[], keys: string[]): string[] {
  const all = keys.length > 0 && keys.every((key) => selected.includes(key))
  return all ? selected.filter((id) => !keys.includes(id)) : [...new Set([...selected, ...keys])]
}
