import { splitScheduleForSpan } from '@/lib/description-schedule'
import { fetchHtml, saveEvent, sleep, toSydneyParts } from '@/lib/event-store'
import { hasSourceBudget, noteSourceSaved, remainingBudgetMs, sourceFetchSignal, sourceOverBudget, yieldIfBudget } from '@/lib/source-budget'
import { readJobMark, writeJobCursor } from '@/lib/job-watermark'
import { attachSweepProgress, isPartialRefresh, refreshFailure, sourceLogStatus, sweepFlagsFromLog } from '@/lib/refresh-plan'
import {
  EB_HORIZON_DAYS,
  EB_WINDOW_DAYS,
  compareEbPositions,
  decodeEventbriteUnit,
  ebLeafResume,
  ebSweepEndPosition,
  ebSweepFinished,
  encodeEventbriteUnit,
  eventbritePreviousSweepOpen,
  eventbriteSweepPlan,
  eventbriteUnitCount,
  eventbriteWindowStarts,
  newEventbriteSweepId,
  packEventbriteLeaf,
  unpackEventbriteLeaf,
  type EbPosition,
  type EventbriteStoredCursor,
} from '@/lib/eventbrite-refresh'
import { INGEST_CITIES, type CityDef } from '@/lib/cities'
import { firstListingUrl, joinOriginPath, usableUrl } from '@/lib/listing-link'
import { eventbriteDescriptionFromHtml, preferDescription } from '@/lib/description-text'
import { moneyNumber, priceFromAmounts, readPrice } from '@/lib/price'
import { distanceKm } from '@/lib/travel'
import { addressInTasmania, coordsInTasmania } from '@/lib/tas-retag'
import { INGEST_RADIUS_SLACK_KM, cityForIngest, cityFromPlace, placeLooksForeign } from '@/lib/venue-city'
import { addressInOtherState, addressStateTail } from '@/lib/seo'

function parseServerData(html: string): any | null {
  const marker = 'window.__SERVER_DATA__ = '
  const i = html.indexOf(marker)
  if (i < 0) return null
  const rest = html.slice(i + marker.length)
  const end = rest.indexOf(';\n')
  try {
    return JSON.parse(end > 0 ? rest.slice(0, end) : rest)
  } catch {
    return null
  }
}

export function priceFromAvailability(t: any): string | null {
  if (!t) return null
  const min = moneyNumber(t.minimum_ticket_price ?? t.min_price)
  const max = moneyNumber(t.maximum_ticket_price ?? t.max_price)
  // A positive ticket price wins over is_free: an event with some free classes
  // and some paid ones is a mixed event, not a free one.
  if ((min != null && min > 0) || (max != null && max > 0)) {
    return priceFromAmounts(min, max, { fromOnly: min != null && max == null && min > 0 }).price
  }
  if (t.is_free) return 'Free'
  if (min == null && max == null) return readPrice(t.minimum_ticket_price?.display ?? t.minimum_ticket_price_display).price
  // P1-014: a 0/0 (or lone-0) amount pair with is_free false is not
  // evidence of a free event — it reads as UNKNOWN (no price), never FREE.
  // Genuinely free Eventbrite events carry is_free and return above.
  if ((min === 0 || min == null) && (max === 0 || max == null)) return null
  return priceFromAmounts(min, max, { fromOnly: min != null && max == null && min > 0 }).price
}

/** The stable source id the other externalId feeds already pass to saveEvent. */
export function eventbriteExternalId(e: { id?: unknown } | null | undefined): string | null {
  return e?.id != null && e.id !== '' ? String(e.id) : null
}

export type EventbriteSpan = { date: string; time: string | null; endDate: string | null; endTime: string | null }

function clockPart(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = value.trim().match(/^(\d{1,2}):(\d{2})/)
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : null
}

