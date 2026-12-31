/**
 * Hot right now selection. Paid placements are ordered by the now window and never
 * dropped just because they start later. Organic cards fill in tiers.
 */
import { normalizeTitle, normalizeVenue } from '@/lib/quality'
import { isCancelledStatus } from '@/lib/community-shared'
import { addDaysKey } from '@/lib/seo'
import {
  dateKeyOf,
  minutesOf,
  rankBoard,
  resolveSchedule,
  scheduleFinished,
  type SlotInput,
} from '@/lib/listing-window'
import { SPONSORED_MAX_FRACTION, SPONSORED_MIX_LENGTH, mixSponsored } from '@/lib/sponsorship'
import { resolveShowingPriceFields } from '@/lib/price'

/** Organic crowd-favourite cards the rail tries to fill. */
export const CROWD_TARGET = 8
/** Below this, upcoming events with images top the rail up. */
export const CROWD_FLOOR = 4
/** First upcoming band: tomorrow through this many days. */
export const CROWD_WEEK_DAYS = 7
/** Second upcoming band, used only when the week does not fill the rail. */
export const CROWD_FORTNIGHT_DAYS = 14

const BLOCKED_STATUS = new Set(['POSTPONED', 'SOLD_OUT'])
const statusBlocked = (status?: string | null) => isCancelledStatus(status) || (!!status && BLOCKED_STATUS.has(status))

export type CrowdCard = SlotInput & {
  id: string
  /** Saved count. Used for ranking, not sent on the card. */
  saves?: number
  /** Attendee count. Used for ranking, not sent on the card. */
  attendees?: number
  views?: number
  /** Recent organic interest. 0 leaves the existing save order in place. Never set on a paid card. */
  heat?: number
  imageUrl?: string | null
  imageAsset?: { status?: string | null } | null
  sponsored?: boolean
  /** Front-row add-on: the route sorts these paid cards first, ahead of tier rank. */
  frontRow?: boolean
  tier?: string
  isFree?: boolean | null
  price?: string | null
  priceMin?: number | null
  priceMax?: number | null
  /** Shared series id when the listing has one. Occurrences also match on title, venue and city. */
  seriesKey?: string | null
}

export type FeaturedRailInput<T extends CrowdCard> = {
  /** Events that cover today, including a run that started earlier and is still open. */
  today: T[]
  /** Most-saved events after today. The rail splits the next 7 days from days 8-14. */
  upcoming: T[]
  /** Soonest upcoming events that have a picture. Used only under the floor. */
  imaged: T[]
  /** Paid placements, already in package priority order. */
  sponsored: T[]
  day: string
  city: string
  nowMinutes: number
  /** City the request asked for. Empty means paid cards are not limited to one city. */
  placeCity?: string
}

export function hasListingImage(ev: { imageUrl?: string | null; imageAsset?: { status?: string | null } | null }): boolean {
  // An asset without an imageUrl is not a picture the card may show
  // (presentCard nulls it — variants of an absent/redacted image
  // are that image), so it cannot qualify a card as imaged.
  return typeof ev.imageUrl === 'string' && !!ev.imageUrl.trim()
}

/** Ended, cancelled, postponed, sold out, or a merged duplicate. */
export function featuredIneligible(ev: SlotInput, day: string, nowMinutes: number): boolean {
  if (ev.duplicateOfId) return true
  if (statusBlocked(ev.status)) return true
  return featuredEnded(ev, day, nowMinutes)
}

function featuredEnded(ev: SlotInput, day: string, nowMinutes: number): boolean {
  const start = dateKeyOf(ev.date)
  const end = dateKeyOf(ev.endDate) || start
  if (!start) return true
  const sched = resolveSchedule(ev, start)
  if (sched.overnight && sched.endKey) {
    if (sched.endKey > day) return false
    if (sched.endKey === day) return nowMinutes >= ((sched.end ?? 0) % 1440)
  }
  if (end < day) return true
  if (start > day) return false
  // A run that continues past today is still on, even after today's clock.
  if (end > day) return false
  // Opened on an earlier day and finishes today. The finish clock belongs to today,
  // not as a minute offset from the opening midnight.
  if (start < day) {
    const finish = minutesOf(ev.endTime)
    if (finish == null) return false
    return nowMinutes >= finish
  }
  return scheduleFinished(resolveSchedule(ev, day), nowMinutes)
}

