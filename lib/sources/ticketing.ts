import { saveEvent, toSydneyParts, sleep } from '@/lib/event-store'
import { readJobMark, writeJobCursor } from '@/lib/job-watermark'
import {
  moshtixCatalogueExhausted,
  moshtixFailureReason,
  moshtixNoteEvent,
  moshtixNotePage,
  moshtixPauseMessage,
  moshtixPreviousSweepOpen,
  moshtixResumePageSize,
  moshtixSweepPlan,
  moshtixRetryDecision,
  moshtixTransientFailure,
  type MoshtixCursor,
} from '@/lib/moshtix-refresh'
import { attachSweepProgress, isPartialRefresh, refreshFailure, sourceLogStatus, sweepFlagsFromLog } from '@/lib/refresh-plan'
import { hasSourceBudget, isAbortLike, noteSourceSaved, remainingBudgetMs, sourceFetchSignal, sourceOverBudget, yieldIfBudget } from '@/lib/source-budget'
import { INGEST_CITIES, type CityDef } from '@/lib/cities'
import { joinOriginPath } from '@/lib/listing-link'
import { moshtixListingDescription, preferDescription } from '@/lib/description-text'
import { moneyNumber, priceFromAmounts, priceFromTicketClasses, readPrice, type PriceRead } from '@/lib/price'
import { siteUrl } from '@/lib/site-url'
import { oztixGenreLabels } from '@/lib/oztix-labels'
import { cityForIngest, cityFromPlace, placeLooksForeign } from '@/lib/venue-city'
import { addressInOtherState } from '@/lib/seo'

const UA = () => `VibePeepEventsBot/1.0 (+${siteUrl()})`

const title = (s: string) => (s === s.toUpperCase() && /[A-Z]{3}/.test(s) ? s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : s)

/** Includes $0 tickets. Complimentary-only lists are free. Hidden, donation and add-on tickets are ignored. */
export function largestMoshtixImage(items: { type?: string; url?: string }[] | null | undefined): string | null {
  let best: { url: string; area: number } | null = null
  let firstUsable: string | null = null
  for (const item of items ?? []) {
    const url = item?.url ?? ''
    if (url && !firstUsable) firstUsable = url
    const match = url.match(/x(\d+)x(\d+)$/)
    if (!match) continue
    const area = Number(match[1]) * Number(match[2])
    if (!best || area > best.area) best = { url, area }
  }
  // No size-suffixed item at all: take the first usable URL rather than
  // leaving the event with no image.
  return best?.url ?? firstUsable
}

function moshtixPrice(tickets: { ticketPrice?: unknown; name?: string | null; hidden?: boolean; complimentary?: boolean; donation?: boolean; addOn?: boolean }[]): PriceRead {
  const visible = tickets.filter((t) => !t.hidden && !t.donation && !t.addOn)
  const classes = visible
    .filter((t) => !t.complimentary)
    .map((t) => ({ name: t.name ?? null, amount: moneyNumber(t.ticketPrice) }))
    .filter((cls): cls is { name: string | null; amount: number } => cls.amount != null && cls.amount >= 0)
  if (!classes.length) return visible.some((t) => t.complimentary) ? readPrice(null, true) : readPrice(null)
  return priceFromTicketClasses(classes)
}

/**
 * The price read for one Oztix feed record (P1-014). Oztix carries 0
 * amounts as the placeholder for events with no online sale — door-only
 * events most of all — so a 0/0 (or lone-0) amount pair is NOT evidence of
 * a free event: without the feed's own explicit free signal (`IsFree`),
 * zero-only amounts read as UNKNOWN ("See website"), never FREE. Free
 * requires the positive signal, mirroring `oztixSaysFree` in
 * lib/price-read.ts, which requires the literal "Free Event" tag.
 * Positive amounts behave exactly as before, and a positive amount still
 * wins over the free signal.
 */
