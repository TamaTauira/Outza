import { prisma } from '@/lib/db'
import { emailSendingEnabled, redactEmails, sendEmail, siteUrl } from '@/lib/email'
import { CANONICAL_SITE_URL } from '@/lib/site-url'
import { recordMailDelivery } from '@/lib/mail-log'
import { isQaAccountEmail, liveSubscriberWhere } from '@/lib/qa-account'
import { pageReminderUsers } from '@/lib/reminder-paging'
import { emailDateRange, emailMetaLine } from '@/lib/email-brand'
import { unsubscribeApiUrl, unsubscribeUrl } from '@/lib/newsletter/links'
import { eventPath } from '@/lib/seo'
import { mapsDirectionsUrl } from '@/lib/place'
import { COMMUNITY_REDACTION_SELECT, PUBLIC_DISCOVERY_AND, hasStoredImage, redactCommunityPublic } from '@/lib/community-shared'
import {
  composeWatchEmail,
  emailPlace,
  emailPrice,
  emailWhen,
  followedCities,
  inReminderWindow,
  mailDue,
  matchCandidateFloor,
  prepareWatchLists,
  watchBandRange,
  type MailEvent,
  type WatchRow,
} from '@/lib/watch-shared'

const eventBits = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true, venueName: true, venueAddress: true, organiserName: true,
  city: true, category: true, suburb: true, seriesKey: true, status: true, duplicateOfId: true, isFree: true,
  price: true, priceMin: true, priceMax: true, allDay: true, imageUrl: true, imageColor: true,
  latitude: true, longitude: true, description: true,
  ...COMMUNITY_REDACTION_SELECT,
  imageAsset: { select: { status: true } },
  venue: { select: { claimStatus: true } },
} as const

type Listed = WatchRow & {
  imageUrl: string | null
  imageAsset: { status: string } | null
  venue: { claimStatus: string } | null
}

/** The city a watch send speaks for: the first followed city, else the first event's city. */
function watchCity(events: { city?: string | null }[], cities: string[]): string {
  return cities.find(Boolean) || events.find((event) => event.city)?.city || ''
}

function watchMeta(events: { date: Date | string; city?: string | null }[], cities: string[], now = new Date()): string | undefined {
  const city = watchCity(events, cities)
  if (!city) return undefined
  // Band start clamped to today in the band city (watchBandRange), so a
  // saved ongoing span that started yesterday cannot band today's email
  // with yesterday. The saved row itself is unchanged.
  const band = watchBandRange(events, city, now)
  if (!band) return undefined
  return emailMetaLine(city, emailDateRange(band.from, band.toExclusive))
}

function cardImage(ev: { id: string; imageUrl: string | null }): string | null {
  // Asset-only is imageless: the derivative of an absent/redacted
  // picture never becomes the mail card's picture.
  if (!hasStoredImage(ev.imageUrl)) return null
  return `${CANONICAL_SITE_URL}/api/nl/img?e=${encodeURIComponent(ev.id)}&k=thumb`
}

function toMail(input: Listed): MailEvent {
  // Public shape only: school/suburb-only street, pin and children
  // picture are redacted before place, directions or image read
  // the row — directions for a redacted school resolve to null.
  const ev = redactCommunityPublic(input)
  const price = emailPrice(ev)
  return {
    id: ev.id,
    title: ev.title,
    when: emailWhen(ev),
    venue: emailPlace(ev),
    href: `${siteUrl()}${eventPath(ev)}`,
    image: cardImage(ev),
    price: price?.text ?? null,
    priceKind: price?.kind ?? null,
    category: ev.category,
    imageColor: hasStoredImage(ev.imageUrl) ? ev.imageColor : null,
    directionsHref: mapsDirectionsUrl({
      latitude: ev.latitude,
      longitude: ev.longitude,
      venueAddress: ev.venueAddress,
      venueName: ev.venueName,
      suburb: ev.suburb,
      city: ev.city,
    }),
    claimed: ev.venue?.claimStatus === 'CLAIMED' ? 'venue' : null,
  }
}

