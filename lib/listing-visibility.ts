/**
 * Public listings hide a session that has already finished, a title that names
 * a different day, and a second copy of the same night at the same venue.
 * Nothing here deletes a row.
 */
import { normalizeTitle, normalizeVenue, similarity, SOURCES } from '@/lib/quality'
import { isCancelledStatus } from '@/lib/community-shared'
import { resolveShowingPriceFields, type StoredPriceFields } from '@/lib/price'
import { isPastEvent } from '@/lib/seo'

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11,
  december: 12, dec: 12,
}
const MONTH_RE = Object.keys(MONTHS).join('|')

export type PublicSession = {
  title?: string | null
  venueName?: string | null
  city?: string | null
  date?: string | Date | null
  endDate?: string | Date | null
  time?: string | null
  endTime?: string | null
  endsAt?: string | Date | null
  ticketUrl?: string | null
  source?: string | null
  description?: string | null
  isFree?: boolean | null
  price?: string | null
  priceMin?: number | null
  priceMax?: number | null
  status?: string | null
}

export function sessionDateKey(value: string | Date | null | undefined): string {
  if (!value) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function pushDate(out: string[], day: string, monthName: string, year: string | undefined, yearHint: number) {
  const month = MONTHS[monthName]
  const d = Number(day)
  if (!month || d < 1 || d > 31) return
  out.push(`${year ? Number(year) : yearHint}-${pad(month)}-${pad(d)}`)
}

/** Calendar days named in a title. Halloween, with no other date, is 31 October. */
export function namedDatesInTitle(title: string, yearHint: number): string[] {
  const text = title.toLowerCase()
  const out: string[] = []
  const dayFirst = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_RE})\\b(?:\\s+(20\\d{2}))?`, 'g')
  const monthFirst = new RegExp(`\\b(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:\\s+(20\\d{2}))?`, 'g')
  for (const match of text.matchAll(dayFirst)) pushDate(out, match[1], match[2], match[3], yearHint)
  for (const match of text.matchAll(monthFirst)) pushDate(out, match[2], match[1], match[3], yearHint)
  if (!out.length && /\bhalloween\b/.test(text)) out.push(`${yearHint}-10-31`)
  return [...new Set(out)]
}

/** A title that names 7 November is not the listing for 21 November. No named day means it agrees. */
export function titleAgreesWithSession(title: string, dateKey: string): boolean {
  if (!dateKey) return true
  const named = namedDatesInTitle(title, Number(dateKey.slice(0, 4)))
  if (!named.length) return true
  if (named.includes(dateKey)) return true
  if (named.length === 1 && named[0].endsWith('-10-31')) {
    const md = dateKey.slice(5)
    if (md === '10-30' || md === '10-31' || md === '11-01') return true
  }
  return false
}

function minutes(value?: string | null): number | null {
  const match = value?.match(/^(\d{1,2}):(\d{2})/)
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

/** The finish instant is already in the past. Same rule as the event page and the home rails. */
export function occurrenceEnded(ev: PublicSession, now = new Date()): boolean {
  return isPastEvent(ev, now)
}

/** Hide from every public surface. Saved rows the visitor already chose are left to the date check. */
export function hiddenFromPublic(ev: PublicSession, now = new Date()): boolean {
  const key = sessionDateKey(ev.date)
  if (ev.title && key && !titleAgreesWithSession(ev.title, key)) return true
  return occurrenceEnded(ev, now)
}

function coreTitle(title: string): string {
  return normalizeTitle(title)
    .replace(/\bglass\s+house\b/g, 'glasshouse')
    .replace(/\b\d+(?:st|nd|rd|th)?\b/g, ' ')
    .replace(/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|halloween|home|main|entry|free|complimentary|feat|secret|guests)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Home The Venue and Home Main Venue are one room for a same-night copy. */
export function venuesAlike(a?: string | null, b?: string | null): boolean {
  const left = normalizeVenue(a ?? '')
  const right = normalizeVenue(b ?? '')
  if (!left || !right) return false
  if (left === right || similarity(left, right) >= 0.5) return true
  const home = (name: string) => name === 'home' || name === 'home main'
  return home(left) && home(right)
}

function sharesDistinctiveToken(a: string, b: string): boolean {
  const left = new Set(a.split(' ').filter((w) => w.length >= 8))
  for (const word of b.split(' ')) if (word.length >= 8 && left.has(word)) return true
  return false
}

/**
 * Same city, same night, start within 45 minutes, same venue alias, and a similar title.
 * Weekly copies on later dates stay separate.
 */
export function sameShowing(a: PublicSession, b: PublicSession): boolean {
  if (a.city && b.city && a.city !== b.city) return false
  const dayA = sessionDateKey(a.date)
  const dayB = sessionDateKey(b.date)
  if (!dayA || dayA !== dayB) return false
  const startA = minutes(a.time)
  const startB = minutes(b.time)
  if (startA != null && startB != null && Math.abs(startA - startB) > 45) return false
  if (!venuesAlike(a.venueName, b.venueName)) return false
  const coreA = coreTitle(a.title ?? '')
  const coreB = coreTitle(b.title ?? '')
  if (!coreA || !coreB) return false
  if (coreA === coreB || similarity(coreA, coreB) >= 0.6) return true
  if (coreA.includes(coreB) || coreB.includes(coreA)) return true
  return sharesDistinctiveToken(coreA, coreB)
}

/** Ticket link, then a title that names this session, then the more trusted source. */
export function listingScore(ev: PublicSession): number {
  const key = sessionDateKey(ev.date)
  const named = key && ev.title ? namedDatesInTitle(ev.title, Number(key.slice(0, 4))) : []
  const namesThisNight = named.length > 0 && named.includes(key)
  return (ev.ticketUrl ? 8 : 0) + (namesThisNight ? 4 : 0) + (SOURCES[ev.source ?? '']?.trust ?? 0) + ((ev.description ?? '').length > 80 ? 1 : 0)
}

/**
 * The per-row facts sameShowing compares, computed once per row.
 * collapseShowings used to recompute them for every pair it compared:
 * scanning the whole kept set per row makes a 10k-row city set cost
 * tens of millions of comparisons. Every comparison recomputes both
 * rows' day keys — Date.toISOString() on the Date objects Prisma
 * returns for the DateTime columns — and a same-day comparison goes
 * on to re-normalise both venues and titles and re-run their token
 * similarity, with no memoisation anywhere. That is seconds to tens
 * of seconds of synchronous CPU per shaping on the shared Fluid
 * event loop. While the loop is blocked, in-flight query promises
 * cannot resolve, so the client-side statement races in
 * lib/db-guard.ts fired as "statement timeout" against an idle
 * database (the guide-timeout fault chased through the database, the
 * pooler and the compute size across 2026-11-29/30; the statements
 * themselves execute in ~0.25s). A match requires the same day, so
 * bucketing kept rows by day and comparing profiles instead is
 * output-identical at a small fraction of the cost.
 */
type ShowingProfile = {
  city: string | null | undefined
  dayKey: string
  start: number | null
  venueNorm: string
  core: string
}

/**
 * sessionDateKey throws on an invalid Date (toISOString's RangeError).
 * The old scan only reached that throw when the row was actually
 * compared; a profile is computed for every row, compared or not, so
 * an invalid date is treated as no date here — the row simply never
 * matches, exactly as a dateless row behaves. Prisma's DateTime
 * values are always valid, so this is a guard, not a behaviour the
 * data can reach.
 */
function dayKeyOf(value: string | Date | null | undefined): string {
  try {
    return sessionDateKey(value)
  } catch {
    return ''
  }
}

function showingProfile(ev: PublicSession): ShowingProfile {
  return {
    city: ev.city,
    dayKey: dayKeyOf(ev.date),
    start: minutes(ev.time),
    venueNorm: normalizeVenue(ev.venueName ?? ''),
    core: coreTitle(ev.title ?? ''),
  }
}

/** venuesAlike on already-normalised venue names. */
function venuesAlikeNorm(left: string, right: string): boolean {
  if (!left || !right) return false
  if (left === right || similarity(left, right) >= 0.5) return true
  const home = (name: string) => name === 'home' || name === 'home main'
  return home(left) && home(right)
}

/** sameShowing on profiles: the same checks in the same order. */
function sameShowingProfile(a: ShowingProfile, b: ShowingProfile): boolean {
  if (a.city && b.city && a.city !== b.city) return false
  if (!a.dayKey || a.dayKey !== b.dayKey) return false
  if (a.start != null && b.start != null && Math.abs(a.start - b.start) > 45) return false
  if (!venuesAlikeNorm(a.venueNorm, b.venueNorm)) return false
  if (!a.core || !b.core) return false
  if (a.core === b.core || similarity(a.core, b.core) >= 0.6) return true
  if (a.core.includes(b.core) || b.core.includes(a.core)) return true
  return sharesDistinctiveToken(a.core, b.core)
}

/**
 * Incremental showing collapse (RED 799 M-A): the slot state
 * collapseShowings builds over a whole set, carried across
 * batches. The board gather shapes in 50-row slices for
 * page-mode early stop; collapsing per slice changed semantics
 * at slice boundaries (first-seen copy kept, second copy's
 * price never merged, winner never re-picked). Feeding every
 * shaped row through ONE collapser makes the gathered result
 * identical to whole-set collapseShowings over THE GATHERED
 * ROWS in the same order, however the slices fall (RED 800
 * L-d: page mode may never gather a later duplicate copy;
 * that boundary is declared in lib/board-feed).
 */
export interface ShowingCollapser<T extends PublicSession> {
  /** Adds one row. Returns true when it opens a new slot. */
  add(row: T): boolean
  /** Number of slots (collapsed rows) so far. */
  readonly size: number
  /** Collapsed rows in slot order, prices resolved per slot. */
  rows(): T[]
}

export function createShowingCollapser<T extends PublicSession>(): ShowingCollapser<T> {
  const kept: T[] = []
  const profiles: ShowingProfile[] = []
  // Every price the rows collapsed into a slot stated, kept or
  // dropped (see collapseShowings price note below).
  const slotPrices: StoredPriceFields[][] = []
  const byDay = new Map<string, number[]>()
  return {
    get size() { return kept.length },
    add(row: T): boolean {
      const profile = showingProfile(row)
      let index = -1
      // A row with no day key can never match (sameShowing
      // refuses it), and a match must share the day, so only
      // the day's bucket is scanned — in kept order, exactly
      // as the full scan found it.
      if (profile.dayKey) {
        for (const k of byDay.get(profile.dayKey) ?? []) {
          if (sameShowingProfile(profiles[k], profile)) {
            index = k
            break
          }
        }
      }
      if (index < 0) {
        if (profile.dayKey) {
          const bucket = byDay.get(profile.dayKey)
          if (bucket) bucket.push(kept.length)
          else byDay.set(profile.dayKey, [kept.length])
        }
        kept.push(row)
        profiles.push(profile)
        slotPrices.push([row])
        return true
      }
      slotPrices[index].push(row)
      if (listingScore(row) > listingScore(kept[index])) {
        kept[index] = row
        profiles[index] = profile
      }
      return false
    },
    rows(): T[] {
      // One price per slot, resolved from every copy that
      // stated one: a genuine disagreement renders with no
      // price at all — the honest "See website" — never one
      // copy's figure picked silently, and compatible
      // statements stamp the canonical (fuller) statement's
      // fields onto the winner. Slots where no copy stated a
      // price are untouched.
      return kept.map((row, i) => {
        const fields = resolveShowingPriceFields(slotPrices[i])
        return fields ? { ...row, ...fields } : row
      })
    },
  }
}

/**
 * Keep one row per real night. The higher score (ticket link,
 * then a title that names this session, then source trust)
 * replaces an earlier copy in the same slot; every copy's
 * price statement feeds the slot's resolved price, so a free
 * venue listing beside a paid ticketing range renders the
 * disagreement honestly instead of whichever copy scored
 * higher. Whole-set form of createShowingCollapser.
 */
export function collapseShowings<T extends PublicSession>(rows: T[]): T[] {
  const collapser = createShowingCollapser<T>()
  for (const row of rows) collapser.add(row)
  return collapser.rows()
}

/**
 * The same-showing siblings of an event that the public surfaces may
 * price against: the board feed's rows have already passed the public
 * visibility rules, so a sibling set loaded any other way (the event
 * page loads its own) must pass the same filter — hidden or finished
 * copies are not public statements about what the event costs — before
 * sameShowing decides which of them are this showing at all.
 * Cancelled copies are out too, exactly as boardWhere excludes them
 * (status: { not: 'CANCELLED' }): a cancelled $99 duplicate must not
 * blank a live $40 showing, and a cancelled $40 copy must not stamp a
 * price onto a live unpriced one. Board parity is CANCELLED only —
 * POSTPONED and SOLD_OUT copies stay in, as they do on the board.
 */
export function publicShowingSiblings<T extends PublicSession>(event: PublicSession, rows: T[]): T[] {
  return rows.filter((row) => !isCancelledStatus(row.status) && !hiddenFromPublic(row) && !(row.date != null && isPastEvent({ ...row, date: row.date })) && sameShowing(event, row))
}
