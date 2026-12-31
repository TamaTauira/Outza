import 'server-only'
import { saveEvent, sleep } from '@/lib/event-store'
import { usableUrl } from '@/lib/listing-link'
import { noteSourceSaved, sourceFetchSignal, yieldIfBudget } from '@/lib/source-budget'
import { preferDescription } from '@/lib/description-text'
import { moneyNumber, priceFromAmounts } from '@/lib/price'
import { CITIES, type CityDef } from '@/lib/cities'
import { addressInOtherState } from '@/lib/seo'
import { coordsInTasmania } from '@/lib/tas-retag'
import { cityForIngest } from '@/lib/venue-city'

const TM_PAGE_SIZE = 200
/** Discovery rejects page * size >= 1000, so five pages is the most one query can return. */
const TM_MAX_PAGES = 5
const TM_WINDOW_MS = 90 * 24 * 3600 * 1000
const TM_MIN_WINDOW_MS = 24 * 3600 * 1000
/** If the furthest-event probe fails, still walk this far (~24 months). */
const TM_HORIZON_DEFAULT_MS = 730 * 24 * 3600 * 1000
/** Hard stop so a bad far-future date cannot walk for years (~36 months). */
const TM_HORIZON_CAP_MS = 36 * 30 * 24 * 3600 * 1000

export type TicketmasterAttemptStats = {
  attempts: number
  failures: number
  lastStatus: number | null
}

/**
 * A missing key, or a run where every Discovery call failed, is not an empty feed.
 * A successful response with no rows stays a real zero so the volume check can still alert.
 * Events already saved are kept: a late failure must not turn a partial save into a hard error.
 */
export function ticketmasterFetchFailure(
  apiKey: string | undefined,
  saved: number,
  stats: TicketmasterAttemptStats,
): string | null {
  if (!apiKey) return 'TICKETMASTER_API_KEY is not set'
  if (saved > 0 || stats.attempts === 0 || stats.failures !== stats.attempts) return null
  const status = stats.lastStatus != null ? ` (last HTTP ${stats.lastStatus})` : ''
  return `Ticketmaster requests failed (${stats.failures} of ${stats.attempts})${status}`
}

