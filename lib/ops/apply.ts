import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { approveClaim } from '@/lib/trust'
import { approveVenueClaim, rejectVenueClaim } from '@/lib/venue-access'
import { requestClaimEvidence, thankReporter } from '@/lib/ops/hooks'
import { IMAGE_VENUE_FIELDS, SAFE_VENUE_FIELDS } from '@/lib/ops/rules'
import { restoreVerdict, type Snapshot } from '@/lib/ops/types'

const EVENT_STATUS = new Set(['SCHEDULED', 'CANCELLED', 'POSTPONED', 'RESCHEDULED', 'SOLD_OUT'])

/** AU-plausible coords only (RED 795 Low): 0,0, swapped
 * lat/lng and off-continent points are refused, so an ops
 * ruling cannot pin a listing in the ocean or overseas. */
export function plausibleAuCoords(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -44 && lat <= -10 && lng >= 112 && lng <= 154
    && !(lat === 0 && lng === 0)
}

async function invalidate(after: Record<string, unknown>): Promise<void> {
  // Invalidation failure is recorded on the result, never
  // swallowed silently (RED 795 Low).
  try {
    const m = await import('@/lib/public-cache')
    await m.invalidatePublicEvents()
  } catch {
    after.cacheInvalidationFailed = true
  }
}

export type ApplyInput = {
  action?: string
  auditId?: string | null
  eventId?: string | null
  reportId?: string | null
  claimId?: string | null
  claimKind?: 'event' | 'venue' | null
  venueId?: string | null
  changeId?: string | null
  field?: string | null
  value?: string | null
  primaryId?: string | null
  email?: string | null
  patch?: Record<string, unknown> | null
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null
}

async function eventSnapshot(id: string): Promise<Snapshot['event'] | undefined> {
  const row = await prisma.event.findUnique({
    where: { id },
    select: {
      id: true, duplicateOfId: true, latitude: true, longitude: true, hidden: true,
      moderationStatus: true, status: true, date: true, promoterId: true,
    },
  })
  if (!row) return undefined
  return { ...row, date: row.date.toISOString() }
}

async function closeAudit(id: string, status: 'DISMISSED' | 'APPROVED', before: Snapshot) {
  const row = await prisma.qualityAudit.findUnique({ where: { id }, select: { id: true, status: true, reviewedAt: true } })
  if (!row) return
  before.qualityAudit = { id: row.id, status: row.status, reviewedAt: iso(row.reviewedAt) }
  if (row.status === 'OPEN') {
    await prisma.qualityAudit.update({ where: { id }, data: { status, reviewedAt: new Date() } })
  }
}