/** Recent heat, then saves, attendees and views. Same-day ties break toward the sooner start. */
function byCrowd(a: CrowdCard, b: CrowdCard): number {
  const heat = a.sponsored || b.sponsored ? 0 : (b.heat ?? 0) - (a.heat ?? 0)
  if (heat) return heat
  return (b.saves ?? 0) - (a.saves ?? 0)
    || (b.attendees ?? 0) - (a.attendees ?? 0)
    || (b.views ?? 0) - (a.views ?? 0)
    || dateKeyOf(a.date).localeCompare(dateKeyOf(b.date))
    || (minutesOf(a.time) ?? 24 * 60) - (minutesOf(b.time) ?? 24 * 60)
    || a.id.localeCompare(b.id)
}

function bySoonest(a: CrowdCard, b: CrowdCard): number {
  return dateKeyOf(a.date).localeCompare(dateKeyOf(b.date))
    || (minutesOf(a.time) ?? 24 * 60) - (minutesOf(b.time) ?? 24 * 60)
    || byCrowd(a, b)
}

function dedupe<T extends CrowdCard>(rows: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const row of rows) {
    if (!row.id || seen.has(row.id)) continue
    seen.add(row.id)
    out.push(row)
  }
  return out
}

function listingKey(ev: CrowdCard): string {
  const title = normalizeTitle(ev.title ?? '')
  const venue = normalizeVenue(ev.venueName ?? '')
  const city = (ev.city ?? '').trim()
  return `${title}|${venue}|${city}`
}

/** Series id when one is stored, otherwise the same normalised title, venue and city. */
function seriesLinks(ev: CrowdCard): string[] {
  const links = [`listing:${listingKey(ev)}`]
  const series = ev.seriesKey?.trim()
  if (series) links.push(`series:${series}`)
  return links
}

function groupSeries<T extends CrowdCard>(rows: T[]): T[][] {
  const parent = new Map<string, string>()
  const find = (id: string): string => {
    let root = id
    while (parent.get(root) && parent.get(root) !== root) root = parent.get(root)!
    let cursor = id
    while (cursor !== root) {
      const next = parent.get(cursor) ?? root
      parent.set(cursor, root)
      cursor = next
    }
    return root
  }
  const unite = (a: string, b: string) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }
  for (const row of rows) parent.set(row.id, row.id)
  const byLink = new Map<string, string>()
  for (const row of rows) {
    for (const link of seriesLinks(row)) {
      const prev = byLink.get(link)
      if (prev) unite(prev, row.id)
      else byLink.set(link, row.id)
    }
  }
  const groups = new Map<string, T[]>()
  const order: string[] = []
  for (const row of rows) {
    const root = find(row.id)
    const list = groups.get(root)
    if (list) list.push(row)
    else {
      groups.set(root, [row])
      order.push(root)
    }
  }
  return order.map((root) => groups.get(root)!)
}

function runEndKey(ev: SlotInput): string {
  return dateKeyOf(ev.endDate) || dateKeyOf(ev.date)
}

/** The clock arm of occurrenceOver only: the occurrence's last day is past, or it finishes today and that clock has passed. No status or duplicate check. */
function occurrenceClockFinished(ev: SlotInput, day: string, nowMinutes: number): boolean {
  const start = dateKeyOf(ev.date)
  const sched = start ? resolveSchedule(ev, start) : null
  if (sched?.overnight && sched.endKey) {
    if (sched.endKey > day) return false
    if (sched.endKey === day) return nowMinutes >= ((sched.end ?? 0) % 1440)
  }
  const end = runEndKey(ev)
  if (!end || end < day) return true
  if (end > day) return false
  const finish = minutesOf(ev.endTime)
  if (finish == null) return featuredEnded(ev, day, nowMinutes)
  return nowMinutes >= finish
}

/** The occurrence is over: a merged duplicate, a blocked status, or clock-finished. */
function occurrenceOver(ev: SlotInput, day: string, nowMinutes: number): boolean {
  if (ev.duplicateOfId) return true
  if (statusBlocked(ev.status)) return true
  return occurrenceClockFinished(ev, day, nowMinutes)
}

/**
 * Whether a duplicate copy is excluded from the rail's price participants
 * for the chosen showing. This matches the board's participant set, not
 * occurrenceOver: the board excludes only CANCELLED copies (plus
 * duplicateOfId / deleted rows at SQL level) and drops clock-finished
 * rows, while POSTPONED and SOLD_OUT copies DO price against a showing
 * there. So a copy is excluded here exactly when it is clock-finished,
 * CANCELLED, or a merged duplicate — never for POSTPONED / SOLD_OUT.
 */