export function oztixFeedPrice(e: { PriceFrom?: unknown; MinPrice?: unknown; MaxPrice?: unknown; PriceTo?: unknown; IsFree?: unknown }): PriceRead {
  const from = moneyNumber(e.PriceFrom ?? e.MinPrice)
  const to = moneyNumber(e.MaxPrice ?? e.PriceTo)
  const oztixFree = e.IsFree === true || e.IsFree === 'true'
  if (oztixFree && from == null && to == null) return readPrice(null, true)
  const hasAmount = from != null || to != null
  const hasPositive = (from != null && from > 0) || (to != null && to > 0)
  if (!oztixFree && hasAmount && !hasPositive) return readPrice(null)
  return priceFromAmounts(from, to, { fromOnly: from != null && to == null && from > 0 })
}

// ---------------- Moshtix (official open GraphQL API, public events only) ----------------

/** Runaway guard only. Pages stop when totalCount is exhausted or a page comes back short. */
const MOSHTIX_MAX_PAGES = 100
/** Don't start a page that would still be in flight when the budget ends. */
const MOSHTIX_PAGE_HEADROOM_MS = 15_000
const MOSHTIX_EVENT_HEADROOM_MS = 4_000

function moshtixQuery(pageSize: number) {
  return `query($page: Int, $from: Date) { viewer { getEvents(pageIndex: $page, pageSize: ${pageSize}, publicOnly: true, searchableOnly: true, excludeClosed: true, sortBy: STARTDATE, sortByDirection: ASC, eventStartDateFrom: $from) {
  totalCount items { id name startDate endDate eventUrl teaser description ageRestriction status
    category { name } genre { name }
    venue { name address { line1 locality region postCode } location { latitude longitude } }
    images { items { url type } }
    ticketTypes(pageSize: 50) { items { ticketPrice hidden complimentary donation addOn } } } } } }`
}

function stopMoshtix(kind: 'page' | 'event'): boolean {
  if (yieldIfBudget(kind === 'page' ? 'pages' : 'events')) return true
  if (!hasSourceBudget()) return false
  const need = kind === 'page' ? MOSHTIX_PAGE_HEADROOM_MS : MOSHTIX_EVENT_HEADROOM_MS
  return remainingBudgetMs(need + 1_000) < need
}

function moshtixStartMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function moshtixNearBudget() {
  return sourceOverBudget() || remainingBudgetMs(30_000) < 5_000
}

async function saveMoshtixCursor(cursor: MoshtixCursor | null, pageSize: number, sweepId: string | null) {
  if (!cursor) return
  await writeJobCursor('moshtix', new Date(cursor.fromMs), cursor.page, pageSize, sweepId).catch((err) => {
    console.error('[moshtix] cursor write failed', err instanceof Error ? err.message : err)
  })
}

/** Whether the last finished Moshtix chunk still had catalogue left. Null when the log cannot be read. */
async function readPreviousMoshtixSweep(): Promise<{ open: boolean } | null> {
  try {
    const { prisma } = await import('@/lib/prisma')
    const last = await prisma.refreshLog.findFirst({
      where: { status: sourceLogStatus('Moshtix'), endedAt: { not: null } },
      orderBy: { startedAt: 'desc' },
      select: { errors: true },
    })
    if (!last) return { open: false }
    const flags = sweepFlagsFromLog(last.errors)
    return { open: moshtixPreviousSweepOpen({ ...flags, partial: isPartialRefresh(refreshFailure(last.errors)) }) }
  } catch (err) {
    console.error('[moshtix] sweep read failed', err instanceof Error ? err.message : err)
    return null
  }
}