async function savedUpcoming(userId: string, now = new Date()) {
  const rows = await prisma.savedEvent.findMany({
    where: { userId, event: { AND: [...PUBLIC_DISCOVERY_AND] } },
    orderBy: { event: { date: 'asc' } },
    take: 40,
    select: { event: { select: eventBits } },
  })
  return prepareWatchLists({
    saved: rows.map((row) => row.event),
    matches: [],
    cities: [],
    interests: [],
    venues: [],
    now,
  }).saved
}

async function matchingNew(
  saved: Listed[],
  tags: string[],
  venues: { venueName: string; city: string | null }[],
  cities: string[],
  now = new Date(),
) {
  if ((!tags.length && !venues.length) || !cities.length) return { saved: saved.slice(0, 8), matches: [] as Listed[] }
  const or = [
    ...(tags.length ? [{ category: { in: tags } }] : []),
    ...venues.map((venue) => ({
      venueName: { equals: venue.venueName, mode: 'insensitive' as const },
      ...(venue.city ? { city: { equals: venue.city, mode: 'insensitive' as const } } : {}),
    })),
  ]
  const rows = await prisma.event.findMany({
    where: {
      duplicateOfId: null,
      deletedAt: null,
      status: { in: ['SCHEDULED', 'RESCHEDULED'] },
      city: { in: cities },
      // Start-day floor in the query, not now-36h: yesterday-starting rows
      // sort first and would crowd today's rows out of take: 80 before
      // prepareWatchLists filters them. Floor is the earliest followed
      // city's today, so a city still on yesterday (Perth on Monday
      // evening) keeps its listings; the per-event filter judges exactly.
      date: { gte: matchCandidateFloor(cities, now) },
      AND: [...PUBLIC_DISCOVERY_AND],
      OR: or,
    },
    orderBy: [{ date: 'asc' }, { time: 'asc' }],
    take: 80,
    select: eventBits,
  })
  const prepared = prepareWatchLists({
    saved,
    matches: rows,
    cities,
    interests: tags,
    venues,
    now,
  })
  return { saved: prepared.saved.slice(0, 8), matches: prepared.matches.slice(0, 5) }
}

