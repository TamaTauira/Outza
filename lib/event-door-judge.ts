import { prisma } from '@/lib/prisma'
import { isPublicEventRow, isSchoolTreatmentRow, redactCommunityPublic, titleHeldBack } from '@/lib/community-shared'
import { eventPath } from '@/lib/seo'

export const EVENT_DOOR_SELECT = {
  id: true, title: true, description: true, venueName: true, venueAddress: true,
  organiserName: true, communityKey: true, communityFlags: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, suburb: true,
  deletedAt: true, approvalState: true, hidden: true, moderationStatus: true,
  status: true, duplicateOfId: true,
} as const

type DoorRow = {
  id: string; title: string; description?: string | null; venueName?: string | null
  venueAddress?: string | null; organiserName?: string | null; communityKey?: string | null
  communityFlags?: string[] | null; locationVisibility?: string | null; childrenInImage?: boolean | null; imageKidSafe?: boolean | null; suburb?: string | null; deletedAt?: Date | string | null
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
    // Chains resolve to the final public target; self/cycle
    // discloses nothing (RED 791 M6).
    const seen = new Set<string>([row.id])
    let cursor: string | null = row.duplicateOfId
    let target: DoorRow | null = null
    for (let hop = 0; hop < 32 && cursor; hop++) {
      if (seen.has(cursor)) return null
      seen.add(cursor)
      target = await prisma.event.findUnique({
        where: { id: cursor }, select: EVENT_DOOR_SELECT,
      }).catch(() => null)
      if (!target) return null
      // Intermediate hops judged too (RED 792 M6), ignoring
      // only the duplicate pointer itself.
      if (!isPublicEventRow({ ...target, duplicateOfId: null })) return null
      cursor = target.duplicateOfId ?? null
    }
    if (cursor || !target || !isPublicEventRow(target)) return null
    return pathFor(target)
  }
  if (row.status === 'CANCELLED') return pathFor(row)
  if (!isPublicEventRow(row)) return null
  return pathFor(row)
}
