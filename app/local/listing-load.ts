import { cache } from 'react'
import { prisma } from '@/lib/db'
import { cityDef } from '@/lib/cities'
import { addDaysStr, effectiveRecurrence, localPath, occurrences, recurrenceLabel, recurrenceLabelForSeries, todayIn, MAX_AHEAD_DAYS } from '@/lib/local-shared'
import { refineStoredSection, sectionForLocal } from '@/lib/local-feed'
import { HELD_BACK_TITLE_NOT } from '@/lib/community-shared'
import { localDisplayTitle, seriesKeyNorm, titleIsVenueName, venueNameFromAddress } from '@/lib/local-display'
import { listingPicture } from '@/lib/local-images'
import { publicUrl } from '@/lib/s3'
import { imageAssetSelect, type ClientImage } from '@/lib/images/spec'
import type { LocalDetail } from './[slug]/local-detail-client'

/** Loads a live (approved, not expired) listing from "/local/<slug>-<id>" and its upcoming dates. */
export const loadLocalListing = cache(async (param: string): Promise<LocalDetail | null> => {
  const id = decodeURIComponent(param).split('-').pop() ?? ''
  if (!id) return null
  const l = await prisma.localListing.findFirst({
    where: { id, status: 'APPROVED', expiresAt: { gte: new Date() } },
    select: { id: true, title: true, category: true, description: true, address: true, suburb: true, postcode: true, city: true, lat: true, lng: true, addressVerified: true, startDate: true, endDate: true, startTime: true, endTime: true, recurrence: true, recurUntil: true, priceNote: true, organiserName: true, websiteUrl: true, sourceName: true, imagePath: true, sourceImageUrl: true, imageAsset: { select: imageAssetSelect }, createdAt: true },
  })
  if (!l) return null
  const today = todayIn(cityDef(l.city).tz)
  const upcoming = occurrences(l, today, addDaysStr(today, MAX_AHEAD_DAYS))
  if (!upcoming.length) return null
  const { createdAt, imagePath, sourceImageUrl, imageAsset, ...rest } = l
  // The listing's Local section, computed exactly as the feed computes it
  // (app/api/local/route.ts), so the peek and the detail page label and
  // picture the listing with the same section the board card carries —
  // never the stored category, which is a coarser bucket.
  const section = refineStoredSection(sectionForLocal(l), l.title, l.description)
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
  // The recurrence chip tells the truth about the series, not just the
  // stored row: the import can file one weekly market as a row of
  // single-day NONE listings (see planBucketDrafts in lib/local-import.ts),
  // and such a row read alone labels a weekly market "One-off". For a
  // single-day NONE listing, gather the series' dates from the city's
  // live listings matched the way the venue check above matches them
  // (same seriesKeyNorm title + address), and derive the label from the
  // cadence those dates form. No expiresAt filter: last week's one-off
  // expires the day after its date, and its date is exactly the evidence
  // that proves this week's row is weekly — the importer's prior-series
  // lookup reasons the same way. Only APPROVED, unlinked rows count.
  let schedule = recurrenceLabel(l)
  let recurring = l.recurrence !== 'NONE'
  if (l.recurrence === 'NONE' && !(l.endDate && l.endDate > l.startDate)) {
    const rows = await prisma.localListing.findMany({
      where: { status: 'APPROVED', duplicateOfId: null, city: l.city, ...HELD_BACK_TITLE_NOT },
      select: { title: true, address: true, startDate: true, endDate: true, recurrence: true, recurUntil: true },
      orderBy: { id: 'asc' },
      take: 5000,
    }).catch(() => [])
    const series = rows.filter((s) => seriesKeyNorm(s.title) === seriesKeyNorm(l.title) && seriesKeyNorm(s.address) === seriesKeyNorm(l.address))
    const dates = new Set<string>([l.startDate])
    for (const s of series) {
      if (s.recurrence === 'NONE') {
        if (!(s.endDate && s.endDate > s.startDate)) dates.add(s.startDate)
      } else {
        for (const d of occurrences(s, addDaysStr(l.startDate, -70), addDaysStr(l.startDate, 70))) dates.add(d)
      }
    }
    const seriesDates = [...dates]
    schedule = recurrenceLabelForSeries(l, seriesDates)
    recurring = effectiveRecurrence(l, seriesDates) !== 'NONE'
  }
  // Display casing for the title (R-36), as on the feed — the stored
  // title is untouched, and the slug in existing links still resolves by id.
  return { ...rest, title: localDisplayTitle(l.title), venue, section, imageUrl: listingPicture(imagePath, sourceImageUrl, publicUrl), imageAsset: (imageAsset as ClientImage | null) ?? null, listedAt: createdAt.toISOString(), upcoming, schedule, recurring }
})

/** Old links to a repeat copy of a listing go to the one we keep. */
export async function canonicalLocalListing(param: string) {
  const id = decodeURIComponent(param).split('-').pop() ?? ''
  const dup = id ? await prisma.localListing.findFirst({ where: { id, duplicateOfId: { not: null } }, select: { duplicateOfId: true } }) : null
  if (!dup?.duplicateOfId) return null
  const kept = await prisma.localListing.findFirst({ where: { id: dup.duplicateOfId, status: 'APPROVED', expiresAt: { gte: new Date() } }, select: { id: true, title: true } })
  return kept ? localPath(kept) : null
}
