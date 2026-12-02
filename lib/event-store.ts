import crypto from 'crypto'
import { prisma } from '@/lib/prisma'
import { classifyCategory, checkLGBTI, reconcileSuburb } from '@/lib/categories'
import { DEFAULT_CITY, tidyVenueName } from '@/lib/cities'
import { normalizeTitle, normalizeVenue } from '@/lib/quality'
import { fieldConflicts, scheduleFields, venueKey } from '@/lib/listing-window'
import { assertNoOwnershipTransfer, decideDuplicate, listingUrlAliases } from '@/lib/event-identity'
import { guardAgainstWeakerSource, planLinkedFill } from '@/lib/linked-fill'
import { findEventIdBySourceKey, recordContribution, rememberSource } from '@/lib/source-record'
import { recordFieldConflict } from '@/lib/listing-audit'
import { readPrice } from '@/lib/price'
import { assetIdFor, bestSourceUrl } from '@/lib/images/source-url'
import { displayPendingData } from '@/lib/images/display-spec'
import { toSydneyParts } from '@/lib/event-store-parts'
import { sanitizeDbText, sanitizeDbUrl } from '@/lib/db-text'
import { sanitizeDescription } from '@/lib/description-text'
import { normalizeListingUrls, usableUrl } from '@/lib/listing-link'
import { remainingBudgetMs, sourceFetchSignal, sourceOverBudget } from '@/lib/source-budget'
import { applyProtectedRefresh } from '@/lib/event-overrides'
import { updateIsVerificationOnly } from '@/lib/listing-touch'
import { listingModeration, statusFromTitle } from '@/lib/listing-moderation'
import { occurrenceEnded, sameShowing, titleAgreesWithSession } from '@/lib/listing-visibility'

const venueIdCache = new Map<string, string | null>()

function noteStatusChange(eventId: string, previous: string, next: string | undefined, previousWhen?: { date?: Date | null; time?: string | null }) {
  if (!next || previous === next) return
  if (next !== 'CANCELLED' && next !== 'POSTPONED' && next !== 'RESCHEDULED') return
  void import('@/lib/listing-change-mail')
    .then((mod) => mod.notifyEventStatusChange(eventId, previous, next, previousWhen))
    .catch((err) => console.error('[email] listing change', err instanceof Error ? err.message : err))
}

/** Fills a missing venue link. Never moves an event that already has one. */
async function fillVenueLink(eventId: string, city: string, venueName: string, current: string | null | undefined) {
  if (current) return
  const name = venueName.trim()
  if (name.length < 2 || /^(tba|online|various|multiple venues)$/i.test(name)) return
  const key = venueKey(city, name)
  let venueId = venueIdCache.get(key)
  if (venueId === undefined) {
    const row = await prisma.venue.findUnique({ where: { key }, select: { id: true } }).catch(() => null)
    venueId = row?.id ?? null
    venueIdCache.set(key, venueId)
  }
  if (!venueId) return
  await prisma.event.updateMany({ where: { id: eventId, venueId: null }, data: { venueId } }).catch(() => {})
}

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

export interface RawEvent {
  title: string
  description?: string | null
  date: string // YYYY-MM-DD (Sydney local)
  time?: string | null // HH:MM
  endDate?: string | null // YYYY-MM-DD
  endTime?: string | null // HH:MM
  venueName: string
  venueAddress?: string | null
  genres?: string[]
  price?: string | null
  isFree?: boolean
  imageUrl?: string | null
  ticketUrl?: string | null
  sourceUrl?: string | null
  latitude?: number | null
  longitude?: number | null
  source: string
  city?: string
  status?: string | null
  feesIncluded?: boolean | null
  galleryUrls?: string[]
  accessibilityInfo?: string | null
  ageRestriction?: string | null
  organiserName?: string | null
  organiserUrl?: string | null
  /** Stable id from the source. Different ids from the same source are different sessions. */
  externalId?: string | null
  /** This save is one session of a multi-session listing (a split multi-day
   * run). Sibling sessions sharing the externalId are separate rows, not a
   * reschedule of the first session's row. */
  multiSession?: boolean
  /** The source states the event is attended online. Null/absent: no evidence either way. */
  isOnline?: boolean | null
}

