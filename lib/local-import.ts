import { createHash } from 'crypto'
import { sanitizeDbText, sanitizeDbUrl } from '@/lib/db-text'
import { imageWillExpire, usableSourceImage } from '@/lib/local-images'
import { sourceOverBudget, yieldIfBudget } from '@/lib/source-budget'
import { withStatementTimeout } from '@/lib/db-guard'
import { readJobCursor, writeJobCursor } from '@/lib/job-watermark'
import { CITIES, cityDef } from '@/lib/cities'
import { addDaysStr, diffDays, isTimeStr, lastDate, localDupKey, occurrences, todayIn, MAX_SPAN_DAYS, type RecurringShape } from '@/lib/local-shared'
import { isCommunityGathering } from '@/lib/local-feed'

/**
 * Fills VibePeep Local from public listings VibePeep already ingests for the main board
 * (official market/organiser sites, City of Sydney What's On, Eventbrite, Humanitix, Moshtix, Oztix).
 * Facts only (title, date, time, place, price, original link) — no private events.
 * Pictures are the board row's own image only: the import never fetches a listing page
 * (see boardPicture). Page-picture discovery belongs to the image pass, which fills the
 * board row's image in its own invocation for a later import run to pick up — for the
 * rows that pass reaches (see boardPicture for its limits). A holding image is used
 * when the row has no picture yet.
 * Every imported row keeps its source and links back to the original listing.
 */
export const LOCAL_IMPORT_SOURCES: Record<string, string> = {
  curated: 'the organiser’s official website',
  cityofsydney: 'City of Sydney What’s On',
  brisbanecouncil: 'Brisbane City Council',
  eventbrite: 'Eventbrite',
  humanitix: 'Humanitix',
  moshtix: 'Moshtix',
  oztix: 'Oztix',
}

const LOCAL_RX = /\b(markets?|fair|fete|bazaar|swap|car boot|garage sale|yard sale|clearance|warehouse sale|sample sale|pop[- ]?up|makers|farmers|fundraiser|community|trivia|run club|picnic|working bee|clean[- ]?up|night market)\b/i
const SKIP_RX = /\b(private|invitation[- ]only|invite[- ]only|members[- ]only|online|webinar|virtual|zoom|conference|summit|masterclass|networking|my fair lady)\b/i
const STATE_RX = /\b(NSW|VIC|QLD|SA|WA|TAS|ACT|NT)\b/

/** Only genuine sales get a sale type; exhibitions, festivals, classes, trivia etc. are community events. */
export function categoryFor(title: string): string {
  if (isCommunityGathering(title)) return 'COMMUNITY'
  if (/\b(exhibition|sculpture|gallery|festival|class|workshop|tour|trivia|talk|screening|concert|run club|meetup|walk)\b/i.test(title) && !/\b(markets?|garage sale|clearance|warehouse sale|sample sale)\b/i.test(title)) return 'COMMUNITY'
  if (/\b(garage|yard|moving|car[- ]?boot|boot)\s+sales?\b/i.test(title)) return 'GARAGE'
  if (/\b(warehouse sale|clearance|sample sale|stock sale)\b/i.test(title)) return 'WAREHOUSE'
  if (/\b(markets?|marketta|bazaar|farmers|makers|fete|craft fair|swap\s*meets?|pop[- ]?up (shop|store|market|sale)|designer pop[- ]?up|mini-mart|(record|vinyl|book|comic|toy) fair)\b/i.test(title)) return 'MARKET'
  return 'COMMUNITY'
}