/** Applies one ruling. Returns the previous values so undo can put them back. */
export async function applyOpsAction(input: ApplyInput): Promise<{ before: Snapshot; after: Record<string, unknown> }> {
  const before: Snapshot = {}
  const after: Record<string, unknown> = { action: input.action }
  const action = input.action ?? ''

  if (action === 'leave-open') return { before, after: { action, leftOpen: true } }

  if (action === 'close-audit' || action === 'keep-both' || action === 'dismiss-duplicate') {
    if (input.auditId) await closeAudit(input.auditId, action === 'keep-both' ? 'APPROVED' : 'DISMISSED', before)
    return { before, after }
  }

  if ((action === 'set-coords' || action === 'set-centroid') && input.eventId) {
    // Coords validation (RED 793 Low): null/''/boolean are not 0.
    const lat = typeof input.patch?.lat === 'number' || (typeof input.patch?.lat === 'string' && input.patch.lat.trim() !== '')
      ? Number(input.patch.lat) : NaN
    const lng = typeof input.patch?.lng === 'number' || (typeof input.patch?.lng === 'string' && input.patch.lng.trim() !== '')
      ? Number(input.patch.lng) : NaN
    before.event = await eventSnapshot(input.eventId)
    if (before.event && plausibleAuCoords(lat, lng)) {
      await prisma.event.update({ where: { id: input.eventId }, data: { latitude: lat, longitude: lng } })
      await invalidate(after)
      after.latitude = lat
      after.longitude = lng
    }
    if (input.auditId && after.latitude !== undefined) await closeAudit(input.auditId, 'APPROVED', before)
    return { before, after }
  }

  if (action === 'link-duplicate' && input.eventId && input.primaryId && input.primaryId !== input.eventId) {
    before.event = await eventSnapshot(input.eventId)
    const kept = await prisma.event.findUnique({ where: { id: input.primaryId }, select: { id: true, duplicateOfId: true } })
    if (kept && kept.duplicateOfId !== input.eventId && before.event && !before.event.duplicateOfId) {
      await prisma.event.update({ where: { id: input.eventId }, data: { duplicateOfId: input.primaryId } })
    await invalidate(after)
      after.duplicateOfId = input.primaryId
    }
    if (after.duplicateOfId !== undefined) {
      if (input.auditId) await closeAudit(input.auditId, 'APPROVED', before)
      if (input.reportId) await closeReport(input.reportId, 'RESOLVED', before)
    }
    return { before, after }
  }

  if (action === 'publish' && input.eventId) {
    before.event = await eventSnapshot(input.eventId)
    await prisma.event.update({ where: { id: input.eventId }, data: { hidden: false, moderationStatus: 'approved' } })
    await invalidate(after)
    after.hidden = false
    after.moderationStatus = 'approved'
    return { before, after }
  }

  if (action === 'keep-hidden' && input.eventId) {
    before.event = await eventSnapshot(input.eventId)
    await prisma.event.update({ where: { id: input.eventId }, data: { hidden: true, moderationStatus: 'review' } })
    await invalidate(after)
    after.hidden = true
    return { before, after }
  }

  if (action === 'close-past' && input.eventId) {
    before.event = await eventSnapshot(input.eventId)
    after.unchanged = true
    return { before, after }
  }

  if (action === 'set-status' && input.eventId) {
    const status = String(input.patch?.status ?? '')
    before.event = await eventSnapshot(input.eventId)
    if (EVENT_STATUS.has(status)) {
      await prisma.event.update({ where: { id: input.eventId }, data: { status, statusSource: 'ops' } })
    await invalidate(after)
      after.status = status
    }
    if (after.status !== undefined) {
      if (input.reportId) await closeReport(input.reportId, 'RESOLVED', before)
      if (input.auditId) await closeAudit(input.auditId, 'APPROVED', before)
    }
    return { before, after }
  }

  if (action === 'set-date' && input.eventId) {
    const date = String(input.patch?.date ?? '')
    before.event = await eventSnapshot(input.eventId)
    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : null
    // Real calendar dates only (RED 793 Low): 2026-02-30 must
    // not roll into March.
    if (parsedDate && parsedDate.toISOString().slice(0, 10) === date) {
      await prisma.event.update({ where: { id: input.eventId }, data: { date: parsedDate } })
      await invalidate(after)
      after.date = date
    }
    if (after.date !== undefined && input.reportId) await closeReport(input.reportId, 'RESOLVED', before)
    return { before, after }
  }

  if (action === 'close-report-resolved' || action === 'close-report-dismissed') {
    if (input.reportId) await closeReport(input.reportId, action === 'close-report-resolved' ? 'RESOLVED' : 'DISMISSED', before)
    return { before, after }
  }

  if (action === 'approve-claim' && input.claimId) {
    if (input.claimKind === 'venue') {
      const claim = await prisma.venueClaimRequest.findUnique({ where: { id: input.claimId }, select: { id: true, status: true, reviewedAt: true, riskNote: true, venueId: true } })
      if (claim) {
        before.venueClaim = { id: claim.id, status: claim.status, reviewedAt: iso(claim.reviewedAt), riskNote: claim.riskNote }
        const venue = await prisma.venue.findUnique({ where: { id: claim.venueId }, select: { id: true, claimStatus: true } })
        if (venue) before.venue = { id: venue.id, claimStatus: venue.claimStatus }
      }
      const approved = await approveVenueClaim(input.claimId, null, 'Accepted automatically')
      after.approved = !!approved
      if (approved) {
        const grant = await prisma.venueManagementGrant.findFirst({
          where: { venueId: approved.venueId, status: 'APPROVED' },
          orderBy: { approvedAt: 'desc' },
          select: { id: true },
        })
        if (grant) after.grantId = grant.id
      }
      return { before, after }
    }
    const claim = await prisma.eventClaim.findUnique({
      where: { id: input.claimId },
      select: { id: true, status: true, reviewNote: true, reviewedAt: true, eventId: true, userId: true, user: { select: { id: true, role: true } } },
    })
    if (claim) {
      before.eventClaim = { id: claim.id, status: claim.status, reviewNote: claim.reviewNote, reviewedAt: iso(claim.reviewedAt) }
      before.claimUser = { id: claim.user.id, role: claim.user.role }
      before.event = await eventSnapshot(claim.eventId)
    }
    const approved = await approveClaim(input.claimId, 'Accepted automatically')
    after.approved = !!approved
    return { before, after }
  }

  if (action === 'reject-claim' && input.claimId) {
    if (input.claimKind === 'venue') {
      const claim = await prisma.venueClaimRequest.findUnique({ where: { id: input.claimId }, select: { id: true, status: true, reviewedAt: true, riskNote: true } })
      if (claim) before.venueClaim = { id: claim.id, status: claim.status, reviewedAt: iso(claim.reviewedAt), riskNote: claim.riskNote }
      await rejectVenueClaim(input.claimId, 'ops', 'Declined')
      return { before, after }
    }
    const claim = await prisma.eventClaim.findUnique({ where: { id: input.claimId }, select: { id: true, status: true, reviewNote: true, reviewedAt: true } })
    if (claim && claim.status === 'PENDING') {
      before.eventClaim = { id: claim.id, status: claim.status, reviewNote: claim.reviewNote, reviewedAt: iso(claim.reviewedAt) }
      await prisma.eventClaim.update({ where: { id: claim.id }, data: { status: 'REJECTED', reviewedAt: new Date(), reviewNote: 'Declined' } })
    }
    return { before, after }
  }

  if (action === 'request-evidence' && input.claimId && input.claimKind) {
    const note = 'Asked for evidence. No email was sent: a reply template is not approved yet.'
    if (input.claimKind === 'venue') {
      const claim = await prisma.venueClaimRequest.findUnique({ where: { id: input.claimId }, select: { id: true, status: true, reviewedAt: true, riskNote: true } })
      if (claim && claim.status === 'PENDING') {
        before.venueClaim = { id: claim.id, status: claim.status, reviewedAt: iso(claim.reviewedAt), riskNote: claim.riskNote }
        await prisma.venueClaimRequest.update({ where: { id: claim.id }, data: { status: 'EVIDENCE_REQUESTED', riskNote: note } })
      }
    } else {
      const claim = await prisma.eventClaim.findUnique({ where: { id: input.claimId }, select: { id: true, status: true, reviewNote: true, reviewedAt: true } })
      if (claim && claim.status === 'PENDING') {
        before.eventClaim = { id: claim.id, status: claim.status, reviewNote: claim.reviewNote, reviewedAt: iso(claim.reviewedAt) }
        await prisma.eventClaim.update({ where: { id: claim.id }, data: { status: 'EVIDENCE_REQUESTED', reviewNote: note } })
      }
    }
    await requestClaimEvidence({ email: input.email ?? null, claimId: input.claimId, kind: input.claimKind })
    return { before, after }
  }

  if (action === 'apply-venue-field' && input.changeId && input.venueId && input.field) {
    const field = input.field
    const allowed = SAFE_VENUE_FIELDS.has(field) || IMAGE_VENUE_FIELDS.has(field)
    const change = await prisma.venueProfileChange.findUnique({ where: { id: input.changeId }, select: { id: true, status: true, reviewedAt: true, proposedValue: true, fieldName: true } })
    if (change) before.venueChange = { id: change.id, status: change.status, reviewedAt: iso(change.reviewedAt) }
    if (allowed && change && change.fieldName === field) {
      const venue = await prisma.venue.findUnique({ where: { id: input.venueId } })
      if (venue) {
        const current = (venue as unknown as Record<string, unknown>)[field]
        before.venue = { id: venue.id, fields: { [field]: current == null ? null : String(current) } }
        const value = input.value ?? change.proposedValue
        await prisma.venue.update({ where: { id: input.venueId }, data: { [field]: value } as Prisma.VenueUpdateInput })
        await prisma.venueProfileChange.update({ where: { id: change.id }, data: { status: 'APPROVED', reviewedAt: new Date() } })
        await invalidate(after)
        after.field = field
      }
    }
    return { before, after }
  }

  if (action === 'reject-venue-change' && input.changeId) {
    const change = await prisma.venueProfileChange.findUnique({ where: { id: input.changeId }, select: { id: true, status: true, reviewedAt: true } })
    if (change && change.status === 'PENDING') {
      before.venueChange = { id: change.id, status: change.status, reviewedAt: iso(change.reviewedAt) }
      await prisma.venueProfileChange.update({ where: { id: change.id }, data: { status: 'REJECTED', reviewedAt: new Date() } })
    }
    return { before, after }
  }

  return { before, after }
}

