import { prisma } from '@/lib/prisma'
import { EVENT_DOOR_SELECT, publicEventDoorPath } from '@/lib/event-door-judge'

/** Lookup for the bare-id 301. Null lets the event page 404 or render. */
export async function lookupBareEventRedirect(id: string): Promise<string | null> {
  const event = await prisma.event.findUnique({
    where: { id },
    select: EVENT_DOOR_SELECT,
  }).catch(() => null)
  const target = await publicEventDoorPath(event)
  return target === `/events/${id}` ? null : target
}
