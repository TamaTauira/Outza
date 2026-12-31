import { cache } from 'react'
import { prisma } from '@/lib/db'
import { cityDef } from '@/lib/cities'
import { addDaysStr, localDupKey, localPath, occurrences, recurrenceLabel, seriesSchedule, todayIn, MAX_AHEAD_DAYS } from '@/lib/local-shared'
import { chooseFeedPin, localSchoolTreatment, refineStoredSection, sectionForLocal, stripLocalSchoolFields } from '@/lib/local-feed'
import { placeFromText } from '@/lib/venue-place'
import { HELD_BACK_TITLE_NOT, titleHeldBack, stripStreetAddresses } from '@/lib/community-shared'
import { safeWebsiteUrl } from '@/lib/safe-url'
import { localDisplayTitle, seriesKeyNorm, titleIsVenueName, venueNameFromAddress } from '@/lib/local-display'
import { listingPicture } from '@/lib/local-images'
import { publicUrl } from '@/lib/s3'
import { imageAssetSelect, publicImageAsset } from '@/lib/images/spec'
import type { LocalDetail } from './[slug]/local-detail-client'

/** Loads a live (approved, not expired) listing from "/local/<slug>-<id>" and its upcoming dates. */
export const loadLocalListing = cache(async (param: string): Promise<LocalDetail | null> => {
  const id = decodeURIComponent(param).split('-').pop() ?? ''
  if (!id) return null
  const l = await prisma.localListing.findFirst({
    where: { id, status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, ...HELD_BACK_TITLE_NOT },
    select: { id: true, title: true, category: true, description: true, address: true, suburb: true, postcode: true, city: true, lat: true, lng: true, addressVerified: true, startDate: true, endDate: true, startTime: true, endTime: true, recurrence: true, recurUntil: true, priceNote: true, organiserName: true, websiteUrl: true, sourceName: true, imagePath: true, sourceImageUrl: true, imageLocked: true, imageAsset: { select: imageAssetSelect }, createdAt: true },
  })
  if (!l || titleHeldBack(l.title)) return null
  const today = todayIn(cityDef(l.city).tz)
  const upcoming = occurrences(l, today, addDaysStr(today, MAX_AHEAD_DAYS))
  if (!upcoming.length) return null
  const { createdAt, imagePath, sourceImageUrl, imageLocked, imageAsset, ...rest } = l
  // The listing's Local section, computed exactly as the feed computes it
  // (app/api/local/route.ts), so the peek and the detail page label and
  // picture the listing with the same section the board card carries —
  // never the stored category, which is a coarser bucket.
  const section = refineStoredSection(sectionForLocal(l), l.title, l.description, l.organiserName, l.address)
  // A permanent venue listing itself (R-64), judged exactly the way the
  // feed judges it, so this page and the board always agree: the title is
  // the venue's own name, and the place is a standing series — three or
  // more live rows for the same place in the same city-wide population
  // the feed counts, matched with the same shared normaliser (case,
  // spacing and punctuation variants collapse), duplicates excluded —
  // or this listing itself recurs.
  let venue = false
  const venueName = venueNameFromAddress(l.address)
  if (titleIsVenueName(l.title, venueName)) {
    if (l.recurrence && l.recurrence !== 'NONE') venue = true
    else {
      const cityRows = await prisma.localListing.findMany({
        where: { status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, city: l.city, ...HELD_BACK_TITLE_NOT },
        select: { title: true, address: true },
        orderBy: { id: 'asc' },
        take: 5000,
      }).catch(() => [])
      const siblings = cityRows.filter((s) => seriesKeyNorm(s.title) === seriesKeyNorm(l.title) && seriesKeyNorm(s.address) === seriesKeyNorm(l.address))
      venue = siblings.length >= 3
    }
  }
  // Display casing for the title (R-36), as on the feed — the stored
  // title is untouched, and the slug in existing links still resolves by id.
  // The chip's schedule comes from the recurrence the listing actually
  // runs to. A stored recurrence speaks for itself; a stored one-off that
  // is one row of an imported series (the same listing on other dates)
  // takes the series' label, so a weekly market never reads "One-off".
  let schedule = recurrenceLabel(l)
  let recurring = l.recurrence !== 'NONE'
  if (l.recurrence === 'NONE' && !(l.endDate && l.endDate > l.startDate)) {
    // Series identity is the feed's own: same title + suburb + city is the
    // same listing for display (localDupKey) — address strings vary too
    // much between imports of one series to key on.
    const siblings = await prisma.localListing.findMany({
      where: { status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, city: l.city, ...HELD_BACK_TITLE_NOT },
      select: { title: true, suburb: true, city: true, startDate: true },
      orderBy: { id: 'asc' }, take: 5000,
    }).catch(() => [])
    const dates = siblings
      .filter((s) => localDupKey(s) === localDupKey(l))
      .map((s) => s.startDate)
    const series = seriesSchedule(l, dates)
    schedule = series.schedule
    recurring = series.recurring
  }
  const school = localSchoolTreatment({ section, title: l.title, description: l.description, venueName: l.organiserName, address: l.address })
  const stripped = school ? stripLocalSchoolFields(l) : l
  const place = placeFromText({ city: l.city, suburb: l.suburb })
  const pin = chooseFeedPin(school ? 'school-fundraisers' : section, { lat: l.lat, lng: l.lng }, { lat: place.lat, lng: place.lng }, l.title)
  // Content-school picture withheld (RED #789 H-B kid-safe gate).
  const imageUrl = school ? null : listingPicture(imagePath, sourceImageUrl, publicUrl, imageLocked)
  // The raw asset (pipeline status + variants) never enters the RSC
  // payload: only the public reconstruction, and null when the
  // picture itself is locked/absent — variants of a locked source
  // picture are that picture.
  // School treatment as on the feed: suburb only, centroid pin,
  // street text stripped from the description.
  return {
    ...rest,
    title: localDisplayTitle(stripped.title ?? l.title),
    address: school ? l.suburb : l.address,
    postcode: stripped.postcode ?? '',
    organiserName: stripped.organiserName ?? '',
    sourceName: school ? null : l.sourceName,
    priceNote: stripped.priceNote ?? l.priceNote,
    websiteUrl: school ? null : safeWebsiteUrl(l.websiteUrl),
    description: school ? (stripped.description ?? '') : l.description,
    lat: pin?.lat ?? null,
    lng: pin?.lng ?? null,
    venue, section, imageUrl, imageAsset: imageUrl ? publicImageAsset(imageAsset, imagePath ? publicUrl(imagePath) : sourceImageUrl) : null, listedAt: createdAt.toISOString(), upcoming, schedule, recurring,
  }
})

/** Old links to a repeat copy of a listing go to the one we keep. */
export async function canonicalLocalListing(param: string) {
  const id = decodeURIComponent(param).split('-').pop() ?? ''
  const dup = id ? await prisma.localListing.findFirst({ where: { id, duplicateOfId: { not: null } }, select: { duplicateOfId: true } }) : null
  if (!dup?.duplicateOfId) return null
  const kept = await prisma.localListing.findFirst({ where: { id: dup.duplicateOfId, status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, ...HELD_BACK_TITLE_NOT }, select: { id: true, title: true } })
  return kept && !titleHeldBack(kept.title) ? localPath(kept) : null
}