function priceParticipantExcluded(ev: SlotInput, day: string, nowMinutes: number): boolean {
  if (ev.duplicateOfId) return true
  if (isCancelledStatus(ev.status)) return true
  return occurrenceClockFinished(ev, day, nowMinutes)
}

function hasStarted(ev: SlotInput, day: string, nowMinutes: number): boolean {
  const start = dateKeyOf(ev.date)
  if (!start || start > day) return false
  if (start < day) return true
  const mins = minutesOf(ev.time)
  if (mins == null) return true
  return mins <= nowMinutes
}

function byLatestStart(a: CrowdCard, b: CrowdCard): number {
  return dateKeyOf(b.date).localeCompare(dateKeyOf(a.date))
    || (minutesOf(b.time) ?? -1) - (minutesOf(a.time) ?? -1)
    || a.id.localeCompare(b.id)
}

/** A run that opened on an earlier day is shown against today, not that past start. */
function showAsCurrent<T extends CrowdCard>(ev: T, day: string): T {
  if (dateKeyOf(ev.date) >= day) return ev
  if (runEndKey(ev) < day) return ev
  const date = typeof ev.date === 'string' ? `${day}T00:00:00.000Z` : new Date(`${day}T00:00:00.000Z`)
  return { ...ev, date }
}

function chooseOccurrence<T extends CrowdCard>(group: T[], day: string, nowMinutes: number): T | null {
  const open = group.filter((row) => !occurrenceOver(row, day, nowMinutes))
  if (!open.length) return null
  const started = open.filter((row) => hasStarted(row, day, nowMinutes)).sort(byLatestStart)
  const upcoming = open.filter((row) => !hasStarted(row, day, nowMinutes)).sort(bySoonest)
  const pool = started.length ? started : upcoming
  if (!pool.length) return null
  const lead = pool[0]
  const leadDay = dateKeyOf(lead.date)
  const sponsored = pool.find((row) => row.sponsored && dateKeyOf(row.date) === leadDay)
  return showAsCurrent(sponsored ?? lead, day)
}

/** One card per series: the occurrence on now, otherwise the next one. Past occurrences drop. */
function collapseOccurrences<T extends CrowdCard>(rows: T[], day: string, nowMinutes: number): { cards: T[], links: Set<string> } {
  const cards: T[] = []
  const links = new Set<string>()
  for (const group of groupSeries(dedupe(rows))) {
    const chosen = chooseOccurrence(group, day, nowMinutes)
    if (!chosen) continue
    // The group spans the series' dates, and a series may price each
    // date differently — those are not in conflict. Duplicate rows for
    // the chosen occurrence are the one showing only when they fall in
    // the board's same-showing window (same date, start within 45
    // minutes of the chosen start): a free 2:00pm matinee and a $40
    // 7:00pm evening show are different showings and keep their own
    // prices. The rows inside the window resolve to one price through
    // the shared helper — a genuine disagreement renders with no
    // price, compatible statements stamp the canonical price — exactly
    // as the board collapse and the event page resolve it.
    const raw = group.find((row) => row.id === chosen.id) ?? chosen
    const chosenStart = minutesOf(raw.time)
    const participants = group.filter((row) => {
      if (dateKeyOf(row.date) !== dateKeyOf(raw.date)) return false
      // A copy excluded from the board's price participants is not a
      // statement about this showing's price: a finished 6:30pm copy
      // at $99 must not blank the still-running 7:00pm showing's $40,
      // the way the board's past filter keeps finished copies out of
      // its collapse, and a cancelled or duplicate copy never prices.
      // POSTPONED and SOLD_OUT copies DO participate, exactly as they
      // do on the board — see priceParticipantExcluded.
      if (priceParticipantExcluded(row, day, nowMinutes)) return false
      const start = minutesOf(row.time)
      if (chosenStart != null && start != null && Math.abs(start - chosenStart) > 45) return false
      return true
    })
    const fields = resolveShowingPriceFields(participants)
    cards.push(fields ? { ...chosen, ...fields } : chosen)
    for (const row of group) for (const link of seriesLinks(row)) links.add(link)
  }
  return { cards, links }
}

/** Board now-window order: on now, then starting soon, then long sessions and all-day. */
function onNowOrSoon<T extends CrowdCard>(rows: T[], city: string, day: string, nowMinutes: number): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const ranked = rankBoard(
    rows.map((row) => (row.status === 'RESCHEDULED' ? { ...row, status: 'SCHEDULED' } : row)),
    { window: 'now', day, nowMinutes, dropEnded: true },
  )
  const ordered = [...ranked.lead, ...ranked.soon, ...ranked.still, ...ranked.allday, ...ranked.possibly]
  const out: T[] = []
  const seen = new Set<string>()
  for (const row of ordered) {
    if (!row.id || seen.has(row.id)) continue
    const original = byId.get(row.id)
    if (!original) continue
    seen.add(row.id)
    out.push(original)
  }
  return out
}

