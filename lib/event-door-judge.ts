import { prisma } from '@/lib/prisma'
import { isPublicEventRow, isSchoolTreatmentRow, redactCommunityPublic, titleHeldBack } from '@/lib/community-shared'
import { eventPath } from '@/lib/seo'

export const EVENT_DOOR_SELECT = {
  id: true, title: true, description: true, venueName: true, venueAddress: true,
  organiserName: true, communityKey: true, communityFlags: true, suburb: true,
  deletedAt: true, approvalState: true, hidden: true, moderationStatus: true,
  status: true, duplicateOfId: true,
} as const

type DoorRow = {
  id: string; title: string; description?: string | null; venueName?: string | null
  venueAddress?: string | null; organiserName?: string | null; communityKey?: string | null
  communityFlags?: string[] | null; suburb?: string | null; deletedAt?: Date | string | null
  approvalState?: string | null; hidden?: boolean | null; moderationStatus?: string | null
  status?: string | null; duplicateOfId?: string | null
}

function otherwisePublic(row: DoorRow): boolean {
  return !row.deletedAt && (!row.approvalState || row.approvalState === 'APPROVED')
    && !row.hidden && row.moderationStatus !== 'review' && row.moderationStatus !== 'hidden'
    && !titleHeldBack(row.title)
}

function pathFor(row: DoorRow): string {
  return isSchoolTreatmentRow(row) ? `/events/listing-${row.id}` : eventPath(redactCommunityPublic(row))
}

/**
 * Redirect/share exemption (RED #790 M6): only a cancelled-but-
 * otherwise-public row, or a duplicate whose canonical target is
 * public, may disclose a slug. Hidden/held/duplicate-of-nonpublic
 * rows disclose nothing.
 */
export async function publicEventDoorPath(row: DoorRow | null | undefined): Promise<string | null> {
  if (!row || !otherwisePublic(row)) return null
  if (row.duplicateOfId) {
    const target = await prisma.event.findUnique({
      where: { id: row.duplicateOfId }, select: EVENT_DOOR_SELECT,
    }).catch(() => null)
    if (!target || !isPublicEventRow(target)) return null
    return pathFor(target)
  }
  if (row.status === 'CANCELLED') return pathFor(row)
  if (!isPublicEventRow(row)) return null
  return pathFor(row)
}