async function closeReport(id: string, status: 'RESOLVED' | 'DISMISSED', before: Snapshot) {
  const row = await prisma.eventReport.findUnique({ where: { id }, select: { id: true, status: true, resolvedAt: true, email: true } })
  if (!row || row.status !== 'OPEN') return
  before.eventReport = { id: row.id, status: row.status, resolvedAt: iso(row.resolvedAt) }
  await prisma.eventReport.update({ where: { id }, data: { status, resolvedAt: new Date() } })
  await thankReporter({ email: row.email, reportId: row.id, outcome: status })
}

/**
 * Puts a snapshot back. Used by the 30-day undo and by the past-item
 * expiry sweep's rollback when its decision row cannot be written.
 *
 * Restores are conditional, never blind: a row is put back only from
 * the state the original act left it in, so undoing an old decision
 * cannot clobber a later independent one (a claim granted since, a
 * report resolved since, an item the owner already decided).
 * Expiry snapshots record that exact state (`closedStatus` +
 * `closedAt`, matched against the row's reviewed/resolved stamp);
 * older snapshots carry only the before-state, so those restore
 * only when the before-state was the actionable one the act
 * transitions from (OPEN audit/report, PENDING claim/change) and
 * the row now sits in a closed state. A snapshot whose before-state
 * was already terminal changed nothing when written, so restoring
 * it is a no-op.
 *
 * Nothing is swallowed: a conditional skip (the row moved on) and a
 * hard failure both log with the row id. Hard failures also throw
 * after every row has been attempted, so an undo that could not
 * restore is not recorded as done. Retrying is safe, and counts as
 * restored, when a row is already in its before-state: a partial
 * success (target restored, waiting item failed) must not strand
 * the item HANDLED on retry just because the target's conditional
 * restore then matches nothing. A row in a different closed state
 * is not already-restored — it was decided independently and the
 * restore still skips it. See restoreVerdict in lib/ops/types.ts.
 */