/**
 * Now-window matches lead. Everything else keeps the caller's package order.
 * Ended, cancelled and duplicate placements drop. A later start does not.
 */
export function orderPaidPlacements<T extends CrowdCard>(
  rows: T[],
  opts: { day: string; city: string; nowMinutes: number },
): T[] {
  const eligible = dedupe(rows).filter((row) => !featuredIneligible(row, opts.day, opts.nowMinutes))
  const nowish = onNowOrSoon(eligible, opts.city, opts.day, opts.nowMinutes)
  const nowIds = new Set(nowish.map((row) => row.id))
  return [...nowish, ...eligible.filter((row) => !nowIds.has(row.id))]
}

function takeMostSavedSoonest<T extends CrowdCard>(rows: T[], count: number): T[] {
  if (count <= 0 || !rows.length) return []
  const chosen = [...rows].sort(byCrowd).slice(0, count)
  chosen.sort(bySoonest)
  return chosen
}

function selectCrowdFavourites<T extends CrowdCard>(
  input: FeaturedRailInput<T>,
  sponsoredIds: Set<string>,
  target = CROWD_TARGET,
): T[] {
  const { day, city, nowMinutes } = input
  const seen = new Set(sponsoredIds)
  const picked: T[] = []
  const take = (rows: T[], limit: number) => {
    for (const row of rows) {
      if (picked.length >= limit) break
      if (!row.id || seen.has(row.id) || row.sponsored) continue
      seen.add(row.id)
      picked.push(row)
    }
  }
  const open = (rows: T[]) => dedupe(rows).filter((row) => row.id && !seen.has(row.id) && !row.sponsored && !featuredIneligible(row, day, nowMinutes))

  const today = open(input.today)
  take(onNowOrSoon(today, city, day, nowMinutes), target)

  if (picked.length < target) {
    const restOfToday = today.filter((row) => !seen.has(row.id)).sort(byCrowd)
    take(restOfToday, target)
  }

  if (picked.length < target) {
    const upcoming = open(input.upcoming)
    const weekEnd = addDaysKey(day, CROWD_WEEK_DAYS)
    const fortnightEnd = addDaysKey(day, CROWD_FORTNIGHT_DAYS)
    const inBand = (row: T, after: string, until: string) => {
      const key = dateKeyOf(row.date)
      return key > after && key <= until
    }
    const week = upcoming.filter((row) => inBand(row, day, weekEnd))
    take(takeMostSavedSoonest(week, target - picked.length), target)
    if (picked.length < target) {
      const later = upcoming.filter((row) => inBand(row, weekEnd, fortnightEnd))
      take(takeMostSavedSoonest(later, target - picked.length), target)
    }
  }

  if (picked.length < CROWD_FLOOR) {
    const imaged = open(input.imaged)
      .filter((row) => hasListingImage(row) && (dateKeyOf(row.date) >= day || dateKeyOf(row.endDate) >= day))
      .sort(bySoonest)
    take(imaged, CROWD_FLOOR)
  }

  return picked
}

/** Paid cards stay in the requested city. An empty place keeps every city, as before. */
function paidForPlace<T extends CrowdCard>(rows: T[], placeCity: string | undefined): T[] {
  if (!placeCity) return rows
  return rows.filter((row) => row.city === placeCity)
}

/**
 * The evening daypart, on the codebase's own boundary: 17:00 or later
 * in the city's local time. It is the same split lib/daypart phrases
 * ("this afternoon" before 17:00, "tonight" from 17:00), the board's
 * DAY_PARTS evening start, and listing-window's TONIGHT_START.
 */
export const EVENING_START_MINUTES = 17 * 60

export function isEveningDaypart(nowMinutes: number): boolean {
  return nowMinutes >= EVENING_START_MINUTES
}

/**
 * An all-day item: the listing's own all-day flag, or a schedule the
 * shared resolver reads as a drop-in (no clock, an open-all-day
 * encoding, or a midnight placeholder) — exhibitions open all day are
 * the audit's example (v4 H8a).
 */