export async function fetchMoshtixEvents(): Promise<{ saved: number; continuation: boolean; more: boolean; sweepId: string | null }> {
  const mark = await readJobMark('moshtix').catch((err) => {
    console.error('[moshtix] cursor read failed', err instanceof Error ? err.message : err)
    return null
  })
  const now = Date.now()
  const storedPageSize = mark?.pageSize ?? 0
  let pageSize = moshtixResumePageSize(storedPageSize)
  const previous = await readPreviousMoshtixSweep()
  const storedFromMs = mark?.at.getTime() ?? null
  const resumedWouldContinue = moshtixSweepPlan({
    now,
    storedFromMs,
    storedPage: mark?.page ?? 0,
    storedPageSize,
    storedSweepId: mark?.sweepId,
    previousOpen: true,
  }).continuation
  const plan = moshtixSweepPlan({
    now,
    storedFromMs,
    storedPage: mark?.page ?? 0,
    storedPageSize,
    storedSweepId: mark?.sweepId,
    previousOpen: previous ? previous.open : resumedWouldContinue,
  })
  let cursor = plan.cursor
  const sweepId = plan.sweepId
  const continuation = plan.continuation
  let saved = 0
  let progressed = false
  let total = Infinity
  let done = false
  let pages = 0
  console.log(`[moshtix] from ${new Date(cursor.fromMs).toISOString()} page ${cursor.page} size ${pageSize} sweep ${sweepId ?? 'legacy'} ${continuation ? 'resume' : 'fresh'}`)
  try {
    while (pages < MOSHTIX_MAX_PAGES) {
      if (stopMoshtix('page')) break
      if (cursor.page > 0 && cursor.page * pageSize >= total) {
        done = true
        break
      }
      pages++
      let json: any
      let failures = 0
      while (true) {
        if (stopMoshtix('page')) break
        try {
          const res = await fetch('https://api.moshtix.com/v1/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': UA() },
            body: JSON.stringify({
              query: moshtixQuery(pageSize),
              variables: { page: cursor.page, from: new Date(cursor.fromMs).toISOString() },
            }),
            signal: sourceFetchSignal(30000),
          })
          if (!res.ok) throw new Error(`Moshtix API ${res.status}`)
          json = await res.json()
          break
        } catch (err) {
          failures++
          noteSourceSaved(saved)
          const nearBudget = moshtixNearBudget()
          const apiError = err instanceof Error && err.message.startsWith('Moshtix API ')
          if (!apiError && saved > 0 && isAbortLike(err) && nearBudget) {
            console.warn(`[moshtix] stopped after ${saved} events: ${err instanceof Error ? err.message : err}`)
            break
          }
          const decision = moshtixRetryDecision({
            failures,
            pageSize,
            page: cursor.page,
            saved,
            progressed,
            transient: moshtixTransientFailure(err) && !(isAbortLike(err) && nearBudget),
            nearBudget,
            remainingMs: remainingBudgetMs(120_000),
          })
          if (decision.action === 'retry') {
            console.warn(`[moshtix] ${moshtixFailureReason(err)} on page ${cursor.page}; retry ${failures} in ${decision.delayMs}ms at page size ${decision.pageSize}`)
            pageSize = decision.pageSize
            cursor = { fromMs: cursor.fromMs, page: decision.page }
            await sleep(decision.delayMs)
            continue
          }
          if (decision.action === 'pause') {
            const reason = moshtixFailureReason(err)
            console.warn(`[moshtix] stopped after ${saved} events: upstream ${reason}; continuing next run`)
            throw new Error(moshtixPauseMessage(saved, reason))
          }
          throw err
        }
      }
      if (!json) break
      const pageCursor = cursor
      const conn = json?.data?.viewer?.getEvents
      if (!conn) throw new Error(json?.errors?.[0]?.message ?? 'Moshtix API returned no data')
      total = conn.totalCount ?? 0
      const items: any[] = conn.items ?? []
      if (items.length === 0) {
        done = moshtixCatalogueExhausted({ itemCount: 0, pageSize, page: cursor.page, totalCount: total })
        break
      }
      let finishedPage = true
      const pageStartMs = moshtixStartMs(items[0]?.startDate)
      const pageEndMs = moshtixStartMs(items[items.length - 1]?.startDate)
      for (const e of items) {
        if (stopMoshtix('event')) {
          finishedPage = false
          break
        }
        try {
          if (e?.status && e.status !== 'LIVE') continue
          const v = e?.venue ?? {}
          const a = v.address ?? {}
          const city = placeLooksForeign({ address: a.line1, locality: a.locality, region: a.region })
            ? null
            : cityFromPlace({
                name: v.name,
                address: a.line1,
                locality: a.locality,
                region: a.region,
                postcode: a.postCode,
                lat: v.location?.latitude,
                lng: v.location?.longitude,
              })
          const sd = e?.startDate ? new Date(e.startDate) : null
          if (!city || !sd || isNaN(sd.getTime())) continue
          const ed = e?.endDate ? new Date(e.endDate) : null
          const s = toSydneyParts(sd, city.tz)
          const en = ed && !isNaN(ed.getTime()) && ed > sd ? toSydneyParts(ed, city.tz) : null
          const priced = moshtixPrice(e?.ticketTypes?.items ?? [])
          const venueName = String(v.name ?? 'TBA').replace(new RegExp(`,\\s*${city.name}$`, 'i'), '')
          const locality = a.locality ? title(String(a.locality)) : null
          const ok = await saveEvent({
            title: title(String(e.name ?? '')),
            description: moshtixListingDescription(e.teaser, e.description),
            date: s.date,
            time: s.time,
            endDate: en?.date,
            endTime: en?.time,
            venueName: title(venueName),
            venueAddress: [a.line1, locality, [a.region, a.postCode].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null,
            genres: [e?.category?.name, e?.genre?.name].filter(Boolean),
            price: priced.price,
            isFree: priced.isFree,
            feesIncluded: false,
            imageUrl: largestMoshtixImage(e?.images?.items),
            ticketUrl: joinOriginPath('https://www.moshtix.com.au', e.eventUrl),
            sourceUrl: joinOriginPath('https://www.moshtix.com.au', e.eventUrl),
            latitude: v.location?.latitude ?? null,
            longitude: v.location?.longitude ?? null,
            ageRestriction: e.ageRestriction === 'OVER18' ? '18+' : e.ageRestriction === 'UNDER18' ? 'Under 18s' : e.ageRestriction === 'ALL' ? 'All ages' : null,
            source: 'moshtix',
            externalId: e?.id != null ? String(e.id) : null,
            city: city.name,
          })
          if (ok) saved++
        } catch (err: any) {
          console.error(`[moshtix] event error: ${err?.message}`)
        } finally {
          // Count the event once it has been handled so a later budget stop does not skip it.
          cursor = moshtixNoteEvent(cursor, moshtixStartMs(e?.startDate))
          noteSourceSaved(saved)
          progressed = true
        }
      }
      if (!finishedPage) break
      const next = moshtixNotePage(pageCursor, cursor, pageStartMs, pageEndMs)
      progressed = true
      if (moshtixCatalogueExhausted({ itemCount: items.length, pageSize, page: pageCursor.page, totalCount: total })) {
        cursor = next
        done = true
        break
      }
      if (next.fromMs === pageCursor.fromMs && next.page === pageCursor.page) break
      cursor = next
      await sleep(1000)
    }
  } catch (err) {
    // The cursor saved below is where the next run resumes, including after a hard error.
    throw attachSweepProgress(err, { continuation, more: !done, sweepId })
  } finally {
    if (pages >= MOSHTIX_MAX_PAGES && !done) {
      console.warn(`[moshtix] stopped at ${MOSHTIX_MAX_PAGES} pages; totalCount=${total}`)
    }
    // A finished sweep drops the cursor and the id. The next chunk must not resume it.
    await saveMoshtixCursor(done ? { fromMs: 0, page: 0 } : cursor, pageSize, done ? null : sweepId)
  }
  console.log(`[moshtix] saved ${saved} events${done ? '' : ' (more next run)'}`)
  return { saved, continuation, more: !done, sweepId }
}

