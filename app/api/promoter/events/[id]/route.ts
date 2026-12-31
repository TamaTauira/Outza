import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized, forbidden, isPromoter } from '@/lib/session'
import { makeSeriesKey } from '@/lib/event-store'
import { promoterCanEditEvent, sourceLabel } from '@/lib/quality'
import { queueEventImage } from '@/lib/images/runner'
import { firstListingHoldApplies, listingAlreadyOver, liveListingForMovedMail, parsePromoterListing, priorLiveListingWhere } from '@/lib/promoter-listing'
import { markDigestItem, queueHeldEventItem } from '@/lib/ops/queue'
import { cityDef } from '@/lib/cities'
import { cityToday } from '@/lib/seo'
import { resolveListingPlace } from '@/lib/venue-place'
import { unverifiedGate, ageDeclarationGate } from '@/lib/account-flow'
import { listingWriteNeedsVerification } from '@/lib/account-trust'
import { isCancelledStatus, escapeLikePattern } from '@/lib/status-judgement'

export const dynamic = 'force-dynamic'

/** The organiser edits their own listing. Edited listings are protected from source refreshes. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const { id } = await params
  const ev = await prisma.event.findUnique({ where: { id }, select: { id: true, promoterId: true, city: true, imageUrl: true, source: true, hidden: true, moderationStatus: true, approvalState: true, status: true, deletedAt: true, date: true, time: true, endDate: true, endTime: true, title: true, venueName: true } })
  if (!ev) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
  if (ev.promoterId !== me.id && me.role !== 'ADMIN') return forbidden()
  if (!promoterCanEditEvent(ev.source)) {
    return NextResponse.json({ error: `This listing comes from ${sourceLabel(ev.source)} and can’t be edited. Create your own event, or add a Local listing or business ad, to change details.` }, { status: 403 })
  }

  const b = await req.json().catch(() => ({}))
  // The verification gate bites on publishing and on edits to a live
  // listing; editing a draft (hidden) is allowed before verification.
  if (listingWriteNeedsVerification({ publish: b.publish, currentlyHidden: ev.hidden })) {
    const gate = await unverifiedGate(me.id)
    if (gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
  }
  if (b.publish === true && b.title == null) {
    if (ev.deletedAt || isCancelledStatus(ev.status)) return NextResponse.json({ error: 'This listing is unpublished.' }, { status: 400 })
    if (ev.moderationStatus === 'review' || ev.moderationStatus === 'hidden') {
      return NextResponse.json({ error: 'This listing is held for review and can’t be published from here.' }, { status: 403 })
    }
    // This path unhides the stored listing without re-running
    // parsePromoterListing, so the already-over refusals (P1-008) must
    // be applied here against the stored row, before unhiding: first
    // the past-date refusal when the listing's last day is before today
    // in its city's timezone, then the start-time refusal when the
    // listing is finished today. A listing still running — today or
    // multi-day — publishes. Stored dates are UTC-midnight day keys,
    // so the ISO date part is the listing's date in its city's
    // timezone terms.
    const stored = {
      date: ev.date.toISOString().slice(0, 10),
      time: ev.time,
      endDate: ev.endDate ? ev.endDate.toISOString().slice(0, 10) : null,
      endTime: ev.endTime,
      city: ev.city,
    }
    const storedLastDay = stored.endDate ?? stored.date
    if (storedLastDay < cityToday(cityDef(ev.city), new Date())) {
      return NextResponse.json({ error: `That date has already passed in ${ev.city}. Pick today or a later date.` }, { status: 400 })
    }
    if (listingAlreadyOver(stored)) {
      return NextResponse.json({ error: `That start time has already passed in ${ev.city}.` }, { status: 400 })
    }
    // First-listing hold (RT-C39): a promoter whose first-ever listing
    // was saved as a draft reaches publish here, and the same hold the
    // create-with-publish path applies must bite — otherwise the draft
    // door is a way around it. The count excludes this listing; an
    // already-live listing re-publishing is not a first listing and
    // never reaches the count.
    if (ev.hidden) {
      const priorLive = await prisma.event.count({ where: priorLiveListingWhere(ev.promoterId ?? me.id, id) })
      if (firstListingHoldApplies(true, priorLive)) {
        await prisma.event.update({ where: { id }, data: { hidden: true, moderationStatus: 'review', organiserEditedAt: new Date() } })
    await import('@/lib/public-cache').then((m) => m.invalidatePublicEvents()).catch(() => {})
        await queueHeldEventItem({
          eventId: id,
          summary: `First listing held for review: ${ev.title.slice(0, 80)} (${ev.venueName}, ${ev.city})`,
        })
        return NextResponse.json({ ok: true, held: true })
      }
    }
    await prisma.event.update({ where: { id }, data: { hidden: false, organiserEditedAt: new Date() } })
    await import('@/lib/public-cache').then((m) => m.invalidatePublicEvents()).catch(() => {})
    return NextResponse.json({ ok: true, hidden: false })
  }
  const parsed = parsePromoterListing({ ...b, city: b.city ?? ev.city }, new Date(), { currentImageUrl: ev.imageUrl })
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const listing = parsed.listing
  const place = await resolveListingPlace({ venueAddress: listing.venueAddress, venueName: listing.venueName, city: listing.city })

  await prisma.event.update({
    where: { id },
    data: {
      title: listing.title,
      date: new Date(`${listing.date}T00:00:00.000Z`),
      endDate: listing.endDate ? new Date(`${listing.endDate}T00:00:00.000Z`) : null,
      time: listing.time,
      endTime: listing.endTime,
      venueName: listing.venueName,
      venueAddress: listing.venueAddress,
      city: listing.city,
      category: listing.category,
      subTags: listing.subTags,
      isLGBTI: listing.isLGBTI,
      suburb: place.suburb,
      latitude: place.lat,
      longitude: place.lng,
      description: listing.description,
      price: listing.price,
      isFree: listing.isFree,
      priceMin: listing.priceMin,
      priceMax: listing.priceMax,
      ticketUrl: listing.ticketUrl,
      ...(listing.organiserUrl || listing.ticketUrl ? { sourceUrl: listing.organiserUrl || listing.ticketUrl } : {}),
      organiserName: listing.organiserName,
      organiserUrl: listing.organiserUrl,
      accessibilityInfo: listing.accessibilityInfo,
      ageRestriction: listing.ageRestriction,
      transportInfo: listing.transportInfo,
      capacity: listing.capacity,
      galleryUrls: listing.galleryUrls,
      seriesKey: makeSeriesKey(listing.title, listing.venueName, listing.city),
      ...(listing.imageUrl && listing.imageUrl !== ev.imageUrl ? { imageUrl: listing.imageUrl, imageAssetId: null } : listing.imageUrl === null ? { imageUrl: null, imageAssetId: null } : {}),
      organiserEditedAt: new Date(),
      lastVerifiedAt: new Date(),
    },
  })
  if (listing.imageUrl && listing.imageUrl !== ev.imageUrl) queueEventImage(id)
  // Tell savers and Itinerary adders when a live listing moves. The status
  // mailer only speaks on status transitions, so a date/time edit needs its
  // own call — gated to live listings (see liveListingForMovedMail)
  // whose day or start time genuinely changed and which have not already
  // ended (parsePromoterListing refuses ended listings; listingAlreadyOver
  // restates that gate at the call site). Fire-and-forget, like the DELETE
  // route's cancellation call, so an edit can never fail on mail.
  const movedDay = ev.date.toISOString().slice(0, 10) !== listing.date
  const movedTime = (ev.time ?? null) !== (listing.time ?? null)
  const liveListing = liveListingForMovedMail(ev)
  if (liveListing && (movedDay || movedTime) && !listingAlreadyOver(listing)) {
    const { notifyEventMoved } = await import('@/lib/listing-change-mail')
    await notifyEventMoved(id, { date: ev.date, time: ev.time }).catch((err) => console.error('[email] listing moved', err instanceof Error ? err.message : err))
  }
  await prisma.intelCache.deleteMany({ where: { key: { contains: escapeLikePattern(id) } } }).catch(() => {})
  return NextResponse.json({ ok: true })
}

/** Unpublish a listing the promoter created. Ingested listings stay as the source published them. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const { id } = await params
  const ev = await prisma.event.findUnique({ where: { id }, select: { id: true, promoterId: true, source: true, status: true, date: true, time: true, moderationStatus: true } })
  if (!ev) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
  if (ev.promoterId !== me.id && me.role !== 'ADMIN') return forbidden()
  if (!promoterCanEditEvent(ev.source)) {
    return NextResponse.json({ error: 'Only listings you created can be unpublished.' }, { status: 403 })
  }
  // Unpublishing a listing that is still in review withdraws it from the
  // review: the moderation hold is closed out with the cancellation, so
  // the resolver never loads the row again and flips a listing its owner
  // deleted back to live-shaped state, and its digest item is closed.
  const withdrawingHeld = ev.moderationStatus === 'review'
  await prisma.event.update({
    where: { id },
    data: { status: 'CANCELLED', statusSource: 'promoter', organiserEditedAt: new Date(), ...(withdrawingHeld ? { moderationStatus: 'hidden' } : {}) },
  })
  await import('@/lib/public-cache').then((m) => m.invalidatePublicEvents()).catch(() => {})
  if (withdrawingHeld) await markDigestItem('event', id, 'HANDLED').catch((err) => console.error('[ops] held item close on unpublish failed', err instanceof Error ? err.message : err))
  const { notifyEventStatusChange } = await import('@/lib/listing-change-mail')
  await notifyEventStatusChange(id, ev.status, 'CANCELLED', { date: ev.date, time: ev.time }).catch((err) => console.error('[email] listing change', err instanceof Error ? err.message : err))
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'PATCH, DELETE', 'cache-control': 'no-store' } })
}