function tmStamp(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function cityUrl(city: CityDef, apiKey: string, extra: string): string {
  const area = `latlong=${city.lat},${city.lng}&radius=${city.radiusKm}&unit=km&countryCode=AU`
  return `https://app.ticketmaster.com/discovery/v2/events.json?${area}&size=${TM_PAGE_SIZE}&${extra}&apikey=${apiKey}`
}

async function tmJson(url: string, label: string, stats: TicketmasterAttemptStats): Promise<any | null> {
  stats.attempts++
  try {
    const res = await fetch(url, { signal: sourceFetchSignal(20000) })
    if (!res.ok) {
      stats.failures++
      stats.lastStatus = res.status
      console.error(`Ticketmaster ${label} returned ${res.status}`)
      return null
    }
    return await res.json()
  } catch (err: any) {
    stats.failures++
    console.error(`Ticketmaster ${label} failed: ${err?.message}`)
    return null
  }
}

export async function fetchTicketmasterEvents(): Promise<{ saved: number; more: boolean }> {
  const apiKey = process.env.TICKETMASTER_API_KEY
  const stats: TicketmasterAttemptStats = { attempts: 0, failures: 0, lastStatus: null }
  if (!apiKey) throw new Error(ticketmasterFetchFailure(apiKey, 0, stats) ?? 'TICKETMASTER_API_KEY is not set')
  const coverage = { incomplete: false }
  const warner = createTmDisagreementWarner()
  let total = 0
  for (const city of CITIES) {
    if (yieldIfBudget('cities')) break
    total += await fetchCity(city, apiKey, stats, coverage, warner)
    noteSourceSaved(total)
  }
  const outage = ticketmasterFetchFailure(apiKey, total, stats)
  if (outage) throw new Error(outage)
  console.log(`Ticketmaster: added/updated ${total} events across Australia`)
  // A run where some Discovery calls failed, or a one-day window stayed over
  // the result cap, under-covered the catalogue. It returns the sweep `more`
  // flag so its refresh log reads as partial, never as a completed sweep:
  // retirement derives completed sweeps from that log.
  const incomplete = coverage.incomplete || stats.failures > 0
  if (warner.suppressed > 0) console.warn(`[ticketmaster] ${warner.suppressed} further localTime/dateTime disagreement warning(s) suppressed this run (dedupe/cap ${TM_DISAGREEMENT_WARNING_CAP})`)
  if (incomplete) console.warn(`[ticketmaster] run under-covered (${stats.failures} failed calls, saturated window: ${coverage.incomplete}); marking the sweep partial`)
  return { saved: total, more: incomplete }
}

/** End of the range this city actually lists, capped so a junk date cannot run away. */
async function horizonEnd(city: CityDef, apiKey: string, stats: TicketmasterAttemptStats): Promise<Date> {
  const now = new Date()
  const cap = new Date(now.getTime() + TM_HORIZON_CAP_MS)
  const fallback = new Date(Math.min(now.getTime() + TM_HORIZON_DEFAULT_MS, cap.getTime()))
  const data = await tmJson(
    cityUrl(city, apiKey, `page=0&sort=date,desc&startDateTime=${tmStamp(now)}`),
    `${city.name} horizon`,
    stats,
  )
  await sleep(300)
  const ev = data?._embedded?.events?.[0]
  const local = ev?.dates?.start?.localDate
  let furthest: Date | null = null
  if (typeof local === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(local)) {
    furthest = new Date(`${local}T00:00:00.000Z`)
    furthest.setUTCDate(furthest.getUTCDate() + 2)
  } else if (ev?.dates?.start?.dateTime) {
    const d = new Date(ev.dates.start.dateTime)
    if (!isNaN(d.getTime())) furthest = new Date(d.getTime() + 2 * 86400000)
  }
  if (!furthest || isNaN(furthest.getTime()) || furthest < now) return fallback
  return furthest > cap ? cap : furthest
}

async function fetchCity(city: CityDef, apiKey: string, stats: TicketmasterAttemptStats, coverage: { incomplete: boolean }, warner: TmDisagreementWarner): Promise<number> {
  const horizon = await horizonEnd(city, apiKey, stats)
  let saved = 0
  let cursor = new Date()
  while (cursor < horizon) {
    if (yieldIfBudget('date windows')) break
    const end = new Date(Math.min(horizon.getTime(), cursor.getTime() + TM_WINDOW_MS))
    saved += await fetchWindow(city, apiKey, cursor, end, stats, coverage, warner)
    cursor = end
  }
  return saved
}

/**
 * One [start, end) slice. Discovery only returns 1,000 rows per query, so a slice that
 * reports that many (or more) is halved until it fits, down to a single day.
 */
async function fetchWindow(city: CityDef, apiKey: string, start: Date, end: Date, stats: TicketmasterAttemptStats, coverage: { incomplete: boolean }, warner: TmDisagreementWarner): Promise<number> {
  if (yieldIfBudget('date windows')) return 0
  if (end.getTime() - start.getTime() < 1000) return 0
  const range = `startDateTime=${tmStamp(start)}&endDateTime=${tmStamp(end)}`
  const first = await tmJson(cityUrl(city, apiKey, `page=0&sort=date,asc&${range}`), `${city.name} ${tmStamp(start)}`, stats)
  await sleep(300)
  if (!first) return 0
  const events: any[] = first?._embedded?.events ?? []
  if (events.length === 0) return 0
  const total = Number(first?.page?.totalElements ?? events.length)
  const totalPages = Number(first?.page?.totalPages ?? 1)
  const span = end.getTime() - start.getTime()
  const saturated = total >= TM_PAGE_SIZE * TM_MAX_PAGES || totalPages > TM_MAX_PAGES
  if (saturated && span > TM_MIN_WINDOW_MS) {
    const mid = new Date(start.getTime() + Math.floor(span / 2))
    const left = await fetchWindow(city, apiKey, start, mid, stats, coverage, warner)
    const right = await fetchWindow(city, apiKey, mid, end, stats, coverage, warner)
    return left + right
  }
  if (saturated) {
    coverage.incomplete = true
    console.warn(`[ticketmaster] ${city.name} one-day window still over the 1000-result cap (${total}); taking the first ${TM_PAGE_SIZE * TM_MAX_PAGES}`)
  }
  let saved = await saveTmEvents(events, city, warner)
  const pages = Math.min(TM_MAX_PAGES, Math.max(totalPages, 1))
  for (let page = 1; page < pages; page++) {
    const data = await tmJson(cityUrl(city, apiKey, `page=${page}&sort=date,asc&${range}`), `${city.name} page ${page}`, stats)
    await sleep(300)
    const more: any[] = data?._embedded?.events ?? []
    if (!data || more.length === 0) break
    saved += await saveTmEvents(more, city, warner)
    if (more.length < TM_PAGE_SIZE) break
  }
  return saved
}

/** Normalise a Ticketmaster localTime ("19:30:00" or "19:30") to HH:MM:SS, or null. */
function tmLocalTime(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!m) return null
  // Shape alone is not a time: 99:99:99 must read as undecidable,
  // not manufacture a disagreement against dateTime.
  if (Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[3] ?? '0') > 59) return null
  return `${m[1]}:${m[2]}:${m[3] ?? '00'}`
}

