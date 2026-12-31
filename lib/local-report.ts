import { REPORT_REASONS, reportReasonLabel } from '@/lib/trust-shared'
import { COMMUNITY_HOLD_REPORTS } from '@/lib/community-shared'
import { distinctReporterCount, type ReporterIdentityRow } from '@/lib/email-normalise'

/**
 * Shared rules for reporting a VibePeep Local listing. The validation mirrors
 * POST /api/events/[id]/report word for word, so a report behaves the same on
 * both surfaces: anyone can send one, signed-out reporters may leave an email,
 * and the reason must come from REPORT_REASONS.
 */

export type LocalReportInput =
  | { ok: true; reason: string; details: string | null; email: string }
  | { ok: false; error: string }

export function parseLocalReportInput(b: any): LocalReportInput {
  const reason = REPORT_REASONS.some((r) => r.key === b?.reason) ? String(b.reason) : null
  if (!reason) return { ok: false, error: 'Please choose what is wrong.' }
  const details = String(b?.details ?? '').trim().slice(0, 2000) || null
  if (reason === 'OTHER' && !details) return { ok: false, error: 'Please tell us what is wrong.' }
  const email = String(b?.email ?? '').trim().slice(0, 200)
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'That email address doesn’t look right' }
  return { ok: true, reason, details, email }
}

/**
 * The hold counts distinct identified reporters, not raw reports. Every
 * Local listing is hold-eligible, so one person filing under several
 * reasons (or a burst of anonymous reports with no identity to dedupe)
 * must not be able to unpublish a listing alone. Guest reporters are
 * counted by normalised inbox identity (lib/email-normalise), so
 * `victim@x`, `victim+1@x` and `VICTIM@x` are one reporter, not three.
 * Anonymous reports are still recorded and queued for the team; they
 * just cannot trip the hold by themselves. The event-side community
 * hold (noteCommunityReport in lib/community) counts the same way.
 */
export function localListingHold(reports: readonly ReporterIdentityRow[]): boolean {
  return distinctReporterCount(reports) >= COMMUNITY_HOLD_REPORTS
}

/** The trust-queue line for a local report, in the event report's format. */
export function localReportSummary(reason: string, title: string): string {
  return `Local listing report: ${reportReasonLabel(reason)} — ${title.slice(0, 80)}`
}