// ---------------- Oztix (public event guide search used by oztix.com.au) ----------------

const OZTIX_APP = 'ICGFYQWGTD'
const DAY = 86400

async function oztixQuery(params: string): Promise<any> {
  const res = await fetch(`https://${OZTIX_APP}-dsn.algolia.net/1/indexes/prod_oztix_eventguide/query`, {
    method: 'POST',
    headers: {
      'X-Algolia-Application-Id': OZTIX_APP,
      'X-Algolia-API-Key': process.env.OZTIX_ALGOLIA_KEY ?? '',
      'Content-Type': 'application/json',
      'User-Agent': UA(),
    },
    body: JSON.stringify({ params }),
    signal: sourceFetchSignal(30000),
  })
  if (!res.ok) throw new Error(`Oztix search ${res.status}`)
  return res.json()
}

const OZTIX_HITS = 1000
/** Algolia will not return past this many hits per query, so a full window is split. */
const OZTIX_WINDOW = 30 * DAY
/** ~24 months. Empty tail queries are cheap; the index simply stops returning hits. */
const OZTIX_HORIZON = 730 * DAY

const OZTIX_FIELDS = 'EventName,EventDescription,SpecialGuests,DateStartUnix,DateEndUnix,EventUrl,EventImage1,Categories,Bands,Venue,_geoloc,MinPrice,PriceFrom,MaxPrice,PriceTo,IsFree,IsCancelled,IsPostponed,IsRescheduled,HasEventDatePassed'