/** Per-run cap on localTime/dateTime disagreement warnings. */
export const TM_DISAGREEMENT_WARNING_CAP = 20

/**
 * Dedupe + cap for ingest disagreement warnings within one run: the
 * same event can surface in several city windows/pages, and a common
 * disagreement must not log-spam every pass. shouldWarn returns
 * true once per distinct key, up to the cap; suppressed counts the
 * warnings withheld (duplicates and over-cap) for a single summary
 * line at the end of the run.
 */
export function createTmDisagreementWarner(cap = TM_DISAGREEMENT_WARNING_CAP) {
  const seen = new Set<string>()
  let warned = 0
  let suppressed = 0
  return {
    shouldWarn(key: string): boolean {
      if (seen.has(key) || warned >= cap) {
        suppressed++
        return false
      }
      seen.add(key)
      warned++
      return true
    },
    get suppressed() { return suppressed },
    get warned() { return warned },
  }
}
export type TmDisagreementWarner = ReturnType<typeof createTmDisagreementWarner>

export type TmTimeComparison = {
  timezone: string | null
  localDate: string | null
  localTime: string | null
  dateTime: string | null
  /** dateTime rendered in the venue timezone, YYYY-MM-DD. */
  dateTimeLocalDate: string | null
  /** dateTime rendered in the venue timezone, HH:MM:SS. */
  dateTimeLocalTime: string | null
  timeAgrees: boolean | null
  dateAgrees: boolean | null
  /** Null when the comparison cannot be made (missing fields or an
   *  unusable timezone); false only on a proven disagreement. */
  agrees: boolean | null
}

/**
 * Compare one Discovery event's localDate/localTime against its UTC
 * dateTime rendered in the venue timezone. Ingest stores localTime;
 * when the two disagree, one of them is wrong and the stored start
 * time cannot be trusted blindly — saveTmEvents logs that, and the
 * admin diagnostic endpoint returns this comparison for a single
 * event id so a specimen can be inspected live.
 */
export function ticketmasterTimeComparison(ev: any): TmTimeComparison {
  const start = ev?.dates?.start ?? {}
  const venue = ev?._embedded?.venues?.[0]
  const timezone =
    (typeof ev?.dates?.timezone === 'string' && ev.dates.timezone) ||
    (typeof venue?.timezone === 'string' && venue.timezone) ||
    null
  const localDate = typeof start.localDate === 'string' ? start.localDate : null
  const localTime = tmLocalTime(start.localTime)
  const dateTime = typeof start.dateTime === 'string' ? start.dateTime : null
  const out: TmTimeComparison = {
    timezone,
    localDate,
    localTime,
    dateTime,
    dateTimeLocalDate: null,
    dateTimeLocalTime: null,
    timeAgrees: null,
    dateAgrees: null,
    agrees: null,
  }
  if (!timezone || !dateTime) return out
  const instant = new Date(dateTime)
  if (Number.isNaN(instant.getTime())) return out
  let parts: Record<string, string>
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(instant).map((p) => [p.type, p.value]),
    )
  } catch {
    return out
  }
  out.dateTimeLocalDate = `${parts.year}-${parts.month}-${parts.day}`
  out.dateTimeLocalTime = `${parts.hour}:${parts.minute}:${parts.second}`
  out.timeAgrees = localTime ? out.dateTimeLocalTime === localTime : null
  out.dateAgrees = localDate ? out.dateTimeLocalDate === localDate : null
  const judged = [out.timeAgrees, out.dateAgrees].filter((v): v is boolean => v !== null)
  out.agrees = judged.length ? judged.every(Boolean) : null
  return out
}