export function isAllDayCard(ev: SlotInput): boolean {
  if (ev.allDay === true) return true
  const startKey = dateKeyOf(ev.date)
  if (!startKey) return false
  return resolveSchedule(ev, startKey).dropIn
}

/**
 * A timed tonight item: the listing covers `day`, is not a drop-in,
 * and has a real start clock at or after the 17:00 tonight boundary —
 * the same start rule listing-window's tonight window applies.
 */
export function isTimedTonightCard(ev: SlotInput, day: string): boolean {
  // The listing's own all-day flag wins, exactly as it does for
  // isAllDayCard and for the card's rendered label (formatBoardRange
  // reads an allDay listing as "All day" whatever clock is stored):
  // an allDay listing with a stored evening start is an all-day item,
  // never a timed tonight one (audit v4 H8a, red fix round).
  if (ev.allDay === true) return false
  const startKey = dateKeyOf(ev.date)
  if (!startKey || startKey > day) return false
  const endKey = dateKeyOf(ev.endDate) || startKey
  if (endKey < day) return false
  const sched = resolveSchedule(ev, startKey)
  return !sched.dropIn && sched.start != null && sched.start >= EVENING_START_MINUTES
}

/**
 * Audit v4 H8(a): during the evening daypart the Spotlight rail leads
 * with timed tonight events, not all-day exhibitions. A stable
 * three-group partition — timed tonight items first, then every other
 * timed item, then all-day items — with each group keeping the order
 * it already had. Outside the evening daypart the list is returned
 * untouched.
 *
 * The partition is applied to the ORGANIC fill only, before the
 * sponsored mix (see buildFeaturedRail): paid placements carry
 * position promises (front-row first position, tier rank in the
 * Featured band), so sponsored cards keep exactly the positions and
 * relative order the pre-H8 mixing gave them, and the organic cards
 * are partitioned among the remaining slots.
 */
export function leadWithTimedTonight<T extends SlotInput>(items: T[], opts: { day: string; nowMinutes: number }): T[] {
  if (!isEveningDaypart(opts.nowMinutes) || items.length < 2) return items
  const tonight: T[] = []
  const timed: T[] = []
  const allDay: T[] = []
  for (const item of items) {
    if (isTimedTonightCard(item, opts.day)) tonight.push(item)
    else if (isAllDayCard(item)) allDay.push(item)
    else timed.push(item)
  }
  if (!tonight.length || !allDay.length) return items
  const out = [...tonight, ...timed, ...allDay]
  return out.every((item, i) => item === items[i]) ? items : out
}

/** Organic tiers, then paid cards interleaved under the sponsored cap. */
export function buildFeaturedRail<T extends CrowdCard>(input: FeaturedRailInput<T>): T[] {
  const { day, nowMinutes } = input
  const sponsored = paidForPlace(input.sponsored, input.placeCity)
  const primary = collapseOccurrences([...sponsored, ...input.today, ...input.upcoming], day, nowMinutes)
  const paid = primary.cards.filter((row) => row.sponsored)
  const organic = primary.cards.filter((row) => !row.sponsored)
  const sponsoredCap = Math.floor(SPONSORED_MIX_LENGTH * SPONSORED_MAX_FRACTION)
  const sponsoredSlots = Math.min(paid.length, sponsoredCap)
  const organicTarget = input.placeCity
    ? Math.max(CROWD_TARGET, SPONSORED_MIX_LENGTH - sponsoredSlots)
    : CROWD_TARGET
  const imageFill = collapseOccurrences(
    input.imaged.filter((row) => !seriesLinks(row).some((link) => primary.links.has(link))),
    day,
    nowMinutes,
  ).cards.filter((row) => !row.sponsored && hasListingImage(row))
  const organicPicked = selectCrowdFavourites({
    ...input,
    today: organic.filter((row) => dateKeyOf(row.date) <= day),
    upcoming: organic.filter((row) => dateKeyOf(row.date) > day),
    imaged: imageFill,
    sponsored: paid,
  }, new Set(paid.map((row) => row.id)), organicTarget)
  // H8(a): in the evening daypart the organic fill leads with timed
  // tonight items and all-day items follow them; at every other time
  // this is a no-op. The partition runs on the organic picks BEFORE
  // the sponsored mix, so paid placements keep the positions and
  // relative order mixSponsored/orderPaidPlacements give them — the
  // evening rule reorders the organic fill only, never what a
  // promoter bought (red fix round on H8a).
  const organicOrdered = leadWithTimedTonight(organicPicked, { day, nowMinutes })
  return mixSponsored(organicOrdered, orderPaidPlacements(paid, input))
}