async function fetchOztixSpan(city: CityDef, a: number, b: number, seen: Set<string>, coverage: { incomplete: boolean }): Promise<number> {
  if (yieldIfBudget('date windows')) return 0
  const r = await oztixQuery(
    `query=&hitsPerPage=${OZTIX_HITS}&aroundLatLng=${city.lat},${city.lng}&aroundRadius=${city.radiusKm * 1000}` +
    `&filters=${encodeURIComponent(`DateStartUnix >= ${a} AND DateStartUnix < ${b}`)}&attributesToRetrieve=${OZTIX_FIELDS}&attributesToHighlight=`,
  )
  await sleep(300)
  const hits: any[] = r?.hits ?? []
  const nb = Number(r?.nbHits ?? hits.length)
  // A full page may be capped nbHits as well as a short `hits` array, so split whenever the page is full.
  if (hits.length >= OZTIX_HITS && b - a > DAY) {
    const mid = a + Math.floor((b - a) / 2)
    const left = await fetchOztixSpan(city, a, mid, seen, coverage)
    const right = await fetchOztixSpan(city, mid, b, seen, coverage)
    return left + right
  }
  if (hits.length >= OZTIX_HITS) {
    // A single day still over the hit cap: the tail of the day was never
    // read. Mark the run under-covered so its log cannot read as a
    // completed sweep for retirement.
    coverage.incomplete = true
    console.warn(`[oztix] ${city.name} day still over the ${OZTIX_HITS}-hit cap (${nb})`)
  }
  let saved = 0
  for (const e of hits) {
    try {
      if (seen.has(e.objectID) || e.HasEventDatePassed) continue
      seen.add(e.objectID)
      const v = e.Venue ?? {}
      const pinLat = Number(e._geoloc?.lat)
      const pinLng = Number(e._geoloc?.lng)
      const hasPin = Number.isFinite(pinLat) && Number.isFinite(pinLng)
      let filed: CityDef | null = hasPin ? cityForIngest(pinLat, pinLng) : city
      if (!hasPin) {
        // No pin: the queried city is only a guess. The venue's own stated
        // place beats it — resolved when the catalogue can place it, and
        // refused when the venue is positively elsewhere. The state veto
        // reads the feed's own State field, never the locality, so a
        // suburb like Victoria Park cannot fake another state.
        if (placeLooksForeign({ address: v.Address, locality: v.Locality, region: v.State })) {
          filed = null
        } else {
          const resolved = cityFromPlace({
            name: v.Name,
            address: v.Address,
            locality: v.Locality,
            region: v.State,
            postcode: v.Postcode,
          })
          if (resolved) filed = resolved
          else if (v.State && addressInOtherState([v.State, v.Postcode].filter(Boolean).join(' '), city)) filed = null
        }
      }
      if (!filed) continue
      const tz = v.Timezone || filed.tz
      const s = toSydneyParts(new Date(e.DateStartUnix * 1000), tz)
      const en = e.DateEndUnix > e.DateStartUnix ? toSydneyParts(new Date(e.DateEndUnix * 1000), tz) : null
      const oztixPrice = oztixFeedPrice(e)
      const status = e.IsCancelled ? 'CANCELLED' : e.IsPostponed ? 'POSTPONED' : e.IsRescheduled ? 'RESCHEDULED' : 'SCHEDULED'
      const guests = e.SpecialGuests ? `With ${e.SpecialGuests}. ` : ''
      const ok = await saveEvent({
        title: String(e.EventName ?? ''),
        description: `${guests}${e.EventDescription ?? ''}`.trim() || null,
        date: s.date,
        time: s.time,
        endDate: en && en.date !== s.date ? en.date : null,
        endTime: en?.time,
        venueName: v.Name ?? 'TBA',
        venueAddress: [v.Address, v.Locality, [v.State, v.Postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null,
        genres: oztixGenreLabels(e.Categories, e.Bands),
        price: oztixPrice.price,
        isFree: oztixPrice.isFree,
        feesIncluded: false,
        imageUrl: e.EventImage1 ? String(e.EventImage1).replace(/\?.*$/, '?width=2400&height=1350') : null,
        ticketUrl: joinOriginPath('https://www.oztix.com.au', e.EventUrl ? String(e.EventUrl).replace(/\?utm_[^#]*$/, '') : null),
        sourceUrl: joinOriginPath('https://www.oztix.com.au', e.EventUrl ? String(e.EventUrl).replace(/\?utm_[^#]*$/, '') : null),
        latitude: e._geoloc?.lat ?? null,
        longitude: e._geoloc?.lng ?? null,
        status,
        source: 'oztix',
        city: filed.name,
      })
      if (ok) saved++
    } catch (err: any) {
      console.error(`[oztix] event error: ${err?.message}`)
    }
  }
  return saved
}

export async function fetchOztixEvents(): Promise<{ saved: number; more: boolean }> {
  if (!process.env.OZTIX_ALGOLIA_KEY) throw new Error('OZTIX_ALGOLIA_KEY is not set')
  const now = Math.floor(Date.now() / 1000)
  const horizon = now + OZTIX_HORIZON
  const coverage = { incomplete: false }
  let saved = 0
  for (const city of INGEST_CITIES) {
    if (yieldIfBudget('cities')) break
    const seen = new Set<string>()
    for (let a = now; a < horizon; a += OZTIX_WINDOW) {
      if (yieldIfBudget('date windows')) break
      const b = Math.min(a + OZTIX_WINDOW, horizon)
      saved += await fetchOztixSpan(city, a, b, seen, coverage)
      noteSourceSaved(saved)
    }
  }
  console.log(`[oztix] saved ${saved} events`)
  if (coverage.incomplete) console.warn('[oztix] run under-covered (a day stayed over the hit cap); marking the sweep partial')
  return { saved, more: coverage.incomplete }
}

// ---------------- Ticketek (licensed partner feed only, never the website) ----------------
// Ticketek has no public API and its site terms forbid automated access, so nothing is fetched until VibePeep
// holds a licence. Two licensed routes are supported:
//  1. impact.com catalog: IMPACT_ACCOUNT_SID + IMPACT_AUTH_TOKEN + IMPACT_TICKETEK_CATALOG_ID
//  2. Direct partner feed/API from Ticketek: TICKETEK_FEED_URL (JSON or CSV) + optional TICKETEK_FEED_AUTH
//     (full Authorization header value, e.g. "Bearer …").
// Images are only used when the licence allows it (TICKETEK_IMAGES_ALLOWED=1). Availability is never imported.
// Ticket clicks are the organiser or Ticketek URL. They are never wrapped in an affiliate link.

type Row = Record<string, unknown>

function rawField(row: Row, ...names: string[]): unknown {
  const keys = Object.keys(row)
  for (const n of names) {
    const k = keys.find((x) => x.toLowerCase().replace(/[^a-z0-9]/g, '') === n)
    if (!k) continue
    const v = row[k]
    if (v != null && !(typeof v === 'string' && !String(v).trim())) return v
  }
  return null
}

function field(row: Row, ...names: string[]): string | null {
  const v = rawField(row, ...names)
  if (v == null || typeof v === 'object') return null
  const s = String(v).trim()
  return s || null
}

function ticketekPrice(row: Row): PriceRead {
  const min = moneyNumber(rawField(row, 'minprice', 'pricefrom', 'lowprice', 'minimumprice'))
  const max = moneyNumber(rawField(row, 'maxprice', 'priceto', 'highprice', 'maximumprice'))
  if (min != null || max != null) return priceFromAmounts(min, max, { fromOnly: min != null && max == null && min > 0 })
  for (const name of ['currentprice', 'price', 'originalprice', 'saleprice', 'displayprice', 'cost']) {
    const read = readPrice(rawField(row, name))
    if (read.price) return read
  }
  const free = rawField(row, 'isfree', 'freeevent', 'free')
  if (free === true || free === 'true' || free === '1' || (typeof free === 'string' && /^free$/i.test(free))) return readPrice(null, true)
  return readPrice(null)
}

/** Local date/time for a feed value: naive "YYYY-MM-DD HH:MM" is already local; offsets/unix are converted. */
function localParts(v: string | null, tz: string): { date: string; time: string | null } | null {
  if (!v) return null
  const naive = v.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?(?::\d{2}(?:\.\d+)?)?$/)
  if (naive) return { date: naive[1], time: naive[2] ?? null }
  const au = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/)
  if (au) return { date: `${au[3]}-${au[2].padStart(2, '0')}-${au[1].padStart(2, '0')}`, time: au[4] ? `${au[4].padStart(2, '0')}:${au[5]}` : null }
  const d = /^\d{9,13}$/.test(v) ? new Date(Number(v) * (v.length > 10 ? 1 : 1000)) : new Date(v)
  return isNaN(d.getTime()) ? null : toSydneyParts(d, tz)
}

function parseCsv(text: string): Row[] {
  const rows: string[][] = []
  let cur: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') q = false
      else cell += c
    } else if (c === '"') q = true
    else if (c === ',') { cur.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      cur.push(cell); rows.push(cur); cur = []; cell = ''
    } else cell += c
  }
  if (cell || cur.length) { cur.push(cell); rows.push(cur) }
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()))
  return head ? body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? '']))) : []
}

