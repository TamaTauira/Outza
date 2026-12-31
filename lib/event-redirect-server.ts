import { prisma } from '@/lib/prisma'
import { redirectTargetForBareId } from '@/lib/event-redirect'
import { PUBLIC_JUDGEMENT_SELECT, savedRowTombstoned } from '@/lib/community-shared'

/** Lookup for the bare-id 301. Null lets the event page 404 or render. */
export async function lookupBareEventRedirect(id: string): Promise<string | null> {
  const event = await prisma.event.findUnique({
    where: { id },
    select: { id: true, ...PUBLIC_JUDGEMENT_SELECT },
  }).catch(() => null)
  // A pulled/held-back listing's title slug is not disclosed by
  // redirect (cancelled/duplicate mains resolve on the page).
  if (!event || (savedRowTombstoned(event) && event.status !== 'CANCELLED' && !event.duplicateOfId)) return null
  return redirectTargetForBareId(id, event)
}
