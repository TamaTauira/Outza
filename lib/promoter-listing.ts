/**
 * Shared checks for a promoter-created or promoter-edited listing.
 * Invalid ticket links and prices are rejected instead of being dropped.
 */
import { CATEGORIES } from '@/lib/categories'
import { CITY_NAMES, cityDef } from '@/lib/cities'
import { PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE } from '@/lib/community-shared'
import { readPrice } from '@/lib/price'
import { cityToday } from '@/lib/seo'
import { bestSourceUrl } from '@/lib/images/source-url-client'
import { fakePublicUrl } from '@/lib/listing-moderation'
import { imageRightsGate } from '@/lib/image-rights'
import { zonedWallTime } from '@/lib/zoned-time'
import { isPrivateHost } from '@/lib/safe-url'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^\d{2}:\d{2}$/
const IMAGE_EXT = /\.(avif|gif|jpe?g|png|svg|webp)(\?|#|$)/i
const IMAGE_HOST = /(ticketm\.net|evbuc\.com|cloudinary\.com|humanitix\.com|imgix\.net|googleusercontent\.com|unsplash\.com|twimg\.com|fbcdn\.net|shopify\.com|amazonaws\.com|windows\.net|cloudfront\.net|wixstatic\.com|squarespace-cdn\.com)/i

export interface ParsedListing {
  title: string
  date: string
  endDate: string | null
  time: string | null
  endTime: string | null
  overnight: boolean
  venueName: string
  venueAddress: string | null
  city: string
  category: string
  subTags: string[]
  isLGBTI: boolean
  description: string | null
  price: string | null
  isFree: boolean
  priceMin: number | null
  priceMax: number | null
  ticketUrl: string | null
  imageUrl: string | null
  galleryUrls: string[]
  organiserName: string | null
  organiserUrl: string | null
  accessibilityInfo: string | null
  ageRestriction: string | null
  transportInfo: string | null
  capacity: number | null
}

export type ParseResult = { ok: true; listing: ParsedListing } | { ok: false; error: string }

const txt = (v: unknown, max: number) => {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ')
  return s ? s.slice(0, max) : null
}

function httpsUrl(v: unknown, label: string): { url: string | null } | { error: string } {
  const raw = String(v ?? '').trim()
  if (!raw) return { url: null }
  if (!/^https:\/\//i.test(raw)) return { error: `${label} must start with https://` }
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.port || u.username || u.password || isPrivateHost(u.hostname)) return { error: `${label} doesn’t look like a web address` }
    return { url: u.toString().slice(0, 500) }
  } catch {
    return { error: `${label} doesn’t look like a web address` }
  }
}

/**
 * True only when a listing is FINISHED at `now` (P1-008, fix round):
 * its last day (endDate, else its start date) is before today in the
 * event city's timezone, or its last day is today in that timezone and
 * its effective end wall time on that day — endTime when present, else
 * the start time as the end proxy — read in that timezone, is at or
 * before now. The date-only refusal cannot see the same-day case:
 * today always passes it, so a same-day event hours old could be saved
 * and published. Judging on the end, not the start, keeps a listing
 * that is still running saveable, editable and publishable: a multi-day
 * run that started yesterday and ends tomorrow, and a live same-day
 * listing being edited, are not over. A listing with neither an end
 * time nor a start time is all-day and runs to the end of its last
 * day, so it is not over on that day. Shared by parsePromoterListing
 * and the publish-only PATCH path, which does not re-parse the stored
 * listing before unhiding it.
 * Accepted edge: on a DST transition day a nonexistent or ambiguous
 * wall time (e.g. 02:30) resolves through zonedWallTime to an instant
 * up to an hour either side — disclosed in the P1-008 paper, not
 * engineered around.
 */
export function listingAlreadyOver(input: { date: string; time?: string | null; endDate?: string | null; endTime?: string | null; city: string }, now = new Date()): boolean {
  if (!DAY.test(input.date)) return false
  const def = cityDef(input.city)
  const today = cityToday(def, now)
  const lastDay = input.endDate && DAY.test(input.endDate) ? input.endDate : input.date
  if (lastDay < today) return true
  if (lastDay > today) return false
  const endWall = input.endTime && TIME.test(input.endTime) ? input.endTime : input.time && TIME.test(input.time) ? input.time : null
  if (!endWall) return false
  return zonedWallTime(lastDay, endWall, def.tz).getTime() <= now.getTime()
}