export async function restoreSnapshot(snapshot: Snapshot): Promise<void> {
  const after: Record<string, unknown> = {}
  const failures: string[] = []

  // Runs one conditional restore. True when the row was put back —
  // or was already in its before-state, which is what a retry after
  // a partial success finds, and must count as restored (see the
  // header). False when it had moved on to a different state
  // (logged) or the write/read-back failed (logged and collected
  // to throw at the end, so the undo is not recorded as done and
  // can be retried).
  const restore = async (
    label: string,
    id: string,
    run: () => Promise<{ count: number }>,
    already?: {
      beforeStatus: string
      equivalentStatuses?: readonly string[]
      readCurrentStatus: () => Promise<string | null>
    },
  ): Promise<boolean> => {
    try {
      const { count } = await run()
      if (count >= 1) return true
      if (already) {
        let currentStatus: string | null
        try {
          currentStatus = await already.readCurrentStatus()
        } catch (err) {
          console.error('[ops] snapshot restore failed', label, id, err instanceof Error ? err.message : err)
          failures.push(`${label}:${id}`)
          return false
        }
        const verdict = restoreVerdict({
          count,
          beforeStatus: already.beforeStatus,
          currentStatus,
          equivalentStatuses: already.equivalentStatuses,
        })
        if (verdict === 'already-restored') {
          console.log('[ops] snapshot restore already in before-state (retry)', label, id)
          return true
        }
      }
      console.error('[ops] snapshot restore skipped (row changed since the decision)', label, id)
      return false
    } catch (err) {
      console.error('[ops] snapshot restore failed', label, id, err instanceof Error ? err.message : err)
      failures.push(`${label}:${id}`)
      return false
    }
  }

  // Whether the expiry target (audit/report) came back; the waiting
  // item is reopened only when it did, so the owner never decides an
  // item whose target is still closed or was decided independently.
  let targetRestored = true

  if (snapshot.qualityAudit) {
    const audit = snapshot.qualityAudit
    const closedStatus = audit.closedStatus
    const closedAt = audit.closedAt
    const auditBeforeStatus = audit.status
    const auditAlready = auditBeforeStatus
      ? {
        beforeStatus: auditBeforeStatus,
        readCurrentStatus: async () =>
          (await prisma.qualityAudit.findUnique({ where: { id: audit.id }, select: { status: true } }))?.status ?? null,
      }
      : undefined
    targetRestored = closedStatus
      ? await restore('quality_audit', audit.id, () => prisma.qualityAudit.updateMany({
        where: {
          id: audit.id,
          status: closedStatus,
          ...(closedAt ? { reviewedAt: new Date(closedAt) } : {}),
        },
        data: {
          status: audit.status,
          reviewedAt: audit.reviewedAt ? new Date(audit.reviewedAt) : null,
        },
      }), auditAlready)
      : audit.status === 'OPEN'
        ? await restore('quality_audit', audit.id, () => prisma.qualityAudit.updateMany({
          where: { id: audit.id, status: { in: ['APPROVED', 'DISMISSED'] } },
          data: {
            status: audit.status,
            reviewedAt: audit.reviewedAt ? new Date(audit.reviewedAt) : null,
          },
        }), auditAlready)
        : true
  }
  if (snapshot.event) {
    const event = snapshot.event
    // Field-level snapshot with no recorded after-state: there is no
    // exact state to condition on, so this stays a direct restore,
    // but a missing row or a failed write is logged, not swallowed.
    await restore('event', event.id, async () => {
      await prisma.event.update({
        where: { id: event.id },
        data: {
          duplicateOfId: event.duplicateOfId,
          latitude: event.latitude,
          longitude: event.longitude,
          hidden: event.hidden,
          moderationStatus: event.moderationStatus,
          status: event.status,
          date: new Date(event.date),
          promoterId: event.promoterId,
        },
      })
      return { count: 1 }
    })
    await invalidate(after)
  }
  if (snapshot.eventReport) {
    const report = snapshot.eventReport
    const closedStatus = report.closedStatus
    const closedAt = report.closedAt
    const reportAlready = {
      beforeStatus: report.status,
      readCurrentStatus: async () =>
        (await prisma.eventReport.findUnique({ where: { id: report.id }, select: { status: true } }))?.status ?? null,
    }
    targetRestored = closedStatus
      ? await restore('event_report', report.id, () => prisma.eventReport.updateMany({
        where: {
          id: report.id,
          status: closedStatus,
          ...(closedAt ? { resolvedAt: new Date(closedAt) } : {}),
        },
        data: {
          status: report.status,
          resolvedAt: report.resolvedAt ? new Date(report.resolvedAt) : null,
        },
      }), reportAlready)
      : report.status === 'OPEN'
        ? await restore('event_report', report.id, () => prisma.eventReport.updateMany({
          where: { id: report.id, status: { in: ['RESOLVED', 'DISMISSED'] } },
          data: {
            status: report.status,
            resolvedAt: report.resolvedAt ? new Date(report.resolvedAt) : null,
          },
        }), reportAlready)
        : true
  }
  if (snapshot.eventClaim && snapshot.eventClaim.status === 'PENDING') {
    const claim = snapshot.eventClaim
    await restore('event_claim', claim.id, () => prisma.eventClaim.updateMany({
      where: { id: claim.id, status: { in: ['APPROVED', 'REJECTED', 'EVIDENCE_REQUESTED'] } },
      data: {
        status: claim.status,
        reviewNote: claim.reviewNote,
        reviewedAt: claim.reviewedAt ? new Date(claim.reviewedAt) : null,
      },
    }), {
      beforeStatus: claim.status,
      readCurrentStatus: async () =>
        (await prisma.eventClaim.findUnique({ where: { id: claim.id }, select: { status: true } }))?.status ?? null,
    })
  }
  if (snapshot.claimUser) {
    const user = snapshot.claimUser
    await restore('claim_user', user.id, async () => {
      await prisma.user.update({ where: { id: user.id }, data: { role: user.role } })
      return { count: 1 }
    })
  }
  if (snapshot.venueClaim && snapshot.venueClaim.status === 'PENDING') {
    const claim = snapshot.venueClaim
    await restore('venue_claim', claim.id, () => prisma.venueClaimRequest.updateMany({
      where: { id: claim.id, status: { in: ['APPROVED', 'REJECTED', 'EVIDENCE_REQUESTED'] } },
      data: {
        status: claim.status,
        riskNote: claim.riskNote,
        reviewedAt: claim.reviewedAt ? new Date(claim.reviewedAt) : null,
      },
    }), {
      beforeStatus: claim.status,
      readCurrentStatus: async () =>
        (await prisma.venueClaimRequest.findUnique({ where: { id: claim.id }, select: { status: true } }))?.status ?? null,
    })
  }
  if (snapshot.venue?.claimStatus) {
    const venueId = snapshot.venue.id
    const claimStatus = snapshot.venue.claimStatus
    await restore('venue', venueId, async () => {
      await prisma.venue.update({ where: { id: venueId }, data: { claimStatus } })
      return { count: 1 }
    })
  }
  if (snapshot.venue?.fields) {
    const venueId = snapshot.venue.id
    const fields = snapshot.venue.fields
    await restore('venue_fields', venueId, async () => {
      await prisma.venue.update({ where: { id: venueId }, data: fields })
      return { count: 1 }
    })
  }
  if (snapshot.venueChange && snapshot.venueChange.status === 'PENDING') {
    const change = snapshot.venueChange
    await restore('venue_change', change.id, () => prisma.venueProfileChange.updateMany({
      where: { id: change.id, status: { in: ['APPROVED', 'REJECTED'] } },
      data: {
        status: change.status,
        reviewedAt: change.reviewedAt ? new Date(change.reviewedAt) : null,
      },
    }), {
      beforeStatus: change.status,
      readCurrentStatus: async () =>
        (await prisma.venueProfileChange.findUnique({ where: { id: change.id }, select: { status: true } }))?.status ?? null,
    })
  }
  if (snapshot.grantId) {
    const grantId = snapshot.grantId
    await restore('venue_grant', grantId, () => prisma.venueManagementGrant.updateMany({
      where: { id: grantId, status: 'APPROVED' },
      data: { status: 'REVOKED', revokedAt: new Date() },
    }), {
      // The state this restore leaves the grant in; already there
      // on a retry counts as done, like every other row.
      beforeStatus: 'REVOKED',
      readCurrentStatus: async () =>
        (await prisma.venueManagementGrant.findUnique({ where: { id: grantId }, select: { status: true } }))?.status ?? null,
    })
  }
  if (snapshot.digestItem) {
    // Reopened last, after its target row is back. Written by the
    // past-item expiry sweep; undoing an expiry returns the item to
    // the queue exactly as it was — unless the target did not come
    // back, the item itself was decided since, or a newer waiting
    // item for the same target already exists (never two OPEN items
    // for one target).
    const item = snapshot.digestItem
    if (!targetRestored) {
      console.error('[ops] snapshot restore skipped (target not restored)', 'digest_item', item.id)
    } else {
      let duplicateWaiting = false
      if (item.targetType && item.targetId) {
        try {
          duplicateWaiting = !!(await prisma.opsDigestItem.findFirst({
            where: {
              targetType: item.targetType,
              targetId: item.targetId,
              status: { in: ['OPEN', 'QUEUED'] },
              id: { not: item.id },
            },
            select: { id: true },
          }))
        } catch (err) {
          console.error('[ops] snapshot restore failed', 'digest_item_duplicate_check', item.id, err instanceof Error ? err.message : err)
          failures.push(`digest_item_duplicate_check:${item.id}`)
          duplicateWaiting = true
        }
      }
      if (duplicateWaiting) {
        console.error('[ops] snapshot restore skipped (newer waiting item for the same target)', 'digest_item', item.id)
      } else {
        await restore('digest_item', item.id, () => prisma.opsDigestItem.updateMany({
          where: {
            id: item.id,
            status: item.closedStatus ?? 'HANDLED',
            ...(item.closedAt ? { resolvedAt: new Date(item.closedAt) } : {}),
          },
          data: {
            status: item.status,
            resolvedAt: item.resolvedAt ? new Date(item.resolvedAt) : null,
          },
        }), {
          beforeStatus: item.status,
          // Waiting is waiting: an item restored to QUEUED and since
          // promoted to OPEN (or the reverse) is already back.
          equivalentStatuses: ['OPEN', 'QUEUED'],
          readCurrentStatus: async () =>
            (await prisma.opsDigestItem.findUnique({ where: { id: item.id }, select: { status: true } }))?.status ?? null,
        })
      }
    }
  }

  if (failures.length) {
    throw new Error(`Snapshot restore failed for ${failures.join(', ')}`)
  }
}