/**
 * The spans one listing result stands for. Eventbrite flattens a multi-day
 * run into one start/end pair ("3-5 Dec · 8 AM-5 PM") even when the
 * description states different times per day; when the description states
 * an exact per-day schedule the run is saved as one span per day, on the
 * rules of lib/description-schedule. Anything less than an exact match
 * keeps the single structured span untouched.
 */
export function eventbriteSessionSpans(e: any): EventbriteSpan[] {
  const single: EventbriteSpan = {
    date: e?.start_date,
    time: e?.start_time ?? null,
    endDate: e?.end_date ?? null,
    endTime: e?.end_time ?? null,
  }
  if (typeof e?.start_date !== 'string' || typeof e?.end_date !== 'string' || e.end_date <= e.start_date) return [single]
  const sessions = splitScheduleForSpan(preferDescription(e?.full_description, e?.summary), {
    startDate: e.start_date,
    startTime: clockPart(e?.start_time),
    endDate: e.end_date,
    endTime: clockPart(e?.end_time),
  })
  if (!sessions) return [single]
  return sessions.map((session) => ({ date: session.date, time: session.start, endDate: null, endTime: session.end }))
}

/**
 * Whether a structured span could be a multi-day run with a per-day
 * schedule, as opposed to a single overnight session. A span crossing one
 * midnight to an earlier end clock (20:00 → 05:00) is one club night, not a
 * run of days: no per-day schedule exists for it, so it is excluded here
 * and the event page is never fetched for one. The day count mirrors the
 * splitter's own (lib/description-schedule.ts): a span ending at midnight
 * closes the day before, so it counts one day fewer; runs the splitter
 * would refuse (a count under 2 or over 31) can never split, so fetching
 * their pages is pure waste — a season-long exhibition most of all.
 */
export function eventbriteSpanMaySplit(e: any): boolean {
  if (typeof e?.start_date !== 'string' || typeof e?.end_date !== 'string' || e.end_date <= e.start_date) return false
  const count = spanDays(e.start_date, e.end_date) + (clockPart(e?.end_time) === '00:00' ? 0 : 1)
  if (count < 2 || count > 31) return false
  const start = clockPart(e?.start_time)
  const end = clockPart(e?.end_time)
  if (start && end && e.end_date === addDays(e.start_date, 1) && end < start) return false
  return true
}

/**
 * Whether the free-events pass may mark this event free as a whole.
 * Appearing in the free listing only proves a free class exists; the pass may
 * set isFree only on positive evidence of free drawn from actual price data:
 * a $0 maximum, amounts present and all zero, or a resolved price that reads
 * wholly Free and was derived from amounts. The is_free flag alone is not
 * evidence — and neither is a 'Free' price string when the flag is the only
 * evidence in hand, because priceFromAvailability derives that string from
 * the flag itself; the flag cannot corroborate itself. No price evidence is
 * not evidence of free.
 */
export function freePassMayMarkFree(availability: any, price: string | null): boolean {
  const min = moneyNumber(availability?.minimum_ticket_price ?? availability?.min_price)
  const max = moneyNumber(availability?.maximum_ticket_price ?? availability?.max_price)
  // A paid class anywhere in the evidence — the availability amounts or the
  // resolved price — means this is not a wholly free event.
  if ((min != null && min > 0) || (max != null && max > 0)) return false
  const parsed = readPrice(price)
  if (parsed.max != null && parsed.max > 0) return false
  // Positive evidence from the amounts themselves: a $0 maximum, or amounts
  // present and every one of them zero.
  const amounts = [min, max].filter((n): n is number => n != null)
  if (amounts.length > 0 && amounts.every((n) => n === 0)) return true
  if (parsed.isFree) {
    // A wholly-Free resolved price counts only when it was derived from
    // actual price data. With no amounts in the availability and only the
    // is_free flag set, a 'Free' read is the flag restated, not corroboration.
    return !(availability != null && amounts.length === 0 && availability?.is_free === true)
  }
  return false
}