/** Splits "2 Rosenthal Ave, Lane Cove, NSW 2066" into street / suburb / postcode. */
function splitAddress(venueName: string, venueAddress: string | null, fallbackSuburb: string) {
  const parts = (venueAddress ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  const postcode = (venueAddress ?? '').match(/\b(\d{4})\b(?!.*\b\d{4}\b)/)?.[1] ?? ''
  const si = parts.findIndex((p) => STATE_RX.test(p))
  // "The Rocks NSW 2000" carries the suburb in the same part as the state; "Lane Cove, NSW 2066" in the part before.
  const inline = si >= 0 ? parts[si].replace(STATE_RX, '').replace(/\d{4}/, '').trim() : ''
  const suburb = inline || (si > 0 ? parts[si - 1] : '')
  const street = (si < 0 ? [] : parts.slice(0, inline ? si : Math.max(0, si - 1))).join(', ')
  const address = street && !venueName.toLowerCase().includes(street.toLowerCase()) ? `${venueName}, ${street}` : venueName
  return { address: address.slice(0, 200), suburb: (suburb || fallbackSuburb).slice(0, 80), postcode }
}

const key = (...p: string[]) => createHash('sha1').update(p.join('|')).digest('hex').slice(0, 20)

interface Row {
  id: string; title: string; description: string | null; date: Date; endDate: Date | null; time: string | null; endTime: string | null
  venueName: string; venueAddress: string | null; suburb: string | null; city: string; isFree: boolean; price: string | null
  ticketUrl: string | null; organiserName: string | null; organiserUrl: string | null; source: string; latitude: number | null; longitude: number | null
  imageUrl: string | null
  updatedAt: Date
}

type Draft = Omit<RecurringShape, 'endDate' | 'recurUntil'> & { endDate: string | null; recurUntil: string | null; row: Row; sourceKey: string }

/**
 * Every database call in the import carries a statement timeout — the guard
 * the totals and board reads already use — so on a saturated database a
 * query gives up in seconds instead of holding the invocation until the
 * platform kills it. The two big scans get the longer bound; the per-draft
 * and dedupe writes are small, indexed lookups and updates.
 */
const SCAN_STATEMENT_TIMEOUT_MS = 20_000
const WRITE_STATEMENT_TIMEOUT_MS = 10_000

export async function importLocalFromBoard(): Promise<{ upserted: number; skipped: number; rowsRead: number }> {
  const started = new Date()
  const cursor = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, () => readJobCursor('localImport')).catch(() => null)
  const since = new Date(Date.now() - 86400000)
  const narrow = { id: true, title: true, date: true, endDate: true, time: true, endTime: true, venueName: true, venueAddress: true, suburb: true, city: true, isFree: true, price: true, ticketUrl: true, organiserName: true, organiserUrl: true, source: true, latitude: true, longitude: true, imageUrl: true, updatedAt: true } as const
  const loaded = await withStatementTimeout(SCAN_STATEMENT_TIMEOUT_MS, (db) => db.event.findMany({
    where: {
      source: { in: Object.keys(LOCAL_IMPORT_SOURCES) },
      date: { gte: since },
      duplicateOfId: null,
      status: 'SCHEDULED',
      city: { in: CITIES.map((c) => c.name) },
      ...(cursor ? { updatedAt: { gt: cursor } } : {}),
    },
    select: narrow,
    orderBy: cursor ? { updatedAt: 'asc' } : { date: 'asc' },
    take: cursor ? 2000 : 20000,
  }))
  console.log('[local-import] scan:', loaded.length, 'rows read,', cursor ? `cursor ${cursor.toISOString()}` : 'full scan')
  const rows: Row[] = loaded.map((row) => ({ ...row, description: null, imageUrl: row.imageUrl ?? null }))

  let skipped = 0
  const groups = new Map<string, Row[]>()
  const kept: Row[] = []
  for (const r of rows) {
    const text = `${r.title} ${r.venueName}`
    const ok = (r.source === 'curated' || LOCAL_RX.test(r.title)) && !SKIP_RX.test(text) && isTimeStr(r.time) && isTimeStr(r.endTime) && r.endTime! > r.time!
    if (!ok) { skipped++; continue }
    kept.push(r)
    const g = `${r.source}|${r.city}|${r.title.toLowerCase()}|${r.venueName.toLowerCase()}`
    groups.set(g, [...(groups.get(g) ?? []), r])
  }
  if (kept.length) {
    const descriptions = await withStatementTimeout(SCAN_STATEMENT_TIMEOUT_MS, (db) => db.event.findMany({
      where: { id: { in: kept.map((row) => row.id) } },
      select: { id: true, description: true },
    }))
    const byId = new Map(descriptions.map((row) => [row.id, row.description]))
    for (const row of kept) row.description = byId.get(row.id) ?? null
  }
  console.log('[local-import] described:', kept.length, 'kept rows,', skipped, 'skipped')

  // Weekly runs (same weekday, 7 days apart) become one recurring listing; everything else stays one-off.
  const drafts: Draft[] = []
  for (const [g, list] of groups) {
    const byDow = new Map<number, Row[]>()
    list.forEach((r) => { const d = r.date.getUTCDay(); byDow.set(d, [...(byDow.get(d) ?? []), r]) })
    for (const [dow, rs] of byDow) {
      const dates = [...new Set(rs.map((r) => r.date.toISOString().slice(0, 10)))].sort()
      const weekly = dates.length >= 2 && dates.every((d, i) => i === 0 || diffDays(dates[i - 1], d) === 7)
      if (weekly) {
        drafts.push({ row: rs[0], startDate: dates[0], endDate: null, recurrence: 'WEEKLY', recurUntil: dates[dates.length - 1], sourceKey: `import:${key(g, String(dow))}` })
      } else {
        for (const r of rs) {
          const start = r.date.toISOString().slice(0, 10)
          const end = r.endDate ? r.endDate.toISOString().slice(0, 10) : null
          const span = end && end > start && diffDays(start, end) < MAX_SPAN_DAYS ? end : null
          // Keyed by the event's last day, not the board row id: multi-day events whose start date rolls forward each refresh stay one listing.
          drafts.push({ row: r, startDate: start, endDate: span, recurrence: 'NONE', recurUntil: null, sourceKey: `import:${key(g, 'once', end && end > start ? end : start)}` })
        }
      }
    }
  }

  // Same key twice in one run (e.g. several board rows for one multi-day event): keep the earliest start.
  const unique = new Map<string, Draft>()
  for (const d of drafts) if (!unique.has(d.sourceKey)) unique.set(d.sourceKey, d)
  console.log('[local-import] drafts:', drafts.length, 'built,', unique.size, 'unique')

  let upserted = 0
  let attempted = 0
  let stoppedEarly = false
  for (const d of unique.values()) {
    if (yieldIfBudget('local import')) { stoppedEarly = true; break }
    const r = d.row
    if (lastDate(d) < todayIn(cityDef(r.city).tz)) { skipped++; continue }
    const place = splitAddress(r.venueName, r.venueAddress, r.suburb ?? r.city)
    const picture = boardPicture(r)
    const data = {
      title: sanitizeDbText(r.title, 120), category: categoryFor(r.title),
      description: sanitizeDbText(r.description?.trim() || r.title, 2000),
      address: sanitizeDbText(place.address, 200), suburb: sanitizeDbText(place.suburb, 80), postcode: place.postcode, city: r.city,
      lat: r.latitude, lng: r.longitude, addressVerified: r.latitude != null && r.longitude != null,
      startDate: d.startDate, endDate: d.endDate, startTime: r.time!, endTime: r.endTime!,
      recurrence: d.recurrence, recurUntil: d.recurUntil,
      priceNote: r.isFree ? 'Free' : sanitizeDbText(r.price, 60) || null,
      organiserName: sanitizeDbText(r.organiserName || r.venueName, 120),
      contactEmail: '', websiteUrl: sanitizeDbUrl(r.ticketUrl || r.organiserUrl, 500),
      sourceName: LOCAL_IMPORT_SOURCES[r.source], sourceKey: d.sourceKey,
      expiresAt: new Date(`${addDaysStr(lastDate(d), 1)}T14:00:00Z`),
      ...(picture ? { sourceImageUrl: picture } : {}),
    }
    try {
      const existing = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findFirst({ where: { sourceKey: d.sourceKey }, select: { id: true, status: true } }))
        ?? await adoptable(data.title, data.suburb, data.city, data.startTime, d)
      if (existing) {
        // Moderation decisions (rejected/removed/back in review) always stick.
        await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.update({ where: { id: existing.id }, data }))
      } else {
        await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.create({ data: { ...data, status: 'APPROVED', flags: ['IMPORTED'] } }))
      }
      upserted++
    } catch (e: any) {
      skipped++
      console.error('[local-import] failed for', r.id, e?.message)
    }
    attempted++
    if (attempted % 25 === 0) console.log('[local-import] upsert progress:', attempted, 'of', unique.size, `(${upserted} upserted)`)
  }
  // The dedupe tail is gated on the budget like the loop above: linking
  // copies is resumable (unlinked groups stay unlinked for the next run),
  // so a run out of time skips it instead of holding the invocation.
  let dedupeStopped = false
  if (yieldIfBudget('local import dedupe')) {
    dedupeStopped = true
    console.log('[local-import] dedupe skipped: time budget reached')
  } else {
    await dedupeLocalListings().catch((e) => console.error('[local-import] dedupe failed', e?.message))
    // The dedupe's own brake may have cut its linking short; if the budget
    // is gone by the time it returns, count the run as stopped too, so the
    // cursor below is held and the scan is retried next run.
    if (sourceOverBudget()) dedupeStopped = true
  }
  if (!stoppedEarly && !dedupeStopped) {
    const cap = cursor ? 2000 : 20000
    const mark = loaded.length >= cap
      ? loaded.reduce((max, row) => (row.updatedAt > max ? row.updatedAt : max), loaded[0].updatedAt)
      : started
    if (loaded.length || !cursor) {
      await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, () => writeJobCursor('localImport', loaded.length ? mark : started)).catch((err) => console.error('[local-import] watermark write failed', (err as { message?: string })?.message))
    }
  }
  console.log('[local-import] rows read', loaded.length, 'described', kept.length, 'cursor', cursor?.toISOString() ?? 'full')
  return { upserted, skipped, rowsRead: loaded.length + kept.length }
}