async function ticketekRows(): Promise<{ rows: Row[]; truncated: boolean } | null> {
  const sid = process.env.IMPACT_ACCOUNT_SID, token = process.env.IMPACT_AUTH_TOKEN, catalog = process.env.IMPACT_TICKETEK_CATALOG_ID
  if (sid && token && catalog) {
    const auth = `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`
    const rows: Row[] = []
    // PageSize 1000 is the catalog max. The page ceiling is only a runaway guard.
    const TICKETEK_MAX_PAGES = 200
    let next: string | null = `/Mediapartners/${sid}/Catalogs/${catalog}/Items?PageSize=1000`
    let pages = 0
    for (; next && pages < TICKETEK_MAX_PAGES; pages++) {
      if (yieldIfBudget('catalog pages')) break
      const res: Response = await fetch(`https://api.impact.com${next}`, { headers: { Authorization: auth, Accept: 'application/json', 'User-Agent': UA() }, signal: sourceFetchSignal(30000) })
      if (!res.ok) throw new Error(`impact.com catalog ${res.status}`)
      const j: any = await res.json()
      rows.push(...(j?.Items ?? []))
      next = j?.['@nextpageuri'] || null
      await sleep(500)
    }
    // Stopping with another page unread — at the ceiling or at the budget —
    // means the catalogue was under-covered; the caller marks the sweep
    // partial so the run cannot read as a completed sweep for retirement.
    if (next) console.warn(`[ticketek] stopped at ${pages} catalog pages; feed still has another page`)
    return { rows, truncated: !!next }
  }
  const url = process.env.TICKETEK_FEED_URL
  if (!url) return null
  const headers: Record<string, string> = { Accept: 'application/json, text/csv', 'User-Agent': UA() }
  if (process.env.TICKETEK_FEED_AUTH) headers.Authorization = process.env.TICKETEK_FEED_AUTH
  const res = await fetch(url, { headers, signal: sourceFetchSignal(45000) })
  if (!res.ok) throw new Error(`Ticketek feed ${res.status}`)
  const text = await res.text()
  if (/^\s*[[{]/.test(text)) {
    const j = JSON.parse(text)
    const list = Array.isArray(j) ? j : j.items ?? j.Items ?? j.events ?? j.data ?? []
    return { rows: list, truncated: false }
  }
  return { rows: parseCsv(text), truncated: false }
}

export async function fetchTicketekEvents(): Promise<{ saved: number; more: boolean } | number> {
  const feed = await ticketekRows()
  if (!feed) {
    console.log('[ticketek] no licensed feed configured, skipped')
    return 0
  }
  const { rows, truncated } = feed
  const images = process.env.TICKETEK_IMAGES_ALLOWED === '1'
  let saved = 0
  for (const r of rows) {
    if (yieldIfBudget('events')) break
    try {
      const lat = Number(field(r, 'latitude', 'lat', 'venuelatitude')), lng = Number(field(r, 'longitude', 'lng', 'lon', 'venuelongitude'))
      const hasGeo = Number.isFinite(lat) && Number.isFinite(lng) && !!(lat || lng)
      const venueName = field(r, 'venuename', 'venue', 'location')
      const city = placeLooksForeign({
        address: field(r, 'venueaddress', 'address', 'streetaddress'),
        locality: field(r, 'city', 'venuecity', 'locality'),
        region: field(r, 'state', 'venuestate', 'region'),
      })
        ? null
        : cityFromPlace({
            name: venueName,
            address: field(r, 'venueaddress', 'address', 'streetaddress'),
            locality: field(r, 'city', 'venuecity', 'locality'),
            region: field(r, 'state', 'venuestate', 'region'),
            postcode: field(r, 'postcode', 'postalcode', 'venuepostcode', 'zip'),
            lat: hasGeo ? lat : null,
            lng: hasGeo ? lng : null,
          })
      const name = field(r, 'name', 'title', 'eventname', 'showname')
      if (!city || !name) continue
      const s = localParts(field(r, 'startdate', 'eventdate', 'startdatetime', 'datetime', 'performancedate', 'launchdate', 'date'), city.tz)
      if (!s) continue
      const en = localParts(field(r, 'enddate', 'enddatetime', 'expirationdate'), city.tz)
      const status = field(r, 'status', 'eventstatus')?.toLowerCase() ?? ''
      const ticketPrice = ticketekPrice(r)
      const ok = await saveEvent({
        title: title(name),
        description: preferDescription(field(r, 'description'), field(r, 'summary'), field(r, 'teaser')),
        date: s.date,
        time: s.time,
        endDate: en && en.date !== s.date ? en.date : null,
        endTime: en?.time ?? null,
        venueName: title(venueName ?? 'TBA'),
        venueAddress: field(r, 'venueaddress', 'address', 'streetaddress'),
        genres: [field(r, 'category', 'genre', 'subcategory')].filter((g): g is string => !!g),
        price: ticketPrice.price,
        isFree: ticketPrice.isFree,
        imageUrl: images ? field(r, 'imageurl', 'image', 'eventimage') : null,
        ticketUrl: joinOriginPath('https://premier.ticketek.com.au', field(r, 'url', 'eventurl', 'producturl', 'link', 'deeplink', 'trackinglink', 'mobileurl', 'clickurl')),
        sourceUrl: joinOriginPath('https://premier.ticketek.com.au', field(r, 'url', 'eventurl', 'producturl', 'link', 'deeplink', 'trackinglink', 'mobileurl', 'clickurl')),
        latitude: hasGeo ? lat : null,
        longitude: hasGeo ? lng : null,
        status: /cancel/.test(status) ? 'CANCELLED' : /postpon/.test(status) ? 'POSTPONED' : /reschedul/.test(status) ? 'RESCHEDULED' : 'SCHEDULED',
        source: 'ticketek',
        city: city.name,
      })
      if (ok) saved++
      noteSourceSaved(saved)
    } catch (err: any) {
      console.error(`[ticketek] event error: ${err?.message}`)
    }
  }
  console.log(`[ticketek] saved ${saved} events`)
  if (truncated) console.warn('[ticketek] run under-covered (catalog pages unread); marking the sweep partial')
  return { saved, more: truncated }
}
