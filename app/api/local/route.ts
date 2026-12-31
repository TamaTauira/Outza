import { NextResponse } from 'next/server'
import { queueLocalImage } from '@/lib/images/runner'
import { prisma } from '@/lib/db'
import { getSessionUser } from '@/lib/session'
import { CITIES, cityDef } from '@/lib/cities'
import { sortAreasAZ } from '@/lib/categories'
import { queueTrustItem } from '@/lib/ops/queue'
import { storagePath } from '@/lib/s3'
import { addDaysStr, occurrences, recurrenceLabel, seriesSchedule, todayIn, localCategoryLabel, localDupKey, LOCAL_FLAG_LABEL, localPath } from '@/lib/local-shared'
import { filterCommunityListings, filterPublicEventRows, hasStoredImage, HELD_BACK_TITLE_NOT, titleHeldBack, SCHOOL_JUDGEMENT_SELECT, redactCommunityPublic, sectionByKey, stripStreetAddresses } from '@/lib/community-shared'
import { eventPath, isTonightSlot } from '@/lib/seo'
import { chooseFeedPin, dedupeFeed, feedBlurb, feedPhoto, filterFeed, localSchoolTreatment, refineStoredSection, sectionCounts, sectionForLocal, stripLocalSchoolFields, type FeedItem } from '@/lib/local-feed'
import { interpretQuery } from '@/lib/ai-search-parse'
import { filterLocalSearch, localDateBounds, localOccurrenceWindow, type LocalSearchItem } from '@/lib/local-search'
import { listingPicture } from '@/lib/local-images'
import { localDisplayTitle, seriesKeyNorm, titleIsVenueName, venueNameFromAddress } from '@/lib/local-display'
import { publicUrl } from '@/lib/s3'
import { imageAssetSelect, variantUrl, type VariantManifest } from '@/lib/images/spec'
import { placeFromText } from '@/lib/venue-place'
import { aiModeration, expiryFor, findDuplicate, hardBlock, ipHash, parseLocal, recentCount, spamSignals, validateAddress } from '@/lib/local'
import { unverifiedGate } from '@/lib/account-flow'
import { mintGuestUploadToken } from '@/lib/guest-upload-token'
import { localCreateBody, localQuery, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

const PUBLIC = { id: true, title: true, category: true, description: true, address: true, suburb: true, postcode: true, city: true, lat: true, lng: true, startDate: true, endDate: true, startTime: true, endTime: true, recurrence: true, recurUntil: true, priceNote: true, organiserName: true, websiteUrl: true, userId: true, sourceName: true } as const

type Listed = FeedItem & LocalSearchItem

function publicItem(item: Listed): FeedItem {
  return {
    id: item.id,
    // Display casing only (R-36): a shouted stored title ("FREE monthly
    // community MEDITATION") reads as a title on Local surfaces; the
    // stored title and every other surface keep the original.
    title: localDisplayTitle(item.title),
    ...(item.venue ? { venue: true } : {}),
    section: item.section,
    suburb: item.suburb,
    city: item.city,
    date: item.date,
    time: item.time,
    endTime: item.endTime,
    isFree: item.isFree,
    price: item.price,
    href: item.href,
    kind: item.kind,
    status: item.status,
    lat: item.lat,
    lng: item.lng,
    blurb: item.blurb,
    imageUrl: item.imageUrl,
    // Place fields, kind-gated. Mapping matters: on the internal Listed
    // item, `address` is a Local listing's street address, while venueName /
    // venueAddress belong to community events — a Local item's internal
    // venueName is the organiser's name and is deliberately not passed
    // through. Community values reach this point already redacted
    // (redactCommunityPublic runs when the Event rows are shaped, before
    // communityItems are built), so a SUBURB or school listing arrives
    // here with venueAddress null and cannot leak its street address.
    ...(item.kind === 'local'
      ? { address: item.address ?? null }
      : { venueName: item.venueName ?? null, venueAddress: item.venueAddress ?? null }),
  }
}

function assetUrl(asset: { status: string; variants: unknown; sourceUrl?: string | null } | null | undefined, expectedSource?: string | null): string | null {
  if (!asset || asset.status === 'FAILED' || !asset.variants || typeof asset.variants !== 'object') return null
  if (expectedSource !== undefined && (!asset.sourceUrl?.trim() || !expectedSource?.trim() || asset.sourceUrl.trim() !== expectedSource.trim())) return null
  const manifest = asset.variants as VariantManifest
  const sizes = manifest.sizes
  for (const kind of ['card', 'featured', 'hero', 'square'] as const) {
    const widths = sizes?.[kind]
    if (widths?.length) return variantUrl(manifest, kind, widths[widths.length - 1], 'webp')
  }
  return null
}

function communityPhoto(ev: {
  communityKey?: string | null
  title?: string | null
  description?: string | null
  venueName?: string | null
  venueAddress?: string | null
  organiserName?: string | null
  childrenInImage?: boolean | null
  imageKidSafe?: boolean | null
  communityFlags?: string[] | null
  imageUrl?: string | null
  imageAsset?: { status: string; variants: unknown; sourceUrl?: string | null } | null
}): string | null {
  // Content-school kid-safe gate (RED #789 H-B), not section/flag only.
  const school = localSchoolTreatment({ section: ev.communityKey, title: ev.title, description: ev.description, venueName: ev.venueName, address: ev.venueAddress, organiserName: ev.organiserName })
  const flagged = (ev.communityFlags ?? []).includes('SCHOOL_IMAGE') || (ev.communityFlags ?? []).includes('CHILDREN_IMAGE')
  if (ev.childrenInImage || flagged || (school && !ev.imageKidSafe)) return null
  // Asset-only is imageless: variants of an absent/redacted picture
  // never resurrect it in the feed.
  if (!hasStoredImage(ev.imageUrl)) return null
  return feedPhoto([assetUrl(ev.imageAsset, ev.imageUrl), ev.imageUrl!.trim()])
}

function feedPin(section: string, city: string, suburb: string, lat?: number | null, lng?: number | null, text?: string | null, school = false) {
  const place = placeFromText({ city, suburb })
  if (school) return chooseFeedPin('school-fundraisers', { lat, lng }, { lat: place.lat, lng: place.lng }, text)
  return chooseFeedPin(section, { lat, lng }, { lat: place.lat, lng: place.lng }, text)
}

function range(tz: string, when: string) {
  const from = todayIn(tz)
  const dow = new Date(`${from}T00:00:00Z`).getUTCDay()
  if (/^\d{4}-\d{2}-\d{2}$/.test(when)) return { from: when, to: when }
  if (when === 'weekend') {
    const start = dow === 0 || dow === 6 ? from : addDaysStr(from, 6 - dow)
    return { from: start, to: dow === 0 ? from : addDaysStr(start, 1) }
  }
  if (when === 'today' || when === 'tonight') return { from, to: from }
  return { from, to: addDaysStr(from, when === '7' ? 6 : 29) }
}

/** GET ?city=&category=<key>[,<key>…]&when=today|weekend|7|30&suburb=&q=&free=1&lgbti=1&from=&to= · ?mine=1 for the signed-in user's own listings */
export async function GET(req: Request) {
  const u = new URL(req.url)
  const parsedQuery = parseSchema(localQuery, Object.fromEntries(u.searchParams))
  if (!parsedQuery.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const query = parsedQuery.data
  if (query.mine === '1') {
    const me = await getSessionUser()
    if (!me) return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401 })
    const mine = await prisma.localListing.findMany({ where: { userId: me.id, status: { not: 'REMOVED' } }, orderBy: { createdAt: 'desc' }, take: 50, select: { ...PUBLIC, status: true, expiresAt: true, flags: true, reviewNote: true } })
    const email = me.email.toLowerCase()
    const community = email ? await prisma.event.findMany({
      where: { communityKey: { not: null }, deletedAt: null, OR: [{ promoterId: me.id }, { contactEmail: email }] },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, title: true, suburb: true, city: true, communityKey: true, approvalState: true, status: true, date: true, promoterId: true, emailVerifiedAt: true, ...SCHOOL_JUDGEMENT_SELECT },
    }).catch(() => []) : []
    return NextResponse.json({
      listings: mine.map((l) => {
        // Same series-aware schedule the detail page shows: a stored
        // one-off that is one row of a series takes the series' label.
        const key = localDupKey(l)
        const dates = mine.filter((m) => localDupKey(m) === key).map((m) => m.startDate)
        return { ...l, schedule: seriesSchedule(l, dates).schedule }
      }),
      community: community.map((ev) => ({
        id: ev.id, title: ev.title, suburb: ev.suburb, city: ev.city, communityKey: ev.communityKey,
        approvalState: ev.approvalState, status: ev.status, date: ev.date.toISOString(), href: eventPath(ev),
        // Whether Your listings may offer the in-product manage controls —
        // the same bar the session manage page enforces: the listing is
        // attached to this account, or its contact email was confirmed and
        // this account's own email is verified. `verified` separately
        // drives the row's manage-link line: the link is only minted (and
        // emailed) once the listing's email is confirmed.
        manageable: ev.promoterId === me.id || (!!ev.emailVerifiedAt && !!me.verified),
        verified: !!ev.emailVerifiedAt,
      })),
    })
  }
  const city = query.city ?? ''
  // The type pick travels as one comma-joined `category` value: a single
  // key is the long-standing form, several keys are the multi-select the
  // board's categories already had — the feed unions them (filterFeed).
  const sections = [...new Set((query.category ?? '').split(',').map((s) => s.trim()).filter(Boolean))]
  const suburb = query.suburb ?? ''
  const isFree = query.free === '1' || query.free === 'true'
  const isLGBTI = query.lgbti === '1' || query.lgbti === 'true'
  const q = (query.q ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  const when = query.when ?? '30'
  const validCity = CITIES.some((c) => c.name === city)
  const zone = cityDef(validCity ? city : 'Sydney')
  const today = todayIn(zone.tz)
  // The city picker wins. A city named in q does not switch the feed.
  const parsed = q ? interpretQuery(q, today) : null
  // An explicit From–To range (the filter panel's date range) replaces the
  // When preset's range outright: search-parsed date bounds must narrow
  // it, never widen it, so they are not unioned into the window here —
  // filterLocalSearch still applies them as its own filter below, which
  // makes the two intersect. A preset range keeps the long-standing
  // union with search bounds.
  const rangeFrom = query.from ?? ''
  const rangeTo = query.to ?? ''
  const explicitRange = /^\d{4}-\d{2}-\d{2}$/.test(rangeFrom) && /^\d{4}-\d{2}-\d{2}$/.test(rangeTo) && rangeFrom <= rangeTo ? { from: rangeFrom, to: rangeTo } : null
  const { from, to } = localOccurrenceWindow(explicitRange ?? range(zone.tz, when), explicitRange ? null : parsed ? localDateBounds(q, parsed, today) : null, today)
  try {
  const rows = await prisma.localListing.findMany({
    where: { status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, ...HELD_BACK_TITLE_NOT, ...(validCity ? { city } : {}) },
    select: { ...PUBLIC, imagePath: true, sourceImageUrl: true, imageLocked: true, imageAsset: { select: imageAssetSelect } },
    // Deterministic truncation (RED #789 Low): soonest first,
    // id tiebreak, so the take never drops rows by row order.
    orderBy: [{ startDate: 'asc' }, { id: 'asc' }], take: 600,
  })
  const seen = new Set<string>()
  const localItems: Listed[] = rows.filter((l) => !titleHeldBack(l.title)).flatMap((l) => occurrences(l, from, to).map((date) => ({ l, date })))
    .filter(({ l, date }) => { const k = `${localDupKey(l)}|${date}|${l.startTime}`; if (seen.has(k)) return false; seen.add(k); return true })
    .map(({ l, date }) => {
      const section = refineStoredSection(sectionForLocal(l), l.title, l.description, l.organiserName, l.address)
      const school = localSchoolTreatment({ section, title: l.title, description: l.description, venueName: l.organiserName, address: l.address })
      const stripped = school ? stripLocalSchoolFields(l) : l
      const pin = feedPin(section, l.city, l.suburb, l.lat, l.lng, l.title, school)
      return {
        id: l.id,
        title: stripped.title ?? l.title,
        section,
        suburb: l.suburb,
        city: l.city,
        date,
        time: l.startTime,
        endTime: l.endTime,
        isFree: !l.priceNote || /^free\b/i.test(l.priceNote.trim()),
        price: stripped.priceNote ?? l.priceNote,
        category: sectionByKey(section)?.boardCategory ?? l.category,
        subTags: [...(sectionByKey(section)?.subTags ?? [])],
        venueName: school ? null : l.organiserName,
        href: localPath(school ? { ...l, title: stripped.title ?? 'listing' } : l, date),
        kind: 'local' as const,
        lat: pin?.lat ?? null,
        lng: pin?.lng ?? null,
        // School treatment by content (H2): suburb only, centroid
        // pin, no street/postcode/organiser/website anywhere in
        // the item, street text stripped from blurb/description.
        blurb: feedBlurb(stripped.description),
        description: stripped.description,
        address: stripped.address,
        postcode: stripped.postcode,
        // Locked/absent picture: the asset variants are that same
        // source picture, so they may not bypass the lock.
        // Content-school Local picture withheld (no kid-safe
        // attestation on a Local listing; asset variants too).
        imageUrl: school ? null : (() => { const pic = listingPicture(l.imagePath, l.sourceImageUrl, publicUrl, l.imageLocked); return feedPhoto([pic ? assetUrl(l.imageAsset, l.imagePath ? publicUrl(l.imagePath) : l.sourceImageUrl) : null, pic]) })(),
      }
    })
  const events = await prisma.event.findMany({
    where: { communityKey: { not: null }, approvalState: 'APPROVED', deletedAt: null, duplicateOfId: null, hidden: false, OR: [{ moderationStatus: null }, { moderationStatus: { notIn: ['review', 'hidden'] } }], ...HELD_BACK_TITLE_NOT, ...(validCity ? { city } : {}) },
    select: {
      id: true, title: true, description: true, date: true, endDate: true, time: true, endTime: true, suburb: true, city: true,
      venueName: true, venueAddress: true, isFree: true, price: true, priceMin: true, category: true, subTags: true, isLGBTI: true, status: true, recurrence: true, communityKey: true,
      locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true, latitude: true, longitude: true, deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, duplicateOfId: true, organiserName: true, organiserUrl: true,
      imageUrl: true, imageAsset: { select: imageAssetSelect },
    },
    orderBy: [{ date: 'asc' }, { id: 'asc' }], take: 400,
  }).catch((err) => { console.error('Local community feed failed:', err); return [] })
  const shaped = filterPublicEventRows(events).map((ev) => ({
    ...redactCommunityPublic(ev),
    id: ev.id,
    communityKey: ev.communityKey || '',
    date: ev.date.toISOString().slice(0, 10),
    endDate: ev.endDate ? ev.endDate.toISOString().slice(0, 10) : null,
    recurrence: ev.recurrence,
    time: ev.time,
    endTime: ev.endTime,
    isFree: ev.isFree,
    status: ev.status,
  }))
  const communityItems: Listed[] = filterCommunityListings(shaped, { city: validCity ? city : null, from, to }, zone).map((ev) => {
    const section = refineStoredSection(ev.communityKey, ev.title, typeof ev.description === 'string' ? ev.description : null, typeof ev.venueName === 'string' ? ev.venueName : null, typeof ev.venueAddress === 'string' ? ev.venueAddress : null)
    const school = localSchoolTreatment({ section, title: ev.title, description: typeof ev.description === 'string' ? ev.description : null, venueName: typeof ev.venueName === 'string' ? ev.venueName : null, address: typeof ev.venueAddress === 'string' ? ev.venueAddress : null })
    const pin = feedPin(section, ev.city, ev.suburb || '', ev.latitude, ev.longitude, ev.title, school)
    return {
      id: ev.id,
      title: ev.title,
      section,
      suburb: ev.suburb || '',
      city: ev.city,
      date: ev.occursOn,
      time: ev.time,
      endTime: ev.endTime,
      isFree: ev.isFree,
      price: ev.price,
      priceMin: typeof ev.priceMin === 'number' ? ev.priceMin : null,
      category: typeof ev.category === 'string' ? ev.category : null,
      subTags: Array.isArray(ev.subTags) ? ev.subTags.filter((tag): tag is string => typeof tag === 'string') : [],
      isLGBTI: ev.isLGBTI === true,
      href: eventPath(ev),
      kind: 'community' as const,
      status: ev.status,
      lat: pin?.lat ?? null,
      lng: pin?.lng ?? null,
      blurb: feedBlurb(school && typeof ev.description === 'string' ? stripStreetAddresses(ev.description) : typeof ev.description === 'string' ? ev.description : null),
      description: school && typeof ev.description === 'string' ? stripStreetAddresses(ev.description) : typeof ev.description === 'string' ? ev.description : null,
      venueName: school ? (ev.suburb || 'Neighbourhood spot') : typeof ev.venueName === 'string' ? ev.venueName : null,
      venueAddress: school ? null : typeof ev.venueAddress === 'string' ? ev.venueAddress : null,
      imageUrl: communityPhoto(ev),
    }
  })
  const merged = dedupeFeed([...communityItems, ...localItems]) as Listed[]
  // Permanent venues posing as timed listings (R-64): a listing whose
  // title is exactly its venue's name and which is backed by a standing
  // series (three or more stored rows for the same place, or one listing
  // that recurs) is a place, not an event — flag it so the board, cards
  // and detail page can label it "Venue" instead of letting it read as a
  // one-morning event. A market at a named venue (title ≠ venue name) is
  // never flagged, however often it runs, and a single one-off listing
  // that happens to share its venue's name is not a standing venue.
  // The judgement is made once, over dedicated narrow series queries
  // (not the display fetches, whose takes truncate), on the RAW rows —
  // community venue names before redaction, so counting and lookup use
  // the same value — with the one shared series normaliser listing-load
  // uses, so the board and the detail page count the same series.
  const venueIds = new Set<string>()
  {
    const counts = new Map<string, number>()
    const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
    const judge = (id: string, city: string, title: string, place: string | null, venueName: string | null, recurrence: string | null) => {
      if (!place || !venueName || !titleIsVenueName(title, venueName)) return
      const key = `${seriesKeyNorm(city)}|${seriesKeyNorm(title)}|${seriesKeyNorm(place)}`
      if ((counts.get(key) ?? 0) >= 3 || (recurrence && recurrence !== 'NONE')) venueIds.add(id)
    }
    const seriesLocal = await prisma.localListing.findMany({
      where: { status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, ...HELD_BACK_TITLE_NOT, ...(validCity ? { city } : {}) },
      select: { id: true, city: true, title: true, address: true, recurrence: true }, orderBy: { id: 'asc' }, take: 5000,
    }).catch(() => [])
    for (const l of seriesLocal.filter((row) => !titleHeldBack(row.title))) bump(`${seriesKeyNorm(l.city)}|${seriesKeyNorm(l.title)}|${seriesKeyNorm(l.address)}`)
    for (const l of seriesLocal.filter((row) => !titleHeldBack(row.title))) judge(l.id, l.city, l.title, l.address, venueNameFromAddress(l.address), l.recurrence)
    const seriesEvents = await prisma.event.findMany({
      // Same hidden/moderation arms as the display query: a hidden
      // copy must not mint a "venue" series the feed then labels.
      where: { communityKey: { not: null }, approvalState: 'APPROVED', deletedAt: null, duplicateOfId: null, hidden: false, OR: [{ moderationStatus: null }, { moderationStatus: { notIn: ['review', 'hidden'] } }], ...HELD_BACK_TITLE_NOT, ...(validCity ? { city } : {}) },
      select: { id: true, city: true, title: true, venueName: true, recurrence: true, status: true, duplicateOfId: true, ...SCHOOL_JUDGEMENT_SELECT }, orderBy: { id: 'asc' }, take: 2000,
    }).catch(() => [])
    for (const ev of filterPublicEventRows(seriesEvents)) { if (ev.venueName) bump(`${seriesKeyNorm(ev.city)}|${seriesKeyNorm(ev.title)}|${seriesKeyNorm(ev.venueName)}`) }
    for (const ev of filterPublicEventRows(seriesEvents)) judge(ev.id, ev.city, ev.title, ev.venueName, ev.venueName, ev.recurrence)
  }
  for (const item of merged) if (venueIds.has(item.id)) item.venue = true
  const matched = parsed ? filterLocalSearch(merged, parsed, q, today) : merged
  const night = when === 'tonight' && !explicitRange ? matched.filter((item) => isTonightSlot(item.time, item.endTime)) : matched
  const items = filterFeed(night, { sections, suburb, isFree, isLGBTI }).slice(0, 300).map(publicItem)
  // The Area facet's choices: the suburbs this window holds, taken from
  // the merged window feed before search or any facet narrows it, so the
  // choices stay stable while the user searches and filters — the Local
  // counterpart of the board's fixed area catalogue, drawn from the feed
  // because Local suburbs are the listings' own, not a fixed list.
  // Deduped case-insensitively, matching suburbMatches, and ordered
  // A–Z (sortAreasAZ) — the one presentation order for suburb lists.
  const suburbByLower = new Map<string, string>()
  for (const item of merged) {
    const s = (item.suburb ?? '').trim()
    if (s && !suburbByLower.has(s.toLowerCase())) suburbByLower.set(s.toLowerCase(), s)
  }
  const suburbs = sortAreasAZ([...suburbByLower.values()]).slice(0, 200)
  const communityIds = items.filter((item) => item.kind === 'community').map((item) => item.id).slice(0, 12)
  if (communityIds.length) {
    const { recordSeen } = await import('@/lib/product-metrics')
    await recordSeen(communityIds, 'local')
  }
  return NextResponse.json({ from, to, items, suburbs, counts: sectionCounts(filterFeed(matched, { suburb })) })
  } catch (err) {
    console.error('Local listings failed:', err)
    return NextResponse.json({ from, to, items: [], counts: {}, notice: 'Listings are unavailable right now.' })
  }
}