/**
 * The picture the import stores: the board row's own image, when it is a
 * real, non-expiring source picture — and nothing else. The import used
 * to fetch the listing page here for a better picture (the page's
 * og:image, or a Humanitix bannerImage), but that fetch is an
 * unbounded-peer await: a third-party server can accept the connection
 * and never finish answering, and every rescue in this stack is a
 * same-sandbox timer. On 2026-11-29 the 16:25 run stalled on exactly
 * this await and not one timer fired again before the platform's 300s
 * kill. Page-picture discovery lives in the image pass, within limits
 * this change accepts: discoverMissingImages fills the board row's
 * imageUrl from its listing page in its own invocation — only for rows
 * with no image yet, a ticket link and no image lock — and a later
 * import run stores what it found. That path is slow (the pass runs
 * inside a short budget race each finalize, and a missed page retries
 * after days, not minutes), it uses the page's share image rather than
 * a Humanitix bannerImage, and it never reaches a row whose board
 * image exists but is unusable here (a stock URL, an expiring
 * presigned link) or whose only page is its organiser URL: those
 * listings keep the holding image until ingest itself replaces the
 * row's image. Until any of that lands, the listing renders with the
 * holding image, as a listing whose row has no picture always has.
 */
function boardPicture(row: Row): string | null {
  const direct = usableSourceImage(row.imageUrl)
  return direct && !imageWillExpire(direct) ? direct : null
}

