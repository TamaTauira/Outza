import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { prisma } from '@/lib/db'
import { recordLandingFromCookieJar } from '@/lib/landing-stats'
import { getSessionUser, unauthorized } from '@/lib/session'
import { hasStoredImage, omitCommunitySecrets, isPublicEventRow, titleHeldBack, PUBLIC_EVENT_AND, PUBLIC_JUDGEMENT_SELECT, SCHOOL_JUDGEMENT_SELECT, savedRowTombstoned, redactCommunityPublic, stripCommunityGateFields } from '@/lib/community-shared'
import { occurrences, parseLocalSaveId } from '@/lib/local-shared'
import { isPastEvent } from '@/lib/seo'
import { isQaAccountEmail } from '@/lib/qa-account'
import { SAVED_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'
export const dynamic = 'force-dynamic'

/**
 * Audit v5 H1: a save whose listing is no longer public (hidden, or in
 * review / hidden moderation) still belongs to the member. The list
 * returns a tombstone for it — only the fields the tombstone row
 * renders (the title, and the timing the Saved partition judges by) —
 * so the save is counted and visible in its correct grouping instead
 * of silently vanishing between the account and the page. The pulled
 * listing's details (description, venue, links, image) are NOT
 * republished here.
 */
function tombstoneOf(event: {
  id: string
  title: string
  date: Date
  endDate: Date | null
  time: string | null
  endTime: string | null
}) {
  return {
    id: event.id,
    // The title itself is withheld: a held-back/private title
    // must not ride its own tombstone (RED #788 Low).
    title: 'Listing no longer available',
    description: null,
    date: event.date,
    endDate: event.endDate,
    time: event.time,
    endTime: event.endTime,
    venueName: '',
    venueAddress: null,
    suburb: null,
    city: null,
    category: '',
    subTags: [] as string[],
    isLGBTI: false,
    isFree: false,
    price: null,
    priceMin: null,
    priceMax: null,
    imageUrl: null,
    latitude: null,
    longitude: null,
    ticketUrl: null,
    organiserUrl: null,
    source: null,
    status: null,
    statusSource: null,
    lastVerifiedAt: null,
    duplicateOfId: null,
    seriesKey: null,
    communityKey: null,
    locationVisibility: null,
    childrenInImage: false,
    imageKidSafe: false,
    unlisted: true,
  }
}

async function list(userId: string) {
  const rows = await prisma.savedEvent.findMany({
    // Every save the account holds, past ones included (audit v4 H1):
    // the Saved page partitions them itself into Coming up and the
    // collapsed Past saves grouping. Filtering past saves out here —
    // and in the client hook — left that grouping permanently empty
    // and let the board's counts disagree with the list. A listing
    // that is no longer public is never shown in full — it leaves a
    // tombstone in its save's place (audit v5 H1, tombstoneOf below).
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: {
      event: {
        select: {
          id: true, title: true, description: true, date: true, endDate: true, time: true, endTime: true,
          venueName: true, venueAddress: true, suburb: true, city: true, category: true, subTags: true, isLGBTI: true, isFree: true, price: true, priceMin: true, priceMax: true,
          imageUrl: true, latitude: true, longitude: true,
          ticketUrl: true, organiserUrl: true, organiserName: true, source: true, status: true, statusSource: true, lastVerifiedAt: true, duplicateOfId: true, seriesKey: true,
          communityKey: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true,
          hidden: true, moderationStatus: true, deletedAt: true, approvalState: true,
        },
      },
    },
  })
  // Per-event reminder state rides along (B10 / R-47): the account's
  // day-before nudge switch, plus the events this person has muted
  // individually (WatchNotice kind REMINDER-OFF — the marker pattern
  // B3 set with REMINDER-ARM). Additive: existing readers ignore it.
  const [prefs, muted] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { reminderOptIn: true } }),
    prisma.watchNotice.findMany({ where: { userId, kind: 'REMINDER-OFF' }, select: { eventId: true } }),
  ])
  return NextResponse.json({
    reminders: { globalOn: !!prefs?.reminderOptIn, off: muted.map((row) => row.eventId) },
    events: rows.flatMap((r) => {
      if (!r.event) return []
      // Audit v5 H1: a listing that is no longer public leaves a
      // tombstone in its save's place (see tombstoneOf) instead of
      // dropping the save from the list altogether.
      // Deleted, unapproved, hidden/in-review, held-back/private
      // and cancelled/duplicate rows tombstone whole
      // (savedRowTombstoned, RED #788 H3 declared).
      if (savedRowTombstoned(r.event)) return [tombstoneOf(r.event)]
      const event = r.event
      const opened = stripCommunityGateFields(omitCommunitySecrets(redactCommunityPublic({
        ...event,
        description: event.description?.slice(0, 400) ?? null,
        lastVerifiedAt: event.lastVerifiedAt?.toISOString() ?? null,
      })))
      const { deletedAt: _deletedAt, approvalState: _approvalState, hidden: _hidden, moderationStatus: _moderationStatus, organiserName: _organiserName, ...publicOpened } = opened as typeof opened & { deletedAt?: unknown; approvalState?: unknown; hidden?: unknown; moderationStatus?: unknown }
      return [{ ...publicOpened, imageUrl: hasStoredImage(opened.imageUrl) ? opened.imageUrl!.trim() : null }]
    }),
  })
}