export async function POST(req: Request) {
  try {
    const rawBody = await req.json().catch(() => ({}))
    const parsedBody = parseSchema(localCreateBody, rawBody)
    if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const b = parsedBody.data as Record<string, unknown>
    // Honeypot: real people never fill this hidden field. Pretend success so bots learn nothing.
    if (typeof b.company === 'string' && b.company.trim()) return NextResponse.json({ ok: true, status: 'PENDING', notes: [] })
    const parsed = parseLocal(b)
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const i = parsed.input
    // Optional image: must be one our upload route produced, and the lister must confirm they may use it.
    let imagePath: string | null = null
    if (typeof b.imagePath === 'string' && b.imagePath) {
      if (!b.imagePath.startsWith(storagePath('local-images/')) || !/^[\w\-/]+\.webp$/.test(b.imagePath)) return NextResponse.json({ error: 'That image upload isn’t valid. Upload it again.' }, { status: 400 })
      if (b.imageRights !== true) return NextResponse.json({ error: 'Confirm you own the image or have permission to use it.' }, { status: 400 })
      imagePath = b.imagePath
    }
    const blocked = hardBlock(i)
    if (blocked) return NextResponse.json({ error: blocked }, { status: 400 })

    const me = await getSessionUser().catch(() => null)
    if (me) {
      const gate = await unverifiedGate(me.id)
      if (gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
    }
    const hash = ipHash(req)
    if ((await recentCount(hash, i.contactEmail)) >= 5) return NextResponse.json({ error: 'You’ve added a lot of listings today. Try again tomorrow, or contact us if you run a market or venue.' }, { status: 429 })

    const filledMs = typeof b.startedAt === 'number' ? Date.now() - b.startedAt : null
    const [addr, dupe, mod] = await Promise.all([validateAddress(i), findDuplicate(i), aiModeration(i)])
    const flags: string[] = []
    if (!me) flags.push('ANONYMOUS')
    if (spamSignals(i, filledMs).length) flags.push('SPAM_SIGNALS')
    if (!addr.verified) flags.push('ADDRESS_UNVERIFIED')
    if (addr.outside) flags.push('OUTSIDE_CITY')
    if (dupe) flags.push('POSSIBLE_DUPLICATE')
    if (mod) flags.push('MODERATION')
    const status = flags.length ? 'PENDING' : 'APPROVED'

    const row = await prisma.localListing.create({
      data: {
        ...i, imagePath, userId: me?.id ?? null, lat: addr.lat, lng: addr.lng, addressVerified: addr.verified, status, flags,
        duplicateOfId: dupe?.kind === 'local' ? dupe.id : null, ipHash: hash, expiresAt: expiryFor(i),
        reviewNote: [mod ? `AI: ${mod}` : '', dupe ? `Similar to ${dupe.kind === 'event' ? 'board event' : 'listing'} “${dupe.title}” (${dupe.id})` : ''].filter(Boolean).join(' · ') || null,
      },
      select: { id: true },
    })
    if (imagePath) queueLocalImage(row.id)
    if (status === 'PENDING') {
      await queueTrustItem({
        kind: 'LOCAL_REVIEW',
        targetType: 'local_listing',
        targetId: row.id,
        summary: `Local listing to review: ${i.title.slice(0, 80)} (${localCategoryLabel(i.category)}, ${i.suburb})`,
      })
    }
    const notes = flags.filter((f) => f !== 'SPAM_SIGNALS' && f !== 'MODERATION').map((f) => LOCAL_FLAG_LABEL[f])
    // A guest's photo rides on this listing: the image route no longer
    // takes anonymous uploads (RT-C26), so a guest creation mints the
    // single-use upload token (lib/guest-upload-token) and the form
    // uploads the held photo against it, attaching it to this row.
    // Signed-in listers upload with their session and get no token.
    const uploadToken = me ? null : await mintGuestUploadToken('local', row.id)
    return NextResponse.json({ ok: true, id: row.id, status, notes, duplicateOf: dupe?.title ?? null, ...(uploadToken ? { uploadToken } : {}) })
  } catch (err: any) {
    console.error('Local listing submit failed:', err?.message)
    return NextResponse.json({ error: 'Could not save your listing. Try again.' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