/**
 * The live-listing gate for the moved-event (C7) mail in the promoter
 * PATCH route: every conjunct that must hold before savers are told a
 * listing moved. Extracted from the route so the gate is testable —
 * the route itself has no test harness.
 *
 * Statuses: SCHEDULED and RESCHEDULED are the documented live values.
 * PUBLISHED is accepted as well: it is not a documented stored value,
 * but listings re-published through the manage/overrides path carried
 * it (P1-028), and those rows are live in every other respect —
 * visibility is governed by 'hidden', not by this string. Excluding
 * them silently dropped every moved-event mail for re-published
 * listings while their edits persisted. CANCELLED, POSTPONED and
 * SOLD_OUT stay excluded, exactly as the route always intended: a
 * cancelled listing's edit must not send a moved mail, and postponed /
 * sold-out listings are spoken for by the status-change mailer at
 * transition time, not by the moved mailer.
 */
export function liveListingForMovedMail(ev: {
  hidden: boolean
  deletedAt: Date | string | null
  moderationStatus: string | null
  approvalState: string | null
  status: string
}): boolean {
  return !ev.hidden && !ev.deletedAt
    && ev.moderationStatus !== 'review' && ev.moderationStatus !== 'hidden'
    && (!ev.approvalState || ev.approvalState === 'APPROVED')
    && (ev.status === 'SCHEDULED' || ev.status === 'RESCHEDULED' || ev.status === 'PUBLISHED')
}

export function parsePromoterListing(b: Record<string, unknown>, now = new Date(), opts: { currentImageUrl?: string | null } = {}): ParseResult {
  const title = String(b.title ?? '').trim().replace(/\s+/g, ' ')
  if (!title) return { ok: false, error: 'Title is required' }
  if (title.length > 180) return { ok: false, error: 'Title must be 180 characters or fewer' }
  const date = String(b.date ?? '')
  if (!DAY.test(date)) return { ok: false, error: 'Choose a date' }
  const endRaw = String(b.endDate ?? '').trim()
  const endDate = endRaw ? endRaw : null
  if (endDate && !DAY.test(endDate)) return { ok: false, error: 'End date must be a real date' }
  if (endDate && endDate < date) return { ok: false, error: 'End date can’t be before the start date' }
  const venueName = String(b.venueName ?? '').trim().replace(/\s+/g, ' ').slice(0, 200)
  if (!venueName) return { ok: false, error: 'Venue is required' }
  const city = CITY_NAMES.includes(String(b.city)) ? String(b.city) : ''
  if (!city) return { ok: false, error: 'Choose a city' }
  const today = cityToday(cityDef(city), now)
  const lastDay = endDate ?? date
  if (lastDay < today) return { ok: false, error: `That date has already passed in ${city}. Pick today or a later date.` }

  const time = TIME.test(String(b.time ?? '')) ? String(b.time) : null
  const endTime = TIME.test(String(b.endTime ?? '')) ? String(b.endTime) : null
  if (listingAlreadyOver({ date, time, endDate, endTime, city }, now)) {
    return { ok: false, error: `That start time has already passed in ${city}.` }
  }
  const finishError = finishTimeError({ startDate: date, endDate: endDate ?? '', time: time ?? '', endTime: endTime ?? '' })
  if (finishError) return { ok: false, error: finishError }
  const overnight = !!(time && endTime && endTime < time && endDate && endDate > date)

  const category = CATEGORIES.some((c) => c.name === b.category) ? String(b.category) : 'Community'
  const allowed = new Set(CATEGORIES.find((c) => c.name === category)?.subTags ?? [])
  const subTags = (Array.isArray(b.subTags) ? b.subTags : typeof b.subTag === 'string' && b.subTag ? [b.subTag] : [])
    .filter((t): t is string => typeof t === 'string' && allowed.has(t))
    .slice(0, 6)

  const priceText = listingPayloadPrice(b.isFree === true || b.isFree === 'true', String(b.price ?? '').trim())
  if (priceText && /[-−]\s*\$?\s*\d/.test(priceText)) return { ok: false, error: 'Price can’t be negative' }
  const wantFree = b.isFree === true || b.isFree === 'true'
  const read = readPrice(wantFree ? null : priceText, wantFree)
  const isFree = read.isFree
  if (!isFree && priceText && read.min == null) return { ok: false, error: 'Enter a price like $25, or tick Free' }

  const ticket = httpsUrl(b.ticketUrl, 'Ticket link')
  if ('error' in ticket) return { ok: false, error: ticket.error }
  if (ticket.url && fakePublicUrl(ticket.url)) return { ok: false, error: 'Ticket link needs a real website' }
  const imageRaw = String(b.imageUrl ?? '').trim()
  let imageUrl: string | null = null
  if (imageRaw) {
    const image = httpsUrl(imageRaw, 'Image link')
    if ('error' in image) return { ok: false, error: image.error }
    if (image.url && !IMAGE_EXT.test(image.url) && !IMAGE_HOST.test(image.url)) {
      return { ok: false, error: 'Image link should be a direct picture (jpg, png or webp) or a link from your ticket site' }
    }
    if (image.url && fakePublicUrl(image.url)) return { ok: false, error: 'Image link needs a real picture' }
    imageUrl = image.url ? bestSourceUrl(image.url) : null
  }
  // Rights attestation for a newly attached upload — the rule Local listings
  // enforce in parseCommunity, mirrored for the promoter upload pipeline.
  const rightsError = imageRightsGate({ imageUrl, imageRights: b.imageRights, currentImageUrl: opts.currentImageUrl ?? null })
  if (rightsError) return { ok: false, error: rightsError }
  let capacity: number | null = null
  const capRaw = b.capacity
  if (capRaw !== undefined && capRaw !== null && String(capRaw).trim() !== '') {
    const n = Number(String(capRaw).trim())
    if (!Number.isInteger(n) || n < 1 || n > 500000) return { ok: false, error: 'Capacity must be a whole number of at least 1' }
    capacity = n
  }

  const organiser = httpsUrl(b.organiserUrl, 'Organiser website')
  if ('error' in organiser) return { ok: false, error: organiser.error }
  const galleryUrls = String(b.galleryUrls ?? '').split(/[\s,]+/).flatMap((u) => {
    const parsed = httpsUrl(u, 'Image link')
    return 'url' in parsed && parsed.url ? [parsed.url.slice(0, 500)] : []
  }).slice(0, 8)

  return {
    ok: true,
    listing: {
      title: title.slice(0, 180),
      date,
      endDate,
      time,
      endTime,
      overnight,
      venueName,
      venueAddress: txt(b.venueAddress, 300),
      city,
      category,
      subTags,
      isLGBTI: b.isLGBTI === true || b.isLGBTI === 'true',
      description: txt(b.description, 2000),
      price: isFree ? 'Free' : read.price,
      isFree,
      priceMin: read.min,
      priceMax: read.max,
      ticketUrl: ticket.url,
      imageUrl,
      galleryUrls,
      organiserName: txt(b.organiserName, 160),
      organiserUrl: organiser.url,
      accessibilityInfo: txt(b.accessibilityInfo, 1000),
      ageRestriction: txt(b.ageRestriction, 120),
      transportInfo: txt(b.transportInfo, 1000),
      capacity,
    },
  }
}