/** Live ticket prices for a batch of Eventbrite event ids (best-effort). */
async function fetchPrices(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!ids.length) return out
  try {
    const url = `https://www.eventbrite.com.au/api/v3/destination/events/?event_ids=${ids.join(',')}&expand=ticket_availability&page_size=${ids.length}`
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36', Accept: 'application/json' }, signal: sourceFetchSignal(15000) })
    if (!res.ok) return out
    const json: any = await res.json()
    for (const ev of json?.events ?? []) {
      const p = priceFromAvailability(ev?.ticket_availability)
      if (ev?.id && p) out.set(String(ev.id), p)
    }
  } catch (err: any) {
    console.warn(`[eventbrite] price lookup failed: ${err?.message}`)
  }
  return out
}

const EB_DELAY_MS = 2000
/** The public listing stops adding rows at about this page even when object_count is higher (~20 per page). */
const EB_PAGE_WALL = 49
const EB_PAGE_SAFETY = 60
/**
 * Cooperative stop headroom for the sweep walk: when less than this
 * much of the source budget remains, the walk stops starting pages
 * and returns normally, so the run's result (and its sweep mark)
 * reaches the refresh log instead of dying with the budget — the
 * failure mode that used to lose every run's progress. The hard
 * yieldIfBudget checks stay as the backstop.
 */
const EB_STOP_RESERVE_MS = 25_000

function ymdUtc(ymd: string): number {
  return Date.parse(`${ymd}T00:00:00Z`)
}