export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  return list(me.id)
}

/**
 * A Little local finds row is a Local listing, not a board event.
 * Confirm the dated listing, then let the signed-in device keep it.
 * SavedEvent can only point at an Event, and this does not write one.
 */
async function savedLocalListing(eventId: string) {
  const parsed = parseLocalSaveId(eventId)
  if (!parsed) return null
  const row = await prisma.localListing.findUnique({
    where: { id: parsed.listingId },
    select: { id: true, title: true, status: true, duplicateOfId: true, expiresAt: true, startDate: true, endDate: true, recurrence: true, recurUntil: true },
  })
  if (!row || row.status !== 'APPROVED' || row.duplicateOfId || row.expiresAt < new Date() || titleHeldBack(row.title)) {
    return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
  }
  if (!occurrences(row, parsed.date, parsed.date).includes(parsed.date)) {
    return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
  }
  return NextResponse.json({ ok: true })
}

/** body: { eventId, saved } toggles one. A bulk { ids } list is not imported — that copied one account's device cache onto the next person. */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const capped = await readJsonBodyCapped(req, SAVED_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return NextResponse.json({ error: 'That request is too large.' }, { status: 413 })
  }
  const b = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, any>
  if (Array.isArray(b.ids)) {
    return NextResponse.json({ error: 'Save one event at a time.' }, { status: 400 })
  }
  // Per-event reminder toggle (B10 / R-47): { eventId, reminder } mutes
  // or unmutes one saved event's day-before nudge, as a REMINDER-OFF
  // marker row. The account switch itself stays on /api/me PATCH.
  // Only events this account actually holds can be toggled — the row
  // for an event saved as another date of the same series counts,
  // matching how a save itself reads (lib/saved-scope).
  if (typeof b.eventId === 'string' && typeof b.reminder === 'boolean') {
    // Public judgement first, one indistinguishable not-found
    // (RED #789 H-A): a missing, non-public (hidden/cancelled/
    // duplicate/held-back), unheld and series-mate-only id all
    // answer the same 404 and write nothing — the toggle is not
    // an existence oracle, and no marker lands for an unjudged
    // row or through an unjudged series mate.
    const localParsed = parseLocalSaveId(b.eventId)
    if (localParsed) {
      const local = await savedLocalListing(b.eventId)
      if (!local || local.status !== 200) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
      if (b.reminder) await prisma.watchNotice.deleteMany({ where: { userId: me.id, kind: 'REMINDER-OFF', eventId: b.eventId } })
      else await prisma.watchNotice.createMany({ data: [{ userId: me.id, kind: 'REMINDER-OFF', eventId: b.eventId }], skipDuplicates: true })
      return NextResponse.json({ ok: true })
    }
    const ev = await prisma.event.findUnique({ where: { id: b.eventId }, select: { id: true, seriesKey: true, date: true, endDate: true, time: true, endTime: true, startsAt: true, endsAt: true, allDay: true, city: true, ...PUBLIC_JUDGEMENT_SELECT, ...SCHOOL_JUDGEMENT_SELECT } })
    if (!ev || !isPublicEventRow(ev) || isPastEvent(ev)) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    const held = await prisma.savedEvent.findUnique({ where: { userId_eventId: { userId: me.id, eventId: ev.id } }, select: { eventId: true } })
    if (!held) {
      const mates = ev.seriesKey
        ? await prisma.savedEvent.findMany({ where: { userId: me.id, event: { seriesKey: ev.seriesKey, AND: [...PUBLIC_EVENT_AND] } }, select: { eventId: true, event: { select: { ...PUBLIC_JUDGEMENT_SELECT, ...SCHOOL_JUDGEMENT_SELECT } } }, orderBy: [{ event: { date: 'asc' } }, { eventId: 'asc' }], take: 500 })
        : []
      if (!mates.some((mate) => isPublicEventRow(mate.event))) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }
    if (b.reminder) {
      await prisma.watchNotice.deleteMany({ where: { userId: me.id, kind: 'REMINDER-OFF', eventId: ev.id } })
    } else {
      await prisma.watchNotice.createMany({
        data: [{ userId: me.id, kind: 'REMINDER-OFF', eventId: ev.id }],
        skipDuplicates: true,
      })
    }
    return NextResponse.json({ ok: true })
  }
  if (typeof b.eventId === 'string') {
    if (b.saved) {
      const local = await savedLocalListing(b.eventId)
      if (local) return local
      const ev = await prisma.event.findUnique({ where: { id: b.eventId }, select: { id: true, ...PUBLIC_JUDGEMENT_SELECT, ...SCHOOL_JUDGEMENT_SELECT } })
      if (!ev || !isPublicEventRow(ev)) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
      const already = await prisma.savedEvent.findUnique({ where: { userId_eventId: { userId: me.id, eventId: ev.id } }, select: { eventId: true } })
      if (!already) {
        const priorSaves = await prisma.savedEvent.count({ where: { userId: me.id } })
        await prisma.savedEvent.createMany({ data: [{ userId: me.id, eventId: ev.id }], skipDuplicates: true })
        // D4: the day-before nudge arms automatically with the first
        // save. "First" is judged carefully — no saves before this one,
        // no reminder ever sent, no watch mail ever sent, and no
        // REMINDER-ARM marker. The marker is written when the arm fires
        // and when a person switches the nudge off in their account, so
        // a deliberate opt-out survives even a full unsave: a later save
        // can never silently re-arm. The account page states this
        // behaviour and carries the off switch.
        if (priorSaves === 0) {
          const prefs = await prisma.user.findUnique({ where: { id: me.id }, select: { reminderOptIn: true, lastWatchDigestAt: true, role: true } })
          // Event-goers only: promoter accounts have no Email card (no
          // visible off switch), and QA addresses are never emailed —
          // /api/me PATCH forces QA opt-ins off, and this arm must not
          // become a path around that.
          if (prefs && prefs.role === 'CONSUMER' && !isQaAccountEmail(me.email) && !prefs.reminderOptIn && !prefs.lastWatchDigestAt) {
            const notices = await prisma.watchNotice.count({ where: { userId: me.id, kind: { in: ['REMINDER', 'REMINDER-ARM'] } } })
            if (!notices) {
              await prisma.$transaction(async (tx) => {
                const armed = await tx.user.updateMany({ where: { id: me.id, reminderOptIn: false, lastWatchDigestAt: null }, data: { reminderOptIn: true } })
                if (armed.count) await tx.watchNotice.createMany({
                  data: [{ userId: me.id, kind: 'REMINDER-ARM', eventId: ev.id }],
                  skipDuplicates: true,
                })
              }).catch((err) => {
                // The save itself has succeeded; a lost marker must not
                // fail it. Any later opt-out writes the account marker.
                console.error('[saved] reminder arm marker', err instanceof Error ? err.message : err)
              })
            }
          }
        }
        const jar = await cookies()
        await recordLandingFromCookieJar((name) => jar.get(name)?.value, 'save')
        const { bumpEngagement } = await import('@/lib/engagement-store')
        await bumpEngagement(ev.id, 'SAVE')
        const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
        const { metricSurface } = await import('@/lib/organiser-reach')
        await recordProductMetrics([{ name: METRIC.save, subjectId: ev.id, subjectKind: 'event', dim: metricSurface(b.surface) }])
      }
    } else {
      await prisma.savedEvent.deleteMany({ where: { userId: me.id, eventId: b.eventId } })
    }
    return NextResponse.json({ ok: true })
  }
  return list(me.id)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