export function makeDedupeHash(title: string, date: string, venue: string): string {
  const normalized = `${title}|${date}|${venue}`.toLowerCase().replace(/\s+/g, ' ').trim()
  return crypto.createHash('md5').update(normalized).digest('hex')
}

export { toSydneyParts }

export function sydneyToday(): Date {
  return new Date(`${toSydneyParts(new Date()).date}T00:00:00.000Z`)
}

function normTime(t?: string | null): string | null {
  if (!t) return null
  const m = t.match(/^(\d{1,2}):(\d{2})/)
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null
}

function cleanText(s?: string | null, max = 600): string {
  return sanitizeDbText(s, max)
}

export function makeSeriesKey(title: string, venue: string, city: string): string {
  return crypto.createHash('md5').update(`${normalizeTitle(title)}|${normalizeVenue(venue)}|${city}`).digest('hex')
}

const STATUS_UPDATABLE = new Set(['CANCELLED', 'POSTPONED', 'RESCHEDULED', 'SOLD_OUT', 'SCHEDULED'])

function pinOnly(pin: { lat: number; lng: number } | null, existing: { latitude: number | null; longitude: number | null }) {
  if (!pin || (existing.latitude != null && existing.longitude != null)) return {}
  return { latitude: pin.lat, longitude: pin.lng }
}

/** Restamp last-checked without moving updatedAt, so unchanged listings stay off the job watermark. */
async function touchVerified(id: string, at: Date) {
  await prisma.$executeRaw`UPDATE "Event" SET "lastVerifiedAt" = ${at} WHERE "id" = ${id}`
}

function finitePin(lat?: number | null, lng?: number | null): { lat: number; lng: number } | null {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return { lat, lng }
}

/** Street addresses are geocoded. Pages are fetched only when the feed had no street. */
async function fillPinFromListing(input: { city: string; venueName: string; address: string | null; url: string | null }) {
  const { isStreetAddress } = await import('@/lib/listing-venue')
  const { enrichMissingPin } = await import('@/lib/venue-coords')
  return enrichMissingPin({ ...input, allowFetch: !isStreetAddress(input.address) })
}

