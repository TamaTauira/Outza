import { prisma } from '@/lib/prisma'
import { PUBLIC_EVENT_AND, titleHeldBack, redactCommunityPublic } from '@/lib/community-shared'
import { presentListing } from '@/lib/categories'
import { hiddenFromPublic } from '@/lib/listing-visibility'
import { isPastEvent } from '@/lib/seo'
import { sydneyToday } from '@/lib/event-store'
import { savedDayPicks, type SavedRow } from '@/lib/home-personal'

/**
 * The confirm-email banner's home escalation fact (P6, H6 placement):
 * does this member have a saved event that STARTS tomorrow? A saved
 * event's day-before reminder falls due the day before it starts, and
 * reminders can only be sent to a confirmed address — so on that one
 * day the banner earns its place back on home. Every other day it
 * stays on Saved and the account surfaces, where reminders are
 * managed.
 *
 * "Starts tomorrow" is judged by the site's own machinery, never by
 * the calendar date alone: lib/home-personal's savedDayPicks speaks
 * for a saved gig only while the announcement is true (publicly
 * visible, speakable status, not a duplicate copy), and its
 * "tomorrow…" phrases come from lib/daypart, read off the start
 * clock in the event's own city timezone. A run that started today
 * and ends tomorrow is today's gig — its reminder fell due before
 * it started — and never trips this.
 */

const savedEventSelect = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true,
  startsAt: true, endsAt: true, allDay: true, venueName: true, venueAddress: true, description: true, organiserName: true,
  suburb: true, city: true, isOnline: true, category: true,
  subTags: true, status: true, duplicateOfId: true, deletedAt: true,
  communityKey: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true,
} as const

/** Pure: does any of these saved rows start tomorrow, by the daypart rule? */
export function anySavedTomorrow(rows: SavedRow[], now = new Date()): boolean {
  return savedDayPicks(rows, now).some((pick) => pick.when.startsWith('tomorrow'))
}

/**
 * The member's saved events that could still be announced, fetched
 * and shaped exactly as /api/me/home fetches its saved-gig picks —
 * the board's PUBLIC_EVENT_AND gate, presented before they speak —
 * over the same window (a week back for runs still on, two days
 * forward for tomorrow in any Australian timezone).
 */
export async function savedEventTomorrow(userId: string): Promise<boolean> {
  const today = sydneyToday()
  const rows = await prisma.savedEvent.findMany({
    where: {
      userId,
      event: {
        AND: [
          ...PUBLIC_EVENT_AND,
          { date: { gte: new Date(today.getTime() - 7 * 86_400_000), lt: new Date(today.getTime() + 2 * 86_400_000) } },
        ],
      },
    },
    select: { event: { select: savedEventSelect } },
  })
  const shaped = rows
    .map((row) => presentListing(redactCommunityPublic({ ...row.event })))
    .filter((e) => !e.deletedAt && !isPastEvent(e) && !hiddenFromPublic(e) && !titleHeldBack(e.title))
    .map((e) => ({
      eventId: e.id,
      title: e.title,
      date: e.date.toISOString().slice(0, 10),
      time: e.time,
      venueName: e.venueName,
      status: e.status,
      duplicateOfId: e.duplicateOfId,
      city: e.city,
      endDate: e.endDate ? e.endDate.toISOString().slice(0, 10) : null,
      endTime: e.endTime,
      allDay: e.allDay,
      startsAt: e.startsAt,
      endsAt: e.endsAt,
    }))
  return anySavedTomorrow(shaped)
}