function addDays(ymd: string, n: number): string {
  const d = new Date(ymdUtc(ymd))
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function spanDays(a: string, b: string): number {
  return Math.round((ymdUtc(b) - ymdUtc(a)) / 86400000)
}

interface ListingPage {
  results: any[]
  pageCount: number
  pageSize: number
  objectCount: number
}

async function fetchListingPage(city: CityDef, path: string, page: number, start: string, end: string): Promise<ListingPage | null> {
  const html = await fetchHtml(
    `https://www.eventbrite.com.au/d/${city.eventbrite}/${path}/?page=${page}&start_date=${start}&end_date=${end}`,
  )
  if (!html) return null
  const events = parseServerData(html)?.search_data?.events
  if (!events) return null
  const results: any[] = events.results ?? []
  const pag = events.pagination ?? {}
  return {
    results,
    pageCount: Number(pag.page_count) || 1,
    pageSize: Number(pag.page_size) || results.length || 20,
    objectCount: Number(pag.object_count ?? results.length) || 0,
  }
}

/** True when the listing is hiding rows behind its page wall. */
function listingTruncated(page: ListingPage): boolean {
  const size = page.pageSize || 20
  if (page.objectCount > page.pageCount * size) return true
  // page_count itself clamps near 49, so a full wall on a multi-day window is treated as incomplete.
  return page.pageCount >= EB_PAGE_WALL && page.results.length >= size
}

/** Keep a venue in the city it actually sits in. A Tasmanian address found on a Perth search is filed under Hobart. */
export function filedCity(search: CityDef, lat: number, lng: number, address?: string | null): string | null {
  const has = Number.isFinite(lat) && Number.isFinite(lng) && !!(lat || lng)
  if (has && coordsInTasmania(lat, lng)) return 'Hobart'
  if (addressInTasmania(address) && (!has || distanceKm({ lat, lng }, search) > search.radiusKm + INGEST_RADIUS_SLACK_KM)) return 'Hobart'
  if (!has) {
    // No pin: the searched city is only a guess, and positive evidence
    // beats it. The foreign check runs first, before resolution, so a
    // resolver fooled by an alias or a foreign postcode inside an AU
    // range cannot file the listing. Resolution reads the address alone
    // (a venue name is not evidence of its city), and the state veto
    // reads only the address's trailing state token, which a street
    // name like Victoria Road cannot fake.
    if (placeLooksForeign({ address })) return null
    const resolved = cityFromPlace({ address })
    if (resolved) return resolved.name
    if (addressInOtherState(addressStateTail(address), search)) return null
    return search.name
  }
  return cityForIngest(lat, lng)?.name ?? null
}

async function storeResults(city: CityDef, results: any[], forceFree: boolean): Promise<number> {
  let saved = 0
  const needPrice = results.filter((e) => !e?.ticket_availability && e?.id).map((e) => String(e.id))
  const prices = await fetchPrices(needPrice)
  for (const e of results) {
    try {
      if (e?.is_online_event) continue
      const lat = parseFloat(e?.primary_venue?.address?.latitude)
      const lng = parseFloat(e?.primary_venue?.address?.longitude)
      const place = filedCity(city, lat, lng, e?.primary_venue?.address?.localized_address_display)
      if (!place) continue
      const status = e?.is_cancelled ? 'CANCELLED' : e?.ticket_availability?.is_sold_out ? 'SOLD_OUT' : 'SCHEDULED'
      const v = e?.primary_venue
      const genres = (e?.tags ?? []).map((t: any) => t?.display_name).filter(Boolean)
      const page = joinOriginPath('https://www.eventbrite.com.au', e?.url)
        ?? (e?.id ? usableUrl(`https://www.eventbrite.com.au/e/${e.id}`) : null)
      const organiser = firstListingUrl(e?.primary_organizer ?? e?.organizer, ['website_url', 'url', 'website'])
      const price = priceFromAvailability(e?.ticket_availability) ?? prices.get(String(e?.id)) ?? null
      let description = preferDescription(e?.full_description, e?.summary)
      let spans = eventbriteSessionSpans(e)
      if (spans.length === 1 && eventbriteSpanMaySplit(e)) {
        // The /d/ card carries a full_description key, but its value is
        // null for real events (verified against the live feed on
        // 2026-12-03: 20 of 20 results null), so the split above only ever
        // read the summary — and summaries state no per-day schedule. The
        // full text lives on the event page. Fetch it for would-be
        // multi-day runs only and retry the split with it; the longer text
        // is also the better description to store.
        const budgetGone = sourceOverBudget()
        const html = page ? await fetchHtml(page) : null
        let full: string | null = null
        if (html) {
          full = eventbriteDescriptionFromHtml(html)
          if (full) {
            description = preferDescription(full, description)
            const retry = eventbriteSessionSpans({ ...e, full_description: full })
            if (retry.length > 1) spans = retry
          }
        }
        // One line per gated event, so a split that never engages is
        // diagnosable from the log alone. fetch says whether the page
        // fetch ran: no-url (the result carried no usable page URL),
        // budget (the source budget was already gone, so fetchHtml
        // returned without fetching), failed (the fetch ran and failed —
        // fetchHtml's own [scrape] line carries the status), ok. html
        // and desc are sizes only, never content; desc=0 with html
        // present is the bot-protection-body case, where the page came
        // back but extracts to no description. A null fetch warns,
        // because the budget cause leaves no other trace.
        const fetchState = !page ? 'no-url' : html ? 'ok' : budgetGone || sourceOverBudget() ? 'budget' : 'failed'
        const splitLine = `[eventbrite] split fetch ${eventbriteExternalId(e)}: fetch=${fetchState} html=${html ? Buffer.byteLength(html, 'utf8') : 'null'} desc=${full?.length ?? 0} spans=${spans.length}`
        if (html) console.log(splitLine)
        else console.warn(splitLine)
        await sleep(EB_DELAY_MS)
      }
      const base = {
        title: e?.name,
        description,
        venueName: v?.name ?? 'TBA',
        venueAddress: v?.address?.localized_address_display ?? null,
        genres,
        isFree: forceFree && freePassMayMarkFree(e?.ticket_availability, price),
        feesIncluded: false,
        price,
        imageUrl: e?.image?.original?.url ?? e?.image?.url ?? null,
        ticketUrl: page,
        sourceUrl: page,
        organiserUrl: organiser,
        latitude: parseFloat(v?.address?.latitude) || null,
        longitude: parseFloat(v?.address?.longitude) || null,
        source: 'eventbrite',
        externalId: eventbriteExternalId(e),
        status,
        city: place,
      }
      let ok = false
      for (const span of spans) {
        // Sessions of one listing are siblings, never reschedules of the
        // first session's row (see resolveSourceKeyHit).
        if (await saveEvent({ ...base, date: span.date, time: span.time, endDate: span.endDate, endTime: span.endTime, multiSession: spans.length > 1 })) ok = true
      }
      if (ok) saved++
    } catch (err: any) {
      console.error(`[eventbrite] event error: ${err?.message}`)
    }
  }
  return saved
}

type WindowResult = { saved: number; incomplete: boolean }

/**
 * One run's walk state (lib/eventbrite-refresh holds the pure
 * planning). `resume` is where the previous open sweep stopped, or
 * null on a fresh sweep; `pos` is the furthest position this run has
 * fully read, persisted to the job watermark when the run ends;
 * `unit` is the window currently being walked; `stopped` is the
 * cooperative budget stop.
 */
type EbWalk = {
  resume: EbPosition | null
  pos: EbPosition
  unit: number
  stopped: boolean
  /** Earliest position at which a page fetch failed this run, if any. */
  failedAt: EbPosition | null
}

/** Note a failed page fetch: the saved cursor must never pass this point. */
function ebNoteFailure(walk: EbWalk, start: string, end: string, nextPage: number) {
  // parked: this position is a failure park, not a completion marker —
  // the distinction travels through the watermark (see
  // packEventbriteLeaf) so a later run can tell "sent back to re-read
  // this leaf" from "the previous leaf happened to end the day before".
  const at: EbPosition = { unit: walk.unit, leafStart: start, leafEnd: end, nextPage, parked: true }
  if (!walk.failedAt || compareEbPositions(at, walk.failedAt) < 0) walk.failedAt = at
}

/** True when the walk should stop starting pages and return what it has. */
function ebBudgetStop(walk: EbWalk, label: string): boolean {
  if (walk.stopped) return true
  if (hasSourceBudget() && remainingBudgetMs(EB_STOP_RESERVE_MS) < EB_STOP_RESERVE_MS) {
    walk.stopped = true
    return true
  }
  if (yieldIfBudget(label)) {
    walk.stopped = true
    return true
  }
  return false
}

/** Record a leaf as fully read: the walk resumes one day past its end. */
function ebLeafDone(walk: EbWalk, end: string) {
  const after = addDays(end, 1)
  walk.pos = { unit: walk.unit, leafStart: after, leafEnd: after, nextPage: 1 }
}

/**
 * What an empty first page means. A listing that reports no events and
 * returns none was read cleanly. A listing that reports events but
 * returns none was NOT read — the response came back reduced or filtered
 * — however empty it looks: the leaf counts as under-covered, never as a
 * clean completion, so retirement cannot treat the sweep as covering it.
 */
export function leafEmptyVerdict(first: { results: unknown[]; objectCount: number }): 'clean' | 'phantom' {
  if (first.results.length > 0) return 'clean'
  return first.objectCount > 0 ? 'phantom' : 'clean'
}

/**
 * Walk a window as two half windows. Used whenever one probe cannot cover
 * the window: the page wall would hide rows, or the probe itself failed
 * (the failure may be local to that query, so the halves are tried before
 * anything is given up). Null when the window is a single day and cannot
 * split.
 */
async function scrapeSplitWindow(city: CityDef, path: string, forceFree: boolean, start: string, end: string, walk: EbWalk): Promise<WindowResult | null> {
  if (start >= end) return null
  const leftEnd = addDays(start, Math.floor(spanDays(start, end) / 2))
  if (leftEnd < start || leftEnd >= end) return null
  const left = await scrapeWindow(city, path, forceFree, start, leftEnd, walk)
  const right = await scrapeWindow(city, path, forceFree, addDays(leftEnd, 1), end, walk)
  return { saved: left.saved + right.saved, incomplete: left.incomplete || right.incomplete }
}

/**
 * One inclusive date window. Splits when the page wall would hide events,
 * and splits rather than surrendering when its first page fails to load;
 * otherwise reads every returned page. `incomplete` is set whenever coverage
 * fell short — a listing page that failed to load, a window still
 * truncated at a single day, a leaf that returned nothing while reporting
 * events — so the caller can mark the run partial in the refresh log. A run
 * that silently under-covers must never read as a completed sweep:
 * retirement derives completed sweeps from that log.
 */
async function scrapeWindow(city: CityDef, path: string, forceFree: boolean, start: string, end: string, walk: EbWalk): Promise<WindowResult> {
  if (walk.stopped) return { saved: 0, incomplete: false }
  const resume = ebLeafResume(walk.resume, walk.unit, start, end)
  if (resume.action === 'skip') return { saved: 0, incomplete: false }
  if (ebBudgetStop(walk, 'date windows')) return { saved: 0, incomplete: false }
  const first = await fetchListingPage(city, path, 1, start, end)
  await sleep(EB_DELAY_MS)
  if (!first) {
    // A failed probe abandons nothing it can still split: halve the
    // window and walk the halves. Only a single-day leaf can actually be
    // abandoned, and that is loud — and noted as a failure, so the sweep
    // cannot close over the gap.
    const split = await scrapeSplitWindow(city, path, forceFree, start, end, walk)
    if (split) return split
    console.error(`[eventbrite] ${city.name} ${path} ${start}..${end}: first page failed and the window cannot split; abandoning the leaf under-covered`)
    ebNoteFailure(walk, start, end, resume.action === 'walk' ? resume.fromPage : 1)
    return { saved: 0, incomplete: true }
  }
  if (first.results.length === 0) {
    // A leaf resumed mid-read whose first page now reads empty has
    // changed under the walk: call it done (so the sweep can still
    // finish) but under-covered, so this run stays partial.
    const resumedMidLeaf = resume.action === 'walk' && resume.fromPage > 1
    if (leafEmptyVerdict(first) === 'phantom') {
      // The listing reports events but returned none: this leaf was not
      // read, however done it looks. Park the walk here as a failure —
      // the sweep stays open and the next run resumes at this leaf —
      // UNLESS this run was itself sent back to re-read exactly this
      // leaf and the answer is the same again: a listing count that
      // contradicts its own rows twice, the second time on a
      // purpose-built re-read, is accepted as covered, loudly, rather
      // than starving every future sweep's completion — and with it
      // retirement — on one leaf forever. "Sent back" requires the
      // resume position's parked provenance, not just its coordinates:
      // a completion marker for day D is byte-identical to a park at
      // leaf [D+1, D+1], and a leaf the walk merely reached must never
      // be accepted on its first phantom answer.
      const sentBackHere = walk.resume != null && walk.resume.parked === true && walk.resume.unit === walk.unit
        && walk.resume.leafStart === start && walk.resume.leafEnd === end
      if (!sentBackHere) {
        console.warn(`[eventbrite] ${city.name} ${path} ${start}..${end}: listing reports ${first.objectCount} events but returned none; leaf counts as under-covered, not read`)
        ebNoteFailure(walk, start, end, 1)
        return { saved: 0, incomplete: true }
      }
      console.error(`[eventbrite] ${city.name} ${path} ${start}..${end}: listing still reports ${first.objectCount} events and returned none on a purpose-built re-read; accepting the leaf as covered`)
    }
    ebLeafDone(walk, end)
    console.log(`[eventbrite] leaf done ${city.name} ${path} ${start}..${end}: 0 saved (listing reports ${first.objectCount} events)`)
    return { saved: 0, incomplete: resumedMidLeaf }
  }
  if (listingTruncated(first) && start < end) {
    const split = await scrapeSplitWindow(city, path, forceFree, start, end, walk)
    if (split) return split
  }
  let incomplete = false
  if (listingTruncated(first)) {
    incomplete = true
    console.warn(`[eventbrite] ${city.name} ${path} ${start} still truncated (${first.objectCount} events); taking the pages the site returns`)
  }
  // On a resumed leaf, page 1 was already stored by the earlier run;
  // it is fetched again only for its pagination, and the page loop
  // picks up at the first unread page.
  const fromPage = resume.action === 'walk' ? resume.fromPage : 1
  let saved = 0
  let leafFailed = false
  if (fromPage <= 1) {
    saved += await storeResults(city, first.results, forceFree)
    walk.pos = { unit: walk.unit, leafStart: start, leafEnd: end, nextPage: 2 }
  }
  const extra = first.pageCount >= EB_PAGE_WALL ? 1 : 0
  const last = Math.min(first.pageCount + extra, EB_PAGE_SAFETY)
  for (let page = Math.max(2, fromPage); page <= last; page++) {
    if (ebBudgetStop(walk, 'pages')) { leafFailed = true; break }
    const info = await fetchListingPage(city, path, page, start, end)
    await sleep(EB_DELAY_MS)
    if (!info) {
      // A page we know exists failed to load: the window is under-covered,
      // and the walk position stays at this page for the next run.
      incomplete = true
      leafFailed = true
      ebNoteFailure(walk, start, end, page)
      break
    }
    if (info.results.length === 0) break
    saved += await storeResults(city, info.results, forceFree)
    walk.pos = { unit: walk.unit, leafStart: start, leafEnd: end, nextPage: page + 1 }
    if (info.results.length < (info.pageSize || 20)) break
  }
  // A leaf interrupted mid-read keeps the walk position at its first
  // unread page; only a fully read leaf advances the walk past it.
  if (!leafFailed) {
    ebLeafDone(walk, end)
    // The saved count against the listing's own reported total is the
    // per-leaf coverage evidence: a leaf that read far fewer rows than
    // the listing claims is visible in the log, not silently "done".
    console.log(`[eventbrite] leaf done ${city.name} ${path} ${start}..${end}: ${saved} saved (listing reports ${first.objectCount} events)`)
  }
  return { saved, incomplete }
}

async function scrapeListing(city: CityDef, path: string, forceFree: boolean, walk: EbWalk, firstUnit: number, windowStarts: string[], today: string): Promise<WindowResult> {
  const horizon = addDays(today, EB_HORIZON_DAYS)
  let saved = 0
  let incomplete = false
  for (let w = 0; w < windowStarts.length; w++) {
    if (walk.stopped) break
    const unit = firstUnit + w
    // Units the previous open sweep already finished are not re-walked.
    if (walk.resume && unit < walk.resume.unit) continue
    walk.unit = unit
    const start = windowStarts[w]
    const windowEnd = addDays(start, EB_WINDOW_DAYS - 1)
    const end = windowEnd > horizon ? horizon : windowEnd
    const window = await scrapeWindow(city, path, forceFree, start, end, walk)
    saved += window.saved
    incomplete = incomplete || window.incomplete
    if (!walk.stopped) walk.pos = { unit: unit + 1, leafStart: null, leafEnd: null, nextPage: 1 }
  }
  return { saved, incomplete }
}

/** Whether the last finished Eventbrite run still had walk left. Null when the log cannot be read. */
async function readPreviousEventbriteSweep(): Promise<{ open: boolean } | null> {
  try {
    const { prisma } = await import('@/lib/prisma')
    const last = await prisma.refreshLog.findFirst({
      where: { status: sourceLogStatus('Eventbrite'), endedAt: { not: null } },
      orderBy: { startedAt: 'desc' },
      select: { errors: true },
    })
    if (!last) return { open: false }
    const flags = sweepFlagsFromLog(last.errors)
    return { open: eventbritePreviousSweepOpen({ ...flags, partial: isPartialRefresh(refreshFailure(last.errors)) }) }
  } catch (err) {
    console.error('[eventbrite] sweep read failed', err instanceof Error ? err.message : err)
    return null
  }
}

/** Persist the walk position; a finished sweep stores a zeroed cursor. */
async function saveEventbriteCursor(pos: EbPosition | null, windowStarts: string[], today: string, sweepId: string | null): Promise<void> {
  if (!pos) {
    await writeJobCursor('eventbrite', new Date(ymdUtc(today)), 0, 0, null)
    return
  }
  const { windowIdx } = decodeEventbriteUnit(pos.unit, windowStarts.length)
  await writeJobCursor('eventbrite', new Date(ymdUtc(today)), pos.unit, packEventbriteLeaf(pos, windowStarts[windowIdx]), sweepId)
}

export async function fetchEventbriteEvents(): Promise<{ saved: number; continuation: boolean; more: boolean; sweepId: string | null }> {
  const today = toSydneyParts(new Date(), 'Australia/Sydney').date
  const windowStarts = eventbriteWindowStarts(today)
  const unitCount = eventbriteUnitCount(INGEST_CITIES.length, windowStarts.length)
  const mark = await readJobMark('eventbrite').catch((err) => {
    console.error('[eventbrite] cursor read failed', err instanceof Error ? err.message : err)
    return null
  })
  const previous = await readPreviousEventbriteSweep()
  let stored: EventbriteStoredCursor | null = null
  if (mark) {
    const { windowIdx } = decodeEventbriteUnit(mark.page, windowStarts.length)
    stored = {
      unit: mark.page,
      leaf: unpackEventbriteLeaf(mark.pageSize, windowStarts[windowIdx]),
      sweepId: mark.sweepId,
    }
  }
  const plan = eventbriteSweepPlan({
    todayKey: today,
    storedDateKey: mark?.at ? toSydneyParts(mark.at, 'Australia/Sydney').date : null,
    stored,
    previousOpen: previous?.open === true,
    unitCount,
    nextSweepId: newEventbriteSweepId(),
  })
  const walk: EbWalk = {
    resume: plan.continuation ? plan.position : null,
    pos: plan.position,
    unit: plan.position.unit,
    stopped: false,
    failedAt: null,
  }
  let total = 0
  let incomplete = false
  let finished = false
  try {
    outer: for (let cityIdx = 0; cityIdx < INGEST_CITIES.length; cityIdx++) {
      const city = INGEST_CITIES[cityIdx]
      // All-events first. The free listing runs second so its isFree flag is what saveEvent keeps
      // when the same event is in both feeds (a same-source update overwrites isFree).
      for (let listingIdx = 0; listingIdx < 2; listingIdx++) {
        if (walk.stopped) break outer
        const firstUnit = encodeEventbriteUnit(cityIdx, listingIdx, 0, windowStarts.length)
        const part = await scrapeListing(city, listingIdx === 0 ? 'all-events' : 'free--events', listingIdx === 1, walk, firstUnit, windowStarts, today)
        total += part.saved
        incomplete = incomplete || part.incomplete
        noteSourceSaved(total)
      }
    }
    finished = ebSweepFinished(walk.pos, unitCount, walk.stopped, walk.failedAt)
  } catch (err) {
    throw attachSweepProgress(err, { continuation: plan.continuation, more: true, sweepId: plan.sweepId })
  } finally {
    // The persisted position never points past a failed page: a run
    // that read past a gap still resumes at the gap next time.
    const endPos = ebSweepEndPosition(walk.pos, walk.failedAt)
    await saveEventbriteCursor(finished ? null : endPos, windowStarts, today, finished ? null : plan.sweepId).catch((err) => {
      console.error('[eventbrite] cursor save failed', err instanceof Error ? err.message : err)
    })
  }
  // An unfinished or under-covered run returns the sweep `more` flag, which
  // the refresh log stores as a sweep mark: the run reads as partial, never
  // as a completed sweep, so retirement cannot judge listings against
  // coverage we never had — and the next run resumes where this one stopped.
  const more = !finished || incomplete
  if (incomplete) console.warn('[eventbrite] run under-covered (failed page or still-truncated window); marking the sweep partial')
  return { saved: total, continuation: plan.continuation, more, sweepId: plan.sweepId }
}
