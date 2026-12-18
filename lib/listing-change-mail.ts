import { prisma } from '@/lib/db'
import { sendTemplate } from '@/lib/customer-mail'
import { isQaAccountEmail } from '@/lib/qa-account'
import { eventPath } from '@/lib/seo'
import { siteUrl } from '@/lib/site-url'
import { eventMove, movedNoticeKind, type EventMove } from '@/lib/event-move'
import { ageState } from '@/lib/profile-shared'
import { cleanItineraryItems, cleanTombstones, isTombstoned } from '@/lib/itinerary-sync'

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function emailDay(d: Date): string {
  return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MO[d.getUTCMonth()]}`
}

export function emailClock(t: string | null | undefined): string {
  const match = t?.match(/^(\d{1,2}):(\d{2})/)
  if (!match) return 'the listed time'
  const hour = Number(match[1])
  const h12 = hour % 12 === 0 ? 12 : hour % 12
  return `${h12}:${match[2]}${hour < 12 ? 'am' : 'pm'}`
}

/**
 * The C7 data for a detected move. The day-change signal is eventMove's
 * own dayChanged, computed from the real ISO dates — the catalogue's
 * time-only branch keys on it, never on the formatted day strings (they
 * drop the year, so a same-weekday/day/month move in a different year
 * would read as a time-only move).
 */
export function movedMailData(event: { title: string; venueName?: string | null }, move: EventMove, href: string) {
  return {
    event: event.title,
    venue: event.venueName || undefined,
    oldDate: emailDay(move.oldDate),
    // A missing start time stays missing: emailClock's "the listed
    // time" fallback would dress a removed time up as a new time. The
    // C7 copy branches on the absence (added/removed start time).
    oldTime: move.oldTime ? emailClock(move.oldTime) : undefined,
    newDate: emailDay(move.newDate),
    newTime: move.newTime ? emailClock(move.newTime) : undefined,
    dayChanged: move.dayChanged,
    href,
  }
}

export function uniqueRecipients(people: { userId: string; email: string; name: string | null }[]) {
  const seen = new Set<string>()
  const out: { userId: string; email: string; name: string | null }[] = []
  for (const person of people) {
    const email = person.email.trim().toLowerCase()
    if (!email || isQaAccountEmail(email)) continue
    if (seen.has(person.userId) || seen.has(email)) continue
    seen.add(person.userId)
    seen.add(email)
    out.push({ ...person, email })
  }
  return out
}

async function loadRecipients(eventId: string) {
  const [saves, signals, items] = await Promise.all([
    prisma.savedEvent.findMany({ where: { eventId }, select: { userId: true, user: { select: { email: true, name: true } } } }),
    prisma.eventSignal.findMany({ where: { eventId, kind: 'ITINERARY' }, select: { userId: true, user: { select: { email: true, name: true } } } }),
    prisma.togetherItem.findMany({ where: { eventId, addedById: { not: null } }, select: { addedById: true } }),
  ])
  const rows = [
    ...saves.map((row) => ({ userId: row.userId, email: row.user.email, name: row.user.name })),
    ...signals.map((row) => ({ userId: row.userId, email: row.user.email, name: row.user.name })),
  ]
  const have = new Set(rows.map((row) => row.userId))
  const extra = [...new Set(items.map((row) => row.addedById).filter((id): id is string => !!id && !have.has(id)))]
  if (extra.length) {
    const users = await prisma.user.findMany({ where: { id: { in: extra } }, select: { id: true, email: true, name: true } })
    rows.push(...users.map((user) => ({ userId: user.id, email: user.email, name: user.name })))
  }
  // Children's Code P1 (collection-time stop): itinerary adds no longer
  // write an EventSignal row for a child-grade person, so the signal
  // source above cannot see their itinerary adds — without this, a
  // child-grade person would silently stop receiving moved/cancelled
  // mail for an event that sits in their itinerary. Their own itinerary
  // record (UserItinerary) is the authoritative source: read itinerary
  // membership from it (same cleaning and tombstone rules as the
  // itinerary route) for child-grade people only. Adult recipient
  // derivation is unchanged.
  const covered = new Set(rows.map((row) => row.userId))
  const itinRows = await prisma.userItinerary.findMany({ select: { userId: true, items: true, tombstones: true } }).catch(() => [])
  const itinIds = itinRows
    .filter((row) => {
      if (covered.has(row.userId)) return false
      const tombstones = cleanTombstones(row.tombstones)
      return cleanItineraryItems(row.items).some((item) => item.id === eventId && item.kind === 'event' && !isTombstoned(item, tombstones))
    })
    .map((row) => row.userId)
  if (itinIds.length) {
    const users = await prisma.user.findMany({ where: { id: { in: itinIds } }, select: { id: true, email: true, name: true, birthYear: true } })
    for (const user of users) {
      if (ageState(user.birthYear) === 'adult') continue
      rows.push({ userId: user.id, email: user.email, name: user.name })
    }
  }
  return uniqueRecipients(rows)
}

/**
 * Service mail when a saved or Itinerary event is cancelled, postponed or rescheduled.
 * Savers and Itinerary adders are combined so each person gets one email.
 */
export async function notifyEventStatusChange(
  eventId: string,
  previousStatus: string,
  nextStatus: string,
  previous?: { date?: Date | null; time?: string | null },
) {
  if (!nextStatus || previousStatus === nextStatus) return { sent: 0 }
  if (nextStatus !== 'CANCELLED' && nextStatus !== 'POSTPONED' && nextStatus !== 'RESCHEDULED') return { sent: 0 }
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, date: true, time: true, venueName: true },
  })
  if (!event) return { sent: 0 }
  const people = await loadRecipients(eventId)
  const oldDate = previous?.date ?? event.date
  const oldTime = previous?.time ?? event.time
  // A move is claimed only when the date/time actually changed against
  // known previous values. A RESCHEDULED flip on its own — no previous
  // values supplied, or the same date/time — must not render "has
  // moved… was 8, now 8": it falls to the generic listing-updated copy
  // naming the current listed date/time.
  const dayChanged = previous?.date != null
    && previous.date.toISOString().slice(0, 10) !== event.date.toISOString().slice(0, 10)
  const timeChanged = previous?.time !== undefined
    && (previous.time ?? null) !== (event.time ?? null)
  const moved = nextStatus !== 'CANCELLED' && (dayChanged || timeChanged)
  const genericUpdate = nextStatus === 'RESCHEDULED' && !moved
  const href = `${siteUrl()}${eventPath(event)}`
  let sent = 0
  for (const person of people) {
    try {
      await prisma.watchNotice.create({ data: { userId: person.userId, kind: `LISTING_${nextStatus}`, eventId } })
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') continue
      console.error('[email] listing notice', err instanceof Error ? err.message : err)
      continue
    }
    const result = nextStatus === 'CANCELLED'
      ? await sendTemplate('C6', person.email, {
        event: event.title,
        venue: event.venueName,
        date: emailDay(oldDate),
        time: emailClock(oldTime),
        href,
      }, person.userId)
      : await sendTemplate('C7', person.email, {
        event: event.title,
        venue: event.venueName,
        oldDate: emailDay(oldDate),
        oldTime: oldTime ? emailClock(oldTime) : undefined,
        newDate: moved || genericUpdate ? emailDay(event.date) : undefined,
        newTime: (moved || genericUpdate) && event.time ? emailClock(event.time) : undefined,
        // Real-date day comparison (never the formatted strings), so a
        // reschedule whose formatted day matches still says "new date".
        dayChanged: moved ? dayChanged : undefined,
        detailsUpdated: genericUpdate || undefined,
        href,
      }, person.userId)
    if (!result.ok) {
      await prisma.watchNotice.deleteMany({ where: { userId: person.userId, kind: `LISTING_${nextStatus}`, eventId } }).catch(() => {})
      continue
    }
    sent += 1
  }
  if (nextStatus === 'CANCELLED') {
    await prisma.savedEvent.deleteMany({ where: { eventId } }).catch((err) => {
      console.error('[email] clear saves', err instanceof Error ? err.message : err)
    })
  }
  return { sent }
}

/**
 * Service mail when a saved or Itinerary event moves to a new day or start
 * time without a status change — the promoter dashboard edit path. The
 * status mailer above only speaks on status transitions, so a plain date or
 * time edit needs this path; it reuses the same recipients and template C7,
 * always naming the new date and time (a time-only move included).
 *
 * Dedupe: one notice per (watcher, event, new date+time) — the notice kind
 * itself names the target (see movedNoticeKind), so the WatchNotice unique
 * row enforces it: a duplicate call for the same move collides and is
 * skipped, and a second move to a different date/time is told.
 */
export async function notifyEventMoved(
  eventId: string,
  previous: { date?: Date | null; time?: string | null },
) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, date: true, time: true, venueName: true },
  })
  if (!event) return { sent: 0 }
  const move = eventMove(previous, event)
  if (!move) return { sent: 0 }
  const people = await loadRecipients(eventId)
  const href = `${siteUrl()}${eventPath(event)}`
  const kind = movedNoticeKind(move)
  let sent = 0
  for (const person of people) {
    try {
      await prisma.watchNotice.create({ data: { userId: person.userId, kind, eventId } })
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') {
        console.error('[email] listing notice', err instanceof Error ? err.message : err)
      }
      // P2002: this watcher was already told about this exact move (the kind
      // names the target date+time) — a retry or concurrent duplicate of the
      // same edit stops here, exactly as in the status path.
      continue
    }
    let result: Awaited<ReturnType<typeof sendTemplate>> | null = null
    try {
      result = await sendTemplate('C7', person.email, movedMailData(event, move, href), person.userId)
    } catch (err) {
      console.error('[email] listing moved send', err instanceof Error ? err.message : err)
    }
    if (!result?.ok) {
      // Release the notice row so a later edit (or a retry after a transient
      // failure) can still tell this watcher — the status path's convention.
      await prisma.watchNotice.deleteMany({ where: { userId: person.userId, kind, eventId } }).catch(() => {})
      continue
    }
    sent += 1
  }
  return { sent }
}
