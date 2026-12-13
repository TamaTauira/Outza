/** Shared shapes for the auto-resolver, and the pure verdicts over
 * them. No database imports, so the verdicts are unit-tested
 * without one. */

export const RULE_KEYS = [
  'expired_hidden',
  'missing_coords',
  'time_conflict',
  'duplicate_flagged',
  'duplicate_review',
  'held_events',
  'event_reports',
  'claims',
  'venue_profile',
] as const

export type RuleKey = (typeof RULE_KEYS)[number]

export const DEFAULT_THRESHOLDS = {
  duplicateLink: 0.9,
  duplicateDismiss: 0.2,
  timeConflict: 0.75,
  heldApprove: 0.85,
} as const

export type Thresholds = { [K in keyof typeof DEFAULT_THRESHOLDS]: number }

export type Actor = 'bot:rules' | 'bot:ai' | 'owner-digest' | `admin:${string}`

export const UNDO_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
export const DIGEST_TOKEN_MS = 14 * 24 * 60 * 60 * 1000

export type Act = {
  outcome: 'act'
  action: string
  reason: string
  confidence: number
  actor: 'bot:rules' | 'bot:ai'
  highRisk?: boolean
  /** Extra fields the applier copies onto the effect, such as coordinates. */
  patch?: Record<string, unknown>
}

export type Digest = {
  outcome: 'digest'
  reason: string
  confidence: number
  summary: string
  approveAction: string
  declineAction: string
}

export type Skip = { outcome: 'skip'; reason: string }

export type Ruling = Act | Digest | Skip

export type Snapshot = {
  /**
   * The waiting item itself, when a bot act closed it (past-item
   * expiry). `closedStatus`/`closedAt` record the state the act left
   * the row in, so undo/rollback can restore conditionally — only
   * from that exact state — instead of clobbering a later
   * independent decision. `targetType`/`targetId` let the restore
   * refuse to reopen a second waiting item for the same target.
   */
  digestItem?: {
    id: string
    status: string
    resolvedAt: string | null
    closedStatus?: string
    closedAt?: string | null
    targetType?: string
    targetId?: string
  }
  qualityAudit?: {
    id: string
    status: string | null
    reviewedAt: string | null
    closedStatus?: string
    closedAt?: string | null
  }
  event?: {
    id: string
    duplicateOfId: string | null
    latitude: number | null
    longitude: number | null
    hidden: boolean
    moderationStatus: string | null
    status: string
    date: string
    promoterId: string | null
  }
  eventReport?: {
    id: string
    status: string
    resolvedAt: string | null
    closedStatus?: string
    closedAt?: string | null
  }
  eventClaim?: { id: string; status: string; reviewNote: string | null; reviewedAt: string | null }
  claimUser?: { id: string; role: string }
  venueClaim?: { id: string; status: string; reviewedAt: string | null; riskNote: string | null }
  venue?: { id: string; claimStatus?: string; fields?: Record<string, string | null> }
  venueChange?: { id: string; status: string; reviewedAt: string | null }
  grantId?: string | null
}

/**
 * Verdict for one conditional snapshot restore (lib/ops/apply.ts).
 * `count` is the conditional update's row count; `currentStatus` is
 * the row read back when that update matched nothing (null when the
 * row is gone or was not read).
 *
 * - 'restored': the update put the row back.
 * - 'already-restored': the update matched nothing because the row
 *   is already in the before-state — a retry after a partial
 *   success, where an earlier attempt restored this row and then
 *   failed on a later one. That counts as restored: without it, a
 *   retried undo would refuse to reopen the waiting item (its
 *   target "did not come back") and be marked done with the item
 *   still HANDLED. `equivalentStatuses` names other statuses that
 *   mean the row is back where it belongs (a digest item restored
 *   to QUEUED and since promoted to OPEN is waiting either way).
 * - 'moved-on': the row sits in some other state — decided
 *   independently since, or gone — so the restore is skipped and
 *   must not clobber it.
 */
export function restoreVerdict(input: {
  count: number
  beforeStatus: string
  currentStatus: string | null
  equivalentStatuses?: readonly string[]
}): 'restored' | 'already-restored' | 'moved-on' {
  if (input.count >= 1) return 'restored'
  if (
    input.currentStatus != null &&
    (input.currentStatus === input.beforeStatus ||
      (input.equivalentStatuses?.includes(input.currentStatus) ?? false))
  ) {
    return 'already-restored'
  }
  return 'moved-on'
}

export function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.min(1, Math.max(0, n))
}

export function thresholdsFrom(value: unknown): Thresholds {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const num = (key: keyof Thresholds, fallback: number) => {
    const n = Number(raw[key])
    return Number.isFinite(n) ? clamp01(n) : fallback
  }
  return {
    duplicateLink: num('duplicateLink', DEFAULT_THRESHOLDS.duplicateLink),
    duplicateDismiss: num('duplicateDismiss', DEFAULT_THRESHOLDS.duplicateDismiss),
    timeConflict: num('timeConflict', DEFAULT_THRESHOLDS.timeConflict),
    heldApprove: num('heldApprove', DEFAULT_THRESHOLDS.heldApprove),
  }
}