/**
 * The admin diagnostic shape for one Discovery event: the start/end
 * fields ingest reads, the venue timezone, and the localTime vs
 * dateTime comparison. Deliberately a field pick, never the raw
 * payload, so nothing unexpected (and never the API key, which is
 * not part of the payload) can ride along.
 */
export function ticketmasterEventDiagnostic(ev: any) {
  const pickDates = (d: any) => d == null ? null : {
    localDate: typeof d.localDate === 'string' ? d.localDate : null,
    localTime: typeof d.localTime === 'string' ? d.localTime : null,
    dateTime: typeof d.dateTime === 'string' ? d.dateTime : null,
    timeTBA: !!d.timeTBA,
    noSpecificTime: !!d.noSpecificTime,
  }
  const venue = ev?._embedded?.venues?.[0]
  return {
    id: ev?.id != null ? String(ev.id) : null,
    name: typeof ev?.name === 'string' ? ev.name : null,
    dates: {
      start: pickDates(ev?.dates?.start),
      end: pickDates(ev?.dates?.end),
      timezone: typeof ev?.dates?.timezone === 'string' ? ev.dates.timezone : null,
      status: typeof ev?.dates?.status?.code === 'string' ? ev.dates.status.code : null,
    },
    venue: venue ? {
      name: typeof venue.name === 'string' ? venue.name : null,
      city: typeof venue.city?.name === 'string' ? venue.city.name : null,
      timezone: typeof venue.timezone === 'string' ? venue.timezone : null,
    } : null,
    comparison: ticketmasterTimeComparison(ev),
  }
}

