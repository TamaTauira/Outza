import { prisma } from '@/lib/prisma'
import { isCancelledStatus, isPublicEventRow, isSchoolTreatmentRow, redactCommunityPublic, titleHeldBack } from '@/lib/community-shared'
import { eventPath } from '@/lib/seo'

export const EVENT_DOOR_SELECT = {
  id: true, title: true, description: true, venueName: true, venueAddress: true,
  organiserName: true, communityKey: true, communityFlags: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, suburb: true,
  deletedAt: true, approvalState: true, hidden: true, moderationStatus: true,
  status: true, duplicateOfId: true, updatedAt: true,
} as const

type DoorRow = {
  id: string; title: string; description?: string | null; venueName?: string | null
  venueAddress?: string | null; organiserName?: string | null; communityKey?: string | null
  communityFlags?: string[] | null; locationVisibility?: string | null; childrenInImage?: boolean | null; imageKidSafe?: boolean | null; suburb?: string | null; deletedAt?: Date | string | null
  approvalState?: string | null; hidden?: boolean | null; moderationStatus?: string | null
  status?: string | null; duplicateOfId?: string | null; updatedAt?: Date | string | null
}

function otherwisePublic(row: DoorRow): boolean {
  return !row.deletedAt && (!row.approvalState || row.approvalState === 'APPROVED')
    && !row.hidden && row.moderationStatus !== 'review' && row.moderationStatus !== 'hidden'
    && !titleHeldBack(row.title)
}

function pathFor(row: DoorRow): string {
  // Cancelled rows disclose no title slug (RED 795 M7,
  // declared safety behaviour): generic listing path, like
  // school rows.
  return isSchoolTreatmentRow(row) || isCancelledStatus(row.status) ? `/events/listing-${row.id}` : eventPath(redactCommunityPublic(row))
}
export const DUPLICATE_CHAIN_CAP = 32


/**
 * Deep-chain cost (RED 793 M7): one recursive query resolves
 * the whole duplicate chain (cycle-guarded in SQL, 32 hops),
 * instead of up to 32 sequential round trips per redirect,
 * share-link or detail request. Rows return in hop order;
 * callers judge every intermediate whole. Null on any failure.
 */
export async function resolveDuplicateChain(startId: string, firstId: string): Promise<DoorRow[] | null> {
  try {
    const rows = await prisma.$queryRaw<DoorRow[]>`
      WITH RECURSIVE chain AS (
        SELECT id, title, description, "venueName", "venueAddress", "organiserName",
          "communityKey", "communityFlags", "locationVisibility", "childrenInImage",
          "imageKidSafe", suburb, "deletedAt", "approvalState", hidden,
          "moderationStatus", status, "duplicateOfId", "updatedAt", 0 AS depth, ARRAY[id] AS path
        FROM "Event" WHERE id = ${firstId}
        UNION ALL
        SELECT e.id, e.title, e.description, e."venueName", e."venueAddress", e."organiserName",
          e."communityKey", e."communityFlags", e."locationVisibility", e."childrenInImage",
          e."imageKidSafe", e.suburb, e."deletedAt", e."approvalState", e.hidden,
          e."moderationStatus", e.status, e."duplicateOfId", e."updatedAt", c.depth + 1, c.path || e.id
        FROM "Event" e JOIN chain c ON e.id = c."duplicateOfId"
        WHERE c.depth < ${DUPLICATE_CHAIN_CAP} AND NOT (e.id = ANY(c.path)) AND e.id <> ${startId}
      )
      SELECT id, title, description, "venueName", "venueAddress", "organiserName",
        "communityKey", "communityFlags", "locationVisibility", "childrenInImage",
        "imageKidSafe", suburb, "deletedAt", "approvalState", hidden,
        "moderationStatus", status, "duplicateOfId", "updatedAt"
      FROM chain ORDER BY depth ASC
    `
    if (!rows.length) return null
    const last = rows[rows.length - 1]
    // Chain must terminate: a live pointer past the hop cap, a
    // cycle back to the start, or a missing next row all fail.
    if (last.duplicateOfId) return null
    return rows
  } catch {
    return null
  }
}

/** Judge a resolved chain whole; returns the final row or null. */
export function judgedChainFinal(rows: DoorRow[] | null): DoorRow | null {
  if (!rows?.length) return null
  for (const target of rows) {
    if (!isPublicEventRow({ ...target, duplicateOfId: null })) return null
    if (target.duplicateOfId && isSchoolTreatmentRow(target)) return null
  }
  const final = rows[rows.length - 1]
  return isPublicEventRow(final) ? final : null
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
    // Cancelled duplicate main (RED 793 M7): a cancelled copy
    // discloses no canonical slug.
    if (isCancelledStatus(row.status)) return null
    const chain = await resolveDuplicateChain(row.id, row.duplicateOfId)
    const target = judgedChainFinal(chain)
    if (!target || !chain) return null
    // TOCTOU (RED 795 M7, completed RED 796 Low): re-read
    // EVERY row the judgement relied on — the start row, each
    // intermediate and the final — and check status as well
    // as version/pointer. If any changed since judging (a
    // compound cancellation included), disclose nothing this
    // request rather than a slug judged on stale state.
    const relied = [row, ...chain]
    for (const reliedRow of relied) {
      if (!reliedRow.updatedAt) continue
      const fresh = await prisma.event.findUnique({ where: { id: reliedRow.id }, select: { updatedAt: true, duplicateOfId: true, status: true } }).catch(() => null)
      if (!fresh) return null
      if (new Date(fresh.updatedAt).getTime() !== new Date(reliedRow.updatedAt).getTime()) return null
      if ((fresh.duplicateOfId ?? null) !== (reliedRow.duplicateOfId ?? null)) return null
      if (isCancelledStatus(fresh.status) !== isCancelledStatus(reliedRow.status)) return null
      if (fresh.status !== reliedRow.status) return null
    }
    return pathFor(target)
  }
  if (isCancelledStatus(row.status)) return pathFor(row)
  if (!isPublicEventRow(row)) return null
  return pathFor(row)
}