const windowFor = (city: string) => { const t = todayIn(cityDef(city).tz); return [t, addDaysStr(t, 180)] as const }
const sharesDate = (a: RecurringShape, b: RecurringShape, city: string) => {
  const [from, to] = windowFor(city)
  const mine = new Set(occurrences(a, from, to))
  return occurrences(b, from, to).some((x) => mine.has(x))
}

/** An earlier import of the same event (old per-row key) is reused instead of creating another copy. */
async function adoptable(title: string, suburb: string, city: string, startTime: string, d: Draft) {
  const rows = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findMany({
    where: { title, city, startTime, recurrence: d.recurrence, duplicateOfId: null, flags: { has: 'IMPORTED' } },
    select: { id: true, status: true, title: true, suburb: true, city: true, startDate: true, endDate: true, recurrence: true, recurUntil: true },
    orderBy: { updatedAt: 'desc' }, take: 20,
  }))
  const k = localDupKey({ title, suburb, city })
  return rows.find((x) => localDupKey(x) === k && sharesDate(x, d, city)) ?? null
}

/**
 * Hides repeat copies of the same live listing (same title, suburb, city and start time on a shared date).
 * Organiser submissions win over imports, then the most recently refreshed row. Copies are linked via duplicateOfId, never deleted.
 */
export async function dedupeLocalListings(): Promise<number> {
  const rows = await withStatementTimeout(SCAN_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findMany({
    where: { status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() } },
    select: { id: true, title: true, suburb: true, city: true, startTime: true, startDate: true, endDate: true, recurrence: true, recurUntil: true, sourceName: true, updatedAt: true },
    take: 5000,
  }))
  const groups = new Map<string, typeof rows>()
  for (const r of rows) { const k = `${localDupKey(r)}|${r.startTime}`; groups.set(k, [...(groups.get(k) ?? []), r]) }
  const links = new Map<string, string[]>()
  for (const list of groups.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => Number(a.sourceName != null) - Number(b.sourceName != null) || b.updatedAt.getTime() - a.updatedAt.getTime())
    const kept: typeof rows = []
    for (const r of list) {
      const twin = kept.find((k) => sharesDate(k, r, r.city))
      if (twin) links.set(twin.id, [...(links.get(twin.id) ?? []), r.id])
      else kept.push(r)
    }
  }
  console.log('[local-import] dedupe:', rows.length, 'approved listings,', links.size, 'duplicate groups')
  let n = 0
  let linked = 0
  for (const [canon, ids] of links) {
    // Internal brake: linking is idempotent and resumable, so a run out of
    // budget stops here and leaves the remaining groups for the next run
    // instead of running a sequential update per group without limit.
    if (yieldIfBudget('local dedupe')) {
      console.log('[local-import] dedupe stopped at time budget:', linked, 'of', links.size, 'groups linked')
      break
    }
    const res = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.updateMany({ where: { id: { in: ids } }, data: { duplicateOfId: canon } }))
    n += res.count
    linked++
  }
  console.log('[local-import] dedupe finished:', n, 'copies linked')
  return n
}