async function saveTmEvents(events: any[], city: CityDef, warner: TmDisagreementWarner = createTmDisagreementWarner()): Promise<number> {
  let saved = 0
  for (const ev of events) {
    if (yieldIfBudget('events')) break
    try {
      const venue = ev?._embedded?.venues?.[0]
      const genres: string[] = []
      for (const c of ev?.classifications ?? []) {
        for (const k of ['segment', 'genre', 'subGenre']) {
          const n = c?.[k]?.name
          if (n && n !== 'Undefined') genres.push(n)
        }
      }
      const ranges: any[] = ev?.priceRanges ?? []
      const pr = ranges.find((r) => /including fees/i.test(r?.type ?? '')) ?? ranges[0]
      const code = String(ev?.dates?.status?.code ?? '').toLowerCase()
      const status = code === 'cancelled' || code === 'canceled' ? 'CANCELLED' : code === 'postponed' ? 'POSTPONED' : code === 'rescheduled' ? 'RESCHEDULED' : 'SCHEDULED'
      const min = pr ? moneyNumber(pr.min) : null
      const max = pr ? moneyNumber(pr.max) : null
      const price = pr ? priceFromAmounts(min, max, { fromOnly: min != null && max == null && min > 0 }).price : null
      const images: any[] = ev?.images ?? []
      // Highest-resolution artwork, never a thumbnail (largest 16:9 first - stable URL across refreshes)
      const usable = images.filter((i) => i?.url && !i?.fallback)
      const widest = (list: any[]) => [...list].sort((a, b) => (b?.width ?? 0) - (a?.width ?? 0))[0]?.url
      const imageUrl = widest(usable.filter((i) => i?.ratio === '16_9')) ?? widest(usable) ?? images[0]?.url ?? null
      const venueCity = venue?.city?.name ?? city.name
      const lat = parseFloat(venue?.location?.latitude ?? '')
      const lng = parseFloat(venue?.location?.longitude ?? '')
      const hasPin = Number.isFinite(lat) && Number.isFinite(lng) && !!(lat || lng)
      const stateBits = [venue?.state?.name, venue?.state?.stateCode, venue?.address?.line1, venueCity].filter(Boolean).join(' ')
      // The query asks for AU events, but the AU market can still surface a
      // foreign venue (a trans-Tasman tour date). A venue Ticketmaster
      // itself places outside Australia is never filed under an AU city.
      const venueCountry = venue?.country?.countryCode
      if (venueCountry && String(venueCountry).toUpperCase() !== 'AU') continue
      let filed = city
      if (hasPin && coordsInTasmania(lat, lng)) filed = CITIES.find((c) => c.name === 'Hobart') ?? city
      else if (addressInOtherState(stateBits, city)) continue
      else if (hasPin) {
        const assigned = cityForIngest(lat, lng)
        if (!assigned) continue
        filed = assigned
      }
      // Gallery: distinct artworks only (TM serves one artwork in many sizes - keep the widest of each)
      const attractionImages: any[] = (ev?._embedded?.attractions ?? []).flatMap((a: any) => a?.images ?? [])
      const byArtwork = new Map<string, { url: string; width: number }>()
      for (const im of [...usable, ...attractionImages.filter((i) => i?.url && !i?.fallback)]) {
        const base = String(im.url).replace(/_(RETINA|TABLET|EVENT|RECOMENDATION|ARTIST|CUSTOM|SOURCE|PORTRAIT|LANDSCAPE)[^/]*$/i, '').replace(/\?.*$/, '')
        const prev = byArtwork.get(base)
        if (!prev || (im.width ?? 0) > prev.width) byArtwork.set(base, { url: im.url, width: im.width ?? 0 })
      }
      const galleryUrls = [...byArtwork.values()].map((v) => v.url).filter((u) => u !== imageUrl)
      const promoterName: string | null = ev?.promoter?.name ?? ev?.promoters?.[0]?.name ?? null
      const page = usableUrl(ev?.url) ?? (ev?.id ? usableUrl(`https://www.ticketmaster.com.au/event/${encodeURIComponent(String(ev.id))}`) : null)
      const organiserPage = usableUrl(ev?._embedded?.attractions?.[0]?.externalLinks?.homepage?.[0]?.url)
      // Stored start time comes from localTime, unchanged. When the UTC
      // dateTime rendered in the venue zone disagrees with it, say so
      // loudly: a silent disagreement is how a wrong start time sat
      // unproven. The admin diagnostic endpoint inspects one id live.
      const tmComparison = ticketmasterTimeComparison(ev)
      if (tmComparison.agrees === false && warner.shouldWarn(
        `${ev?.id ?? 'unknown'}:${tmComparison.localDate}:${tmComparison.localTime}:${tmComparison.dateTimeLocalDate}:${tmComparison.dateTimeLocalTime}`,
      )) {
        console.warn(
          `[ticketmaster] localTime/dateTime disagree for event ${ev?.id ?? 'unknown'}: ` +
          `local ${tmComparison.localDate ?? '?'} ${tmComparison.localTime ?? '?'} vs ` +
          `dateTime in ${tmComparison.timezone} ${tmComparison.dateTimeLocalDate ?? '?'} ${tmComparison.dateTimeLocalTime ?? '?'}; ` +
          'storing localTime as before',
        )
      }
      const ok = await saveEvent({
        title: ev?.name ?? 'Untitled Event',
        description: preferDescription(ev?.info, ev?.pleaseNote) ?? '',
        date: ev?.dates?.start?.localDate ?? '',
        time: ev?.dates?.start?.timeTBA || ev?.dates?.start?.noSpecificTime ? null : ev?.dates?.start?.localTime,
        endDate: ev?.dates?.end?.localDate ?? null,
        endTime: ev?.dates?.end?.localTime ?? null,
        venueName: venue?.name ?? 'TBA',
        venueAddress: `${venue?.address?.line1 ?? ''}, ${venueCity}`.replace(/^, /, ''),
        genres,
        price,
        imageUrl,
        ticketUrl: page,
        sourceUrl: page,
        organiserUrl: organiserPage,
        latitude: hasPin ? lat : null,
        longitude: hasPin ? lng : null,
        source: 'ticketmaster',
        externalId: ev?.id ? String(ev.id) : null,
        status,
        feesIncluded: pr ? /including fees/i.test(pr?.type ?? '') : null,
        city: filed.name,
        galleryUrls,
        accessibilityInfo: ev?.accessibility?.info ?? venue?.accessibleSeatingDetail ?? null,
        ageRestriction: ev?.ageRestrictions?.legalAgeEnforced ? '18+ (legal age enforced)' : null,
        organiserName: promoterName && !/^promoter$/i.test(promoterName) ? promoterName : null,
      })
      if (ok) saved++
    } catch (evErr: any) {
      console.error(`Error processing TM event: ${evErr?.message}`)
    }
  }
  return saved
}