export async function saveEvent(ev: RawEvent): Promise<boolean> {
  if (!ev.title || !/^\d{4}-\d{2}-\d{2}$/.test(ev.date)) return false
  const title = cleanText(ev.title, 250)
  if (!title) return false
  const description = sanitizeDescription(ev.description)
  const date = new Date(`${ev.date}T00:00:00.000Z`)
  if (date < sydneyToday()) return false
  if (!titleAgreesWithSession(title, ev.date)) return false
  const city = ev.city ?? DEFAULT_CITY
  const rawVenue = cleanText(ev.venueName, 200) || 'TBA'
  let suburb = reconcileSuburb(null, rawVenue, ev.venueAddress, city)
  let venueName = tidyVenueName(rawVenue, ev.venueAddress, city)
  const { category, subTags } = classifyCategory(title, description, ev.genres ?? [])
  const isLGBTI = checkLGBTI(title, description, ev.genres ?? [])
  const parsedPrice = readPrice(ev.price, Boolean(ev.isFree))
  const isFree = parsedPrice.isFree
  const price = parsedPrice.price
  const time = normTime(ev.time)
  const endTime = normTime(ev.endTime)
  if (occurrenceEnded({ title, date: ev.date, endDate: ev.endDate, time, endTime, city }, new Date())) return false
  const endDate = ev.endDate && ev.endDate !== ev.date ? new Date(`${ev.endDate}T00:00:00.000Z`) : null
  const dedupeHash = makeDedupeHash(title, ev.date, venueName)
  const legacyHash = makeDedupeHash(title, ev.date, rawVenue)
  const titled = statusFromTitle(title)
  const status = titled ?? (ev.status && STATUS_UPDATABLE.has(ev.status) ? ev.status : 'SCHEDULED')
  const moderation = listingModeration(title, description)
  const range = { min: parsedPrice.min, max: parsedPrice.max }
  const now = new Date()
  const imageUrl = bestSourceUrl(sanitizeDbUrl(ev.imageUrl, 2000))
  let venueAddress = ev.venueAddress ? cleanText(ev.venueAddress, 500) : ''
  const galleryUrls = (ev.galleryUrls ?? []).map((u) => sanitizeDbUrl(u, 2000)).filter((u): u is string => !!u).slice(0, 8)
  // Repair escapes and unpaired surrogates before and after URL normalisation.
  // usableUrl still cuts with slice(), which can split an emoji.
  const links = normalizeListingUrls({
    source: ev.source,
    ticketUrl: sanitizeDbUrl(ev.ticketUrl, 2000),
    sourceUrl: sanitizeDbUrl(ev.sourceUrl, 2000),
    organiserUrl: sanitizeDbUrl(ev.organiserUrl, 2000),
  })
  const storedLinks = {
    ticketUrl: sanitizeDbUrl(links.ticketUrl, 500),
    sourceUrl: sanitizeDbUrl(links.sourceUrl, 500),
    organiserUrl: sanitizeDbUrl(links.organiserUrl, 500),
  }
  const sched = scheduleFields({
    date: ev.date,
    endDate: ev.endDate,
    time,
    endTime,
    city,
    status,
    source: ev.source,
    isFree,
    price,
    title,
    venueName,
    venueAddress: venueAddress || null,
    latitude: ev.latitude,
    lastVerifiedAt: now,
    organiserName: ev.organiserName,
  })

  const data = {
    description, time, endTime, endDate, category, subTags, isLGBTI, isFree, price,
    imageUrl,
    priceMin: range.min, priceMax: range.max, feesIncluded: ev.feesIncluded ?? null,
    status, statusSource: status === 'SCHEDULED' ? null : ev.source, lastVerifiedAt: now,
    hidden: moderation.hidden, moderationStatus: moderation.moderationStatus,
    timezone: sched.timezone, allDay: sched.allDay, startsAt: sched.startsAt, endsAt: sched.endsAt,
    confidenceScore: sched.confidenceScore,
    // A refresh that omits a link must not wipe one we already stored.
    ...(storedLinks.ticketUrl ? { ticketUrl: storedLinks.ticketUrl } : {}),
    ...(storedLinks.sourceUrl ? { sourceUrl: storedLinks.sourceUrl } : {}),
    ...(storedLinks.organiserUrl ? { organiserUrl: storedLinks.organiserUrl } : {}),
    // Visitor details only overwrite when the source actually supplies them
    ...(galleryUrls.length ? { galleryUrls } : {}),
    ...(ev.accessibilityInfo ? { accessibilityInfo: cleanText(ev.accessibilityInfo, 1000) } : {}),
    ...(ev.ageRestriction ? { ageRestriction: cleanText(ev.ageRestriction, 120) } : {}),
    ...(ev.organiserName ? { organiserName: cleanText(ev.organiserName, 160) } : {}),
    ...(ev.isOnline != null ? { isOnline: ev.isOnline } : {}),
  }

  const eventSelect = {
    id: true, dedupeHash: true, source: true, sources: true, imageUrl: true, imageAssetId: true, imageLocked: true,
    organiserEditedAt: true, communityKey: true, latitude: true, longitude: true, title: true, venueName: true,
    venueAddress: true, suburb: true, city: true, date: true, status: true, statusSource: true, time: true, endTime: true, endDate: true,
    category: true, subTags: true, isLGBTI: true, isOnline: true, seriesKey: true,
    price: true, priceMin: true, priceMax: true, isFree: true, feesIncluded: true, description: true, lastVerifiedAt: true,
    ticketUrl: true, sourceUrl: true, organiserUrl: true, organiserName: true,
    galleryUrls: true, accessibilityInfo: true, ageRestriction: true,
    timezone: true, allDay: true, startsAt: true, endsAt: true, confidenceScore: true,
    duplicateOfId: true, venueId: true,
  } as const
  const externalId = ev.externalId?.trim() || null
  const identityUrl = storedLinks.sourceUrl || storedLinks.ticketUrl
  const hit = await findEventIdBySourceKey({ source: ev.source, externalId, url: identityUrl, date: ev.date, time, multiSession: ev.multiSession })
  let linkedId = hit?.eventId ?? null
  let existing = linkedId
    ? await prisma.event.findUnique({ where: { id: linkedId }, select: eventSelect })
    : null
  // A shared tour URL used to return another night's row. Never copy this start onto that night.
  if (existing && hit && !hit.reschedule && existing.date.toISOString().slice(0, 10) !== ev.date) {
    linkedId = null
    existing = null
  }
  if (!existing) {
    existing = await prisma.event.findFirst({
      where: { dedupeHash: { in: [...new Set([dedupeHash, legacyHash])] } },
      select: eventSelect,
    })
  }
  if (existing?.duplicateOfId) {
    const canonical = await prisma.event.findUnique({ where: { id: existing.duplicateOfId }, select: eventSelect })
    if (canonical && !canonical.duplicateOfId) existing = canonical
  }
  if (!existing && identityUrl) {
    const aliases = listingUrlAliases(identityUrl)
    if (aliases.length) {
      const urlHits = await prisma.event.findMany({
        where: {
          duplicateOfId: null,
          communityKey: null,
          OR: [
            { sourceUrl: { in: aliases } },
            { ticketUrl: { in: aliases } },
            { organiserUrl: { in: aliases } },
          ],
        },
        select: eventSelect,
        take: 200,
      })
      const incomingPin = finitePin(ev.latitude, ev.longitude)
      const urlHit = urlHits.find((row) => decideDuplicate(
        {
          title: row.title, venueName: row.venueName, city: row.city,
          date: row.date.toISOString().slice(0, 10), time: row.time,
          source: row.source, url: row.sourceUrl || row.ticketUrl || row.organiserUrl,
          address: row.venueAddress, lat: row.latitude, lng: row.longitude,
        },
        {
          title, venueName, city, date: ev.date, time, source: ev.source, url: identityUrl,
          address: venueAddress || null, lat: incomingPin?.lat, lng: incomingPin?.lng,
        },
      ).action === 'link')
      if (urlHit) {
        existing = urlHit
        linkedId = urlHit.id
      }
    }
  }
  const identityHit = !!existing && existing.id === linkedId
  let pin = finitePin(ev.latitude, ev.longitude)
  if (!pin && !(existing && existing.latitude != null && existing.longitude != null) && ev.source !== 'community') {
    const filled = await fillPinFromListing({
      city,
      venueName,
      address: venueAddress || null,
      url: storedLinks.sourceUrl || storedLinks.ticketUrl || storedLinks.organiserUrl,
    }).catch(() => null)
    if (filled) {
      if (filled.lat != null && filled.lng != null) pin = { lat: filled.lat, lng: filled.lng }
      // The listing page's own attendance verdict, when the feed gave
      // none: persist it, so display can prefer "Online" over the
      // physical venue an online listing happens to carry.
      if (ev.isOnline == null && (filled.attendance === 'online' || filled.attendance === 'place')) {
        Object.assign(data, { isOnline: filled.attendance === 'online' })
      }
      if (filled.venueAddress) {
        venueAddress = cleanText(filled.venueAddress, 500)
        venueName = tidyVenueName(filled.venueName, venueAddress, city)
        suburb = reconcileSuburb(suburb, venueName, venueAddress, city)
      }
    }
  }
  if (pin) Object.assign(data, { latitude: pin.lat, longitude: pin.lng })
  const crossFill = {
    time, endTime, price, isFree, priceMin: range.min, priceMax: range.max, feesIncluded: ev.feesIncluded ?? null,
    status, imageUrl, description, title, venueName,
    endDate: ev.endDate && ev.endDate !== ev.date ? ev.endDate : null,
    venueAddress: venueAddress || null,
    latitude: pin?.lat ?? null,
    longitude: pin?.lng ?? null,
    ...storedLinks,
  }
  if (existing) {
    if (existing.source === 'community' || existing.communityKey) {
      // Community listings are curated in the Local system, so a source
      // refresh never overwrites one — but the refusal is logged, with the
      // row and the incoming source named. A silent refusal made a stuck
      // row indistinguishable from a listing the feed had stopped sending.
      console.warn(`[event-store] save refused: event ${existing.id} is community-owned (source ${existing.source}, communityKey ${existing.communityKey ?? 'none'}); incoming ${ev.source} save not applied`)
      return false
    }
    const sources = existing.sources.includes(ev.source) ? existing.sources : [...existing.sources, ev.source]
    const incomingFields = {
      title,
      description,
      date: ev.date,
      time,
      endTime,
      venueName,
      venueAddress: venueAddress || null,
      status,
      price,
      category,
      imageUrl,
    }
    const legacyLock = { sources, lastVerifiedAt: new Date(), ...(status === 'CANCELLED' ? { status } : {}) }
    if (existing.source === ev.source) {
      const { imageUrl: _img, ...rest } = data
      const update: Record<string, unknown> = {
        ...rest, sources, venueName, suburb, city,
        seriesKey: makeSeriesKey(title, venueName, city),
        ...(venueAddress ? { venueAddress } : {}),
      }
      if (dedupeHash !== existing.dedupeHash) {
        const clash = await prisma.event.findUnique({ where: { dedupeHash }, select: { id: true } })
        if (!clash) {
          update.dedupeHash = dedupeHash
          if (identityHit) update.date = date
        }
      }
      // Admin-replaced artwork is locked; a source that drops its image keeps the one we have.
      // A venue image correction is an active override, so the protected refresh drops this write.
      const imageChanging = !existing.imageLocked && !!imageUrl && imageUrl !== existing.imageUrl
      if (imageChanging) {
        update.imageUrl = imageUrl
        Object.assign(update, displayPendingData)
        if (existing.imageAssetId && existing.imageAssetId !== assetIdFor(imageUrl)) update.imageAssetId = null
      }
      // Per-field corrections keep their values. Other fields, including artwork, still refresh.
      if (await applyProtectedRefresh(existing.id, incomingFields, update)) {
        noteStatusChange(existing.id, existing.status, typeof update.status === 'string' ? update.status : status, { date: existing.date, time: existing.time })
        await rememberSource({ eventId: existing.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
        await fillVenueLink(existing.id, city, venueName, existing.venueId)
        return true
      }
      if (imageChanging && update.imageUrl && existing.imageAssetId && existing.imageAssetId !== assetIdFor(imageUrl)) {
        await prisma.imageHistory.create({
          data: { eventId: existing.id, oldAssetId: existing.imageAssetId, oldUrl: existing.imageUrl, newUrl: imageUrl, reason: 'SOURCE_UPDATE' },
        })
      }
      // Older organiser edits lock the whole listing. Cancellation from the source still lands.
      if (existing.organiserEditedAt) {
        const locked = { ...legacyLock, ...pinOnly(pin, existing) }
        assertNoOwnershipTransfer(locked)
        await prisma.event.update({ where: { id: existing.id }, data: locked })
        noteStatusChange(existing.id, existing.status, typeof locked.status === 'string' ? locked.status : undefined, { date: existing.date, time: existing.time })
        await rememberSource({ eventId: existing.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
        await fillVenueLink(existing.id, city, venueName, existing.venueId)
        return true
      }
      const guarded = guardAgainstWeakerSource(existing, update)
      if (updateIsVerificationOnly(existing as unknown as Record<string, unknown>, guarded)) {
        await touchVerified(existing.id, now)
        await rememberSource({ eventId: existing.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
        await fillVenueLink(existing.id, city, venueName, existing.venueId)
        return true
      }
      assertNoOwnershipTransfer(guarded)
      await prisma.event.update({ where: { id: existing.id }, data: guarded })
      noteStatusChange(existing.id, existing.status, typeof guarded.status === 'string' ? guarded.status : undefined, { date: existing.date, time: existing.time })
      await rememberSource({ eventId: existing.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
    } else {
      if (await applyProtectedRefresh(existing.id, incomingFields, { sources, lastVerifiedAt: new Date() })) {
        noteStatusChange(existing.id, existing.status, status === 'CANCELLED' ? status : undefined, { date: existing.date, time: existing.time })
        await rememberSource({ eventId: existing.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
        await fillVenueLink(existing.id, city, venueName, existing.venueId)
        return true
      }
      if (existing.organiserEditedAt) {
        const locked = { ...legacyLock, ...pinOnly(pin, existing) }
        assertNoOwnershipTransfer(locked)
        await prisma.event.update({ where: { id: existing.id }, data: locked })
        noteStatusChange(existing.id, existing.status, typeof locked.status === 'string' ? locked.status : undefined, { date: existing.date, time: existing.time })
        await rememberSource({ eventId: existing.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
        await fillVenueLink(existing.id, city, venueName, existing.venueId)
        return true
      }
      await mergeInto(existing.id, ev.source, sources, crossFill)
      await rememberSource({ eventId: existing.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
    }
    await fillVenueLink(existing.id, city, venueName, existing.venueId)
    return true
  }

  // A cancelled listing we have never seen is not worth adding
  if (status === 'CANCELLED') return false

  // Cross-source duplicate: a fuzzy title/venue/time match on the same day in the same city.
  // A listing's twin shares its start time, so that small set is scanned
  // first: on a peak day the day-wide scan caps at 400 unordered rows and
  // the twin could sit past the cut. The day-wide scan runs only when the
  // timed scan finds no twin, and stays as the fallback for twins whose
  // start time is blank on one side.
  const candidateSelect = {
    id: true, title: true, venueName: true, venueAddress: true, time: true, sources: true, source: true, organiserName: true,
    ticketUrl: true, sourceUrl: true, latitude: true, longitude: true, status: true,
  }
  const incomingIdentity = {
    title, venueName, city, date: ev.date, time, source: ev.source, organiserName: ev.organiserName,
    externalId, url: identityUrl, address: venueAddress || null, status,
    lat: pin?.lat ?? ev.latitude ?? null, lng: pin?.lng ?? ev.longitude ?? null,
  }
  type CandidateRow = {
    id: string; title: string; venueName: string; venueAddress: string | null; time: string | null
    sources: string[]; source: string; organiserName: string | null
    ticketUrl: string | null; sourceUrl: string | null; latitude: number | null; longitude: number | null
    status: string
  }
  const findLinks = (rows: CandidateRow[]) => rows
    .map((c) => ({
      c,
      d: decideDuplicate(
        {
          title: c.title, venueName: c.venueName, city, date: ev.date, time: c.time, source: c.source, organiserName: c.organiserName,
          address: c.venueAddress, url: c.sourceUrl || c.ticketUrl, lat: c.latitude, lng: c.longitude, status: c.status,
        },
        incomingIdentity,
      ),
    }))
    .filter((x) => x.d.action === 'link')
  let candidates: CandidateRow[] = time
    ? await prisma.event.findMany({
        where: { date, city, time, duplicateOfId: null, communityKey: null },
        select: candidateSelect,
        take: 400,
      })
    : []
  let timedLinks = findLinks(candidates)
  // A strong link (exact id or URL) beats a near-title link wherever each
  // sits, so the day-wide scan runs whenever the timed scan produced no
  // strong link — an exact twin whose stored start differs slightly, or
  // is blank, must be considered before a variant swallows the listing.
  let dup = timedLinks.find((x) => x.d.confidence >= 98)?.c
  if (!dup) {
    const dayCandidates = await prisma.event.findMany({
      where: { date, city, duplicateOfId: null, communityKey: null },
      select: candidateSelect,
      take: 400,
    })
    const timedIds = new Set(candidates.map((c) => c.id))
    const fresh = dayCandidates.filter((c) => !timedIds.has(c.id))
    const dayLinks = findLinks(fresh)
    dup = dayLinks.find((x) => x.d.confidence >= 98)?.c ?? timedLinks[0]?.c ?? dayLinks[0]?.c
    candidates = [...candidates, ...fresh]
  }
  if (dup) {
    const sources = dup.sources.includes(ev.source) ? dup.sources : [...dup.sources, ev.source]
    await mergeInto(dup.id, ev.source, sources, crossFill)
    await rememberSource({ eventId: dup.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
    return false
  }
  const incomingShowing = { title, venueName, city, date: ev.date, time, ticketUrl: storedLinks.ticketUrl, source: ev.source }
  const near = candidates.find((c) => titleAgreesWithSession(c.title, ev.date) && sameShowing(
    { title: c.title, venueName: c.venueName, city, date: ev.date, time: c.time, ticketUrl: c.ticketUrl, source: c.source },
    incomingShowing,
  ))
  if (near) return false

  assertNoOwnershipTransfer(data)
  const created = await prisma.event.create({
    data: {
      ...data, title, date, venueName,
      venueAddress: venueAddress || null,
      suburb,
      source: ev.source, sources: [ev.source], dedupeHash, city,
      seriesKey: makeSeriesKey(title, venueName, city),
      ...(imageUrl ? displayPendingData : {}),
    },
  })
  await rememberSource({ eventId: created.id, source: ev.source, externalId, url: identityUrl, date: ev.date, time })
  await fillVenueLink(created.id, city, venueName, null)
  return true
}

/** Another source confirmed an event we already list: record it and fill gaps, never overwrite a reliable value. */
async function mergeInto(
  id: string,
  source: string,
  sources: string[],
  f: {
    time: string | null
    endTime: string | null
    endDate?: string | null
    price: string | null
    isFree?: boolean
    priceMin?: number | null
    priceMax?: number | null
    feesIncluded?: boolean | null
    status: string
    imageUrl?: string | null
    description?: string | null
    title?: string
    venueName?: string
    venueAddress?: string | null
    latitude?: number | null
    longitude?: number | null
    ticketUrl?: string | null
    sourceUrl?: string | null
    organiserUrl?: string | null
  },
) {
  const cur = await prisma.event.findUnique({
    where: { id },
    select: {
      id: true, title: true, venueName: true, venueAddress: true, suburb: true, city: true, date: true,
      time: true, endTime: true, endDate: true, price: true, priceMin: true, priceMax: true, isFree: true,
      feesIncluded: true, latitude: true, longitude: true, ticketUrl: true, sourceUrl: true, organiserUrl: true,
      imageUrl: true, imageLocked: true, description: true, source: true, sources: true, status: true, statusSource: true,
      category: true, subTags: true, isLGBTI: true, seriesKey: true,
      organiserName: true, galleryUrls: true, accessibilityInfo: true, ageRestriction: true,
      timezone: true, allDay: true, startsAt: true, endsAt: true, confidenceScore: true,
      organiserEditedAt: true, communityKey: true, lastVerifiedAt: true,
    },
  })
  if (!cur || cur.organiserEditedAt) return
  if (cur.communityKey) {
    // Same rule as the saveEvent guard: community-owned rows are never
    // filled from another source, and the skip is logged, not silent.
    console.warn(`[event-store] merge skipped: event ${id} is community-owned; incoming ${source} fill not applied`)
    return
  }
  const plan = planLinkedFill({ ...cur, sources }, [{
    relation: 'linked',
    source,
    title: f.title || cur.title,
    venueName: f.venueName || cur.venueName,
    city: cur.city,
    date: cur.date,
    time: f.time,
    endTime: f.endTime,
    endDate: f.endDate,
    price: f.price,
    isFree: f.isFree,
    priceMin: f.priceMin,
    priceMax: f.priceMax,
    feesIncluded: f.feesIncluded,
    venueAddress: f.venueAddress,
    latitude: f.latitude,
    longitude: f.longitude,
    ticketUrl: f.ticketUrl,
    imageUrl: f.imageUrl,
    description: f.description,
    status: f.status,
  }])
  const fill: Record<string, unknown> = { ...plan.patch, sources, lastVerifiedAt: new Date() }
  if (typeof fill.imageUrl === 'string' && fill.imageUrl && fill.imageUrl !== cur.imageUrl && !cur.imageLocked) {
    Object.assign(fill, displayPendingData, { imageUrl: fill.imageUrl })
  }
  if (!usableUrl(cur.sourceUrl) && f.sourceUrl) fill.sourceUrl = f.sourceUrl
  if (!usableUrl(cur.organiserUrl) && f.organiserUrl) fill.organiserUrl = f.organiserUrl
  if (typeof fill.venueName === 'string' && fill.venueName !== cur.venueName) {
    fill.seriesKey = makeSeriesKey(cur.title, fill.venueName, cur.city)
  }
  const conflicts = fieldConflicts(cur, f).filter((line) => line.startsWith('time ') || line.startsWith('end '))
  if (conflicts.length) {
    await recordFieldConflict(id, `Kept the original times. ${source} disagreed: ${conflicts.join('; ')}. Provenance stays on sources.`)
  }
  // Cancellations and postponements matter more than which source reported them first
  if (cur.status === 'SCHEDULED' && f.status !== 'SCHEDULED') Object.assign(fill, { status: f.status, statusSource: source })
  if (updateIsVerificationOnly(cur as unknown as Record<string, unknown>, fill)) {
    await touchVerified(id, new Date())
    return
  }
  assertNoOwnershipTransfer(fill)
  await prisma.event.update({ where: { id }, data: fill })
  if (typeof fill.status === 'string') noteStatusChange(id, cur.status, fill.status, { date: cur.date, time: cur.time })
  const contributed = plan.filled.filter((row) => row.source === source).map((row) => row.field)
  if (contributed.length) {
    await recordContribution({
      eventId: id,
      source,
      fields: contributed,
      url: f.sourceUrl || f.ticketUrl,
      date: cur.date.toISOString().slice(0, 10),
      time: typeof fill.time === 'string' ? fill.time : cur.time,
    })
  }
}

export async function fetchHtml(url: string, retries = 2): Promise<string | null> {
  if (sourceOverBudget()) return null
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
      signal: sourceFetchSignal(20000),
    })
    if (res.status === 429 && retries > 0) {
      if (sourceOverBudget()) return null
      await sleep(30000)
      if (sourceOverBudget()) return null
      return fetchHtml(url, retries - 1)
    }
    if (!res.ok) {
      console.warn(`[scrape] ${url} -> ${res.status}`)
      return null
    }
    return await res.text()
  } catch (e: any) {
    console.warn(`[scrape] ${url} failed: ${e?.message}`)
    return null
  }
}

export function extractNextData(html: string): any | null {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
  if (!m) return null
  try { return JSON.parse(m[1]) } catch { return null }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, remainingBudgetMs(ms)))