export async function sendWatchDigest(userId: string, opts: { test?: boolean } = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, email: true, emailOptIn: true, emailFrequency: true, lastWatchDigestAt: true, preferredCategories: true,
      preferredCities: true, homeCity: true, birthYear: true,
      venueFollows: { select: { venueName: true, city: true } },
    },
  })
  if (!user) return { ok: false as const, error: 'Account not found' }
  if (isQaAccountEmail(user.email)) return { ok: false as const, skipped: true as const, reason: 'qa-account' }
  // Children's Code birth-year invariant, held inside the function itself
  // (board email audit P2-8): the watch digest is marketing mail, so an
  // account with no birth year on record never receives one — no caller,
  // cron or otherwise, can bypass this by forgetting the filter on its own
  // query. The gate is unconditional: the self-only test previews go through
  // the same door, so a preview for an unascertained account returns this
  // skip instead of sending. Production behaviour is unchanged — every
  // production caller already filters birthYear: { not: null }.
  if (user.birthYear == null) return { ok: false as const, skipped: true as const, reason: 'birth-year-unascertained' }
  const now = new Date()
  const saved = await savedUpcoming(user.id, now)
  const cities = followedCities(user.preferredCities, user.homeCity)
  const hasFollows = user.preferredCategories.length > 0 || user.venueFollows.length > 0
  if (!opts.test && !user.emailOptIn) return { ok: false as const, skipped: true as const, reason: 'opt-out' }
  if (!opts.test && !saved.length && user.venueFollows.length === 0) return { ok: false as const, skipped: true as const, reason: 'nothing-to-follow' }
  if (!opts.test && !mailDue(user.lastWatchDigestAt, user.emailFrequency)) return { ok: false as const, skipped: true as const, reason: 'not-due' }
  const picked = hasFollows
    ? await matchingNew(saved, user.preferredCategories, user.venueFollows, cities, now)
    : { saved: saved.slice(0, 8), matches: [] as typeof saved }
  const home = siteUrl()
  const listed = [...picked.saved, ...picked.matches]
  const mail = composeWatchEmail({
    saved: picked.saved.map(toMail),
    matches: picked.matches.map(toMail),
    manageHref: `${home}/account`,
    unsubscribeHref: unsubscribeUrl(user.id),
    homeHref: home,
    meta: watchMeta(listed, cities, now),
    city: watchCity(listed, cities),
  })
  if (!mail) return { ok: false as const, skipped: true as const, reason: 'empty' }
  if (!emailSendingEnabled()) {
    console.error('[watchlist] digest skipped: email sending is turned off')
    await recordMailDelivery({ kind: 'watchlist', userId: user.id, status: 'disabled', error: 'Email sending is turned off' })
    return { ok: false as const, disabled: true as const, error: 'Email sending is turned off' }
  }
  const sent = await sendEmail({
    to: user.email,
    subject: opts.test ? `[Preview] ${mail.subject}` : mail.subject,
    html: mail.html,
    text: mail.text,
    kind: 'marketing',
    unsubscribeUrl: unsubscribeApiUrl(user.id),
  })
  if (!sent.ok) {
    const status = sent.restricted ? 'restricted' : 'failed'
    const safe = redactEmails(sent.error)
    console.error(`[watchlist] digest user=${user.id} status=${status} ${safe}`)
    await recordMailDelivery({ kind: 'watchlist', userId: user.id, status, error: safe })
    return { ...sent, error: safe }
  }
  await recordMailDelivery({ kind: 'watchlist', userId: user.id, status: opts.test ? 'test' : 'sent' })
  if (!opts.test) await prisma.user.update({ where: { id: user.id }, data: { lastWatchDigestAt: new Date() } })
  return { ok: true as const }
}

export async function sendDueReminders() {
  if (!emailSendingEnabled()) return { checked: 0, sent: 0, skipped: 0, failed: 0 }
  let sent = 0
  let skipped = 0
  let failed = 0
  // Page through the WHOLE eligible set in id order (lib/reminder-paging):
  // the old bare `take: 200` re-read the same first accounts on every run
  // and never reached anyone past the cap (B3 red review, F9). The
  // per-user body below is unchanged — the WatchNotice rows it reads and
  // writes still dedupe the actual sends, so a full pass cannot
  // double-send.
  const checked = await pageReminderUsers(
    (afterId, take) => prisma.user.findMany({
      // Ascertained accounts only — reminders are marketing mail
      // (Children's Code P0 §1.5, red review H1), so an unascertained
      // account's stored reminderOptIn cannot take effect.
      where: { reminderOptIn: true, birthYear: { not: null } },
      select: { id: true, email: true },
      orderBy: { id: 'asc' },
      take,
      ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
    }),
    async (user) => {
      // QA addresses are never emailed (house rule) — the same guard
      // sendWatchDigest applies, held here too so no opt-in path can
      // route mail to a test account.
      if (isQaAccountEmail(user.email)) { skipped++; return }
      const saved = await savedUpcoming(user.id)
      const due = saved.filter((ev) => inReminderWindow(ev.date.toISOString().slice(0, 10), ev.time, ev.city))
      if (!due.length) { skipped++; return }
      const already = await prisma.watchNotice.findMany({
        where: { userId: user.id, kind: { in: ['REMINDER', 'REMINDER-OFF'] }, eventId: { in: due.map((ev) => ev.id) } },
        select: { eventId: true, kind: true },
      })
      // REMINDER: already nudged about this one. REMINDER-OFF: the person
      // muted this event's nudge on its Saved card (B10 / R-47) — it never
      // joins a reminder mail, though it stays in the watch digest.
      const seen = new Set(already.map((row) => row.eventId))
      const fresh = due.filter((ev) => !seen.has(ev.id)).slice(0, 6)
      if (!fresh.length) { skipped++; return }
      const home = siteUrl()
      const mail = composeWatchEmail({
        saved: fresh.map(toMail),
        matches: [],
        reminders: true,
        manageHref: `${home}/account`,
        unsubscribeHref: unsubscribeUrl(user.id),
        homeHref: home,
        meta: watchMeta(fresh, [fresh[0]?.city || '']),
        city: watchCity(fresh, [fresh[0]?.city || '']),
      })
      if (!mail) { skipped++; return }
      const result = await sendEmail({
        to: user.email,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        kind: 'marketing',
        unsubscribeUrl: unsubscribeApiUrl(user.id),
      })
      if (!result.ok) {
        failed++
        const status = result.restricted ? 'restricted' : 'failed'
        const safe = redactEmails(result.error)
        console.error(`[watchlist] reminder user=${user.id} status=${status} ${safe}`)
        await recordMailDelivery({ kind: 'reminder', userId: user.id, status, error: safe })
        return
      }
      await prisma.watchNotice.createMany({
        data: fresh.map((ev) => ({ userId: user.id, kind: 'REMINDER', eventId: ev.id })),
        skipDuplicates: true,
      })
      await recordMailDelivery({ kind: 'reminder', userId: user.id, status: 'sent' })
      sent++
    },
  )
  return { checked, sent, skipped, failed }
}