const TIME_TEXT = /^(\d{1,2})(?:\s*[:.]\s*(\d{2})(?:\s*:\s*(\d{2}))?)?\s*(am|pm)?$/i
const TIME_COMPACT = /^(\d{3,4})\s*(am|pm)?$/i

function buildTime(hourIn: number, minute: number, meridiemRaw?: string): string | null {
  if (minute > 59) return null
  let hour = hourIn
  const meridiem = meridiemRaw?.toLowerCase()
  if (meridiem) {
    if (hour === 0) hour = 12
    if (hour < 1 || hour > 12) return null
    if (meridiem === 'pm' && hour !== 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
  } else if (hour > 23) return null
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/**
 * Parse a typed or pasted time into the stored HH:MM shape: "7:30 pm",
 * "19:30", "7pm", "7.30 pm", "7:30 p.m.", compact "730pm"/"1930", and
 * seconds-bearing pastes like "19:30:00" (seconds dropped). Bare digit
 * strings read as compact times ("730" is 7:30, "123" is 1:23). Null when the
 * text is not a time we can read — the forms refuse to save then, rather
 * than saving a different time from the one on screen. Minutes need both
 * digits, so a half-typed "7:5" or a decimal "7.5 pm" never becomes a
 * time the promoter did not mean. The native time input this replaces
 * could not be typed or pasted into as text at all, and showed "--" for
 * minutes until they were typed digit by digit (PRO-06).
 */
export function parseTimeText(text: string): string | null {
  const cleaned = text.trim().replace(/([ap])\.m\./gi, '$1m')
  if (!cleaned) return null
  const compact = TIME_COMPACT.exec(cleaned)
  if (compact) return buildTime(Number(compact[1].slice(0, -2)), Number(compact[1].slice(-2)), compact[2])
  const match = TIME_TEXT.exec(cleaned)
  if (!match) return null
  const [, hourRaw, minuteRaw, secondsRaw, meridiemRaw] = match
  if (minuteRaw === undefined && !meridiemRaw) return null
  if (secondsRaw !== undefined && Number(secondsRaw) > 59) return null
  return buildTime(Number(hourRaw), minuteRaw === undefined ? 0 : Number(minuteRaw), meridiemRaw)
}

/** Stored HH:MM as the "7:30pm" text the time fields show — one unit, no space. Empty when the value is not a stored time. */
export function formatTimeText(time: string): string {
  if (!TIME.test(time)) return ''
  const hour = Number(time.slice(0, 2))
  if (hour > 23 || Number(time.slice(3, 5)) > 59) return ''
  const minute = time.slice(3, 5)
  const meridiem = hour >= 12 ? 'pm' : 'am'
  const hour12 = hour % 12 === 0 ? 12 : hour % 12
  return `${hour12}:${minute}${meridiem}`
}

/** Same-day finish must be later than the start. A later end date may finish earlier in the clock. */
export function finishTimeError(input: { startDate: string; endDate: string; time: string; endTime: string }): string | null {
  if (!TIME.test(input.time) || !TIME.test(input.endTime)) return null
  const end = input.endDate.trim()
  const sameDay = !end || end === input.startDate.trim()
  if (sameDay && input.endTime <= input.time) return 'Finish time needs to be after the start time.'
  return null
}

/** Checking Free clears a typed price before it is saved. */
export function listingPayloadPrice(isFree: boolean, price: string): string {
  return isFree ? '' : price
}

/** Apply one create/edit field. Free clears the price in state. */
export function applyListingField<T extends { isFree: boolean; price: string }>(form: T, key: string, value: string | boolean): T {
  if (key === 'isFree') {
    const isFree = value === true
    return { ...form, isFree, price: isFree ? '' : form.price }
  }
  const next = { ...form, [key]: value } as T
  if (key === 'category' && 'subTag' in next) return { ...next, subTag: '' }
  return next
}

/**
 * New organiser listings stay off the public board until Publish.
 * `hidden` is the existing public-board flag (a hidden event 404s). No new column.
 */
export function listingHiddenOnCreate(publish: unknown): boolean {
  return publish !== true
}

/**
 * First-listing hold (RT-C39, owner decision 2026-12-30): a promoter's
 * first-ever published listing is held for review instead of going
 * public, so a brand-new account's first act gets one look from the
 * ops resolver (or the owner) before it reaches the board. Every later
 * listing publishes instantly, exactly as today. Drafts and listings
 * still in review have never been live, so they do not count — a
 * promoter whose first listing is still waiting on its review has the
 * next one held too.
 */
export function firstListingHoldApplies(publish: unknown, priorLiveCount: number): boolean {
  return publish === true && priorLiveCount === 0
}

/**
 * Prisma filter matching a promoter's previously-live listings (see
 * above). "Previously live" is defined by the board's own public
 * criteria, reused by construction so the two can never drift apart:
 * PUBLIC_EVENT_AND (not deleted, not hidden, moderation clear,
 * community approval clear, title not held back) plus the board
 * query's own not-cancelled and not-duplicate-linked arms. Past
 * listings count — having been on the board before is what lifts the
 * hold. The deliberate cost is fail-safe: a promoter whose earlier
 * listings were all cancelled, duplicate-linked or taken down counts
 * as never-live and is held again, never the reverse — a row that was
 * never public (a cancelled or duplicate-linked listing picked up
 * through a claim, say) can never exempt an account from the check.
 */
export function priorLiveListingWhere(promoterId: string, excludeEventId?: string) {
  return {
    promoterId,
    duplicateOfId: null,
    AND: [...PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE],
    ...(excludeEventId ? { id: { not: excludeEventId } } : {}),
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** UTC day the campaign clock stops. Same sum the early-finish check uses. */
export function campaignFinishIso(days: number, now = Date.now()): string {
  return new Date(now + days * 86400000).toISOString().slice(0, 10)
}

function labelIso(iso: string): string {
  const [year, month, day] = iso.split('-')
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`
}

/** A campaign that finishes before the event date will not be on the board for the show. */
export function campaignEndsBeforeEvent(eventDate: string, days: number, now = Date.now()): boolean {
  if (!DAY.test(eventDate.slice(0, 10)) || !Number.isFinite(days)) return false
  return campaignFinishIso(days, now) < eventDate.slice(0, 10)
}

/** Soft note when a short buy finishes before a later gig. Null when the boost still covers the event day. */
export function campaignScheduleNote(eventDate: string, days: number, now = Date.now()): string | null {
  if (!campaignEndsBeforeEvent(eventDate, days, now)) return null
  const finish = campaignFinishIso(days, now)
  return `This boost starts now and finishes on ${labelIso(finish)}. The event is later, on ${labelIso(eventDate.slice(0, 10))}.`
}