export async function runWatchMail() {
  if (!emailSendingEnabled()) {
    console.error('[watchlist] skipped: email sending is turned off')
    await recordMailDelivery({ kind: 'watchlist-run', status: 'disabled', error: 'Email sending is turned off' })
    return {
      disabled: true,
      digests: { checked: 0, sent: 0, skipped: 0, failed: 0 },
      reminders: { checked: 0, sent: 0, skipped: 0, failed: 0 },
    }
  }
  // Opted-in accounts only. Category follows stay on the newsletter; this mail needs a save or a venue follow.
  // Frequency is elapsed time from lastWatchDigestAt. Reminder windows use the event city's timezone separately.
  // Children's Code P0 (P0-PLAN §1.5, red review H1): the watch digest
  // and the saved-event reminders are marketing mail (the catalogue
  // classifies them so, and both send with kind 'marketing'), so the
  // ascertainment rule applies here exactly as on the weekly digest —
  // an account with no birth year on record is excluded regardless of
  // its stored opt-ins. (Moved/cancelled notices for a member's own
  // saves are a separate transactional flow and are not sent here.)
  const users = await prisma.user.findMany({
    where: { ...liveSubscriberWhere(), birthYear: { not: null } },
    select: { id: true, emailFrequency: true, lastWatchDigestAt: true, venueFollows: { select: { userId: true }, take: 1 }, saved: { select: { userId: true }, take: 1 } },
    take: 300,
  })
  let sent = 0
  let skipped = 0
  let failed = 0
  for (const user of users) {
    if (!mailDue(user.lastWatchDigestAt, user.emailFrequency)) { skipped++; continue }
    if (!user.saved.length && !user.venueFollows.length) { skipped++; continue }
    try {
      const result = await sendWatchDigest(user.id)
      if (result.ok) sent++
      else if ('skipped' in result && result.skipped) skipped++
      else failed++
    } catch (err) {
      failed++
      const safe = redactEmails(err instanceof Error ? err.message : 'send failed')
      console.error(`[watchlist] digest user=${user.id} ${safe}`)
      await recordMailDelivery({ kind: 'watchlist', userId: user.id, status: 'failed', error: safe })
    }
  }
  const reminders = await sendDueReminders()
  const summary = { digests: { checked: users.length, sent, skipped, failed }, reminders }
  console.log('[watchlist] done', summary)
  await recordMailDelivery({
    kind: 'watchlist-run',
    status: failed || reminders.failed ? 'failed' : 'ok',
    error: `digests sent=${sent} skipped=${skipped} failed=${failed}; reminders sent=${reminders.sent} skipped=${reminders.skipped} failed=${reminders.failed}`,
  })
  return summary
}
