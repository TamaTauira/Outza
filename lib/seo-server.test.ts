import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireVariantFill, cadencePayloadUsable, guideIndexable, payloadComputedAt, presentLandingData, releaseVariantFill, runBoundedWorkers, trimLandingPayloadForCache, VARIANT_FILL_PER_CITY_CAP, cityCoolingDown, clearFillCooldown, clearNegativeFill, degradedLandingData, guideModelMemoValue, landingFallbackEligible, landingMemoValue, NEGATIVE_FILL_COOLDOWN_MS, negativeFillCoolingDown, noteNegativeFill, PAGE_RESOLVE_DEADLINE_MS, pickCadenceFallback, topicTotalMemoValue, withReadDeadline, degradedLandingResult, eventJsonLd, FILL_SATURATION_COOLDOWN_MS, fillCoolingDown, guideListMode, guideStructuredData, inTotalsWarmContext, LANDING_EVENTS_DEADLINE_MS, LANDING_RENDER_DEADLINE_MS, normTitle, noteCitySaturation, noteFillSaturation, presentLocalListings, renderDeadlineAt, RenderFillRefusedError, runWithRenderDeadline, runWithTotalsScanBudget, scanInChunks, scanTotalsInChunks, scanTotalsInOneStatement, shapeLandingEvents, shapeLandingRows, SuburbScanTruncatedError, SUBURB_TOTALS_MEMO_MAX_AGE_MS, suburbCountsFromRows, suburbGuideTotalsFromRows, suburbLinkCount, totalsScanCursorWhere, totalsScanStatementTimeoutMs, suburbFallbackDayKeys, suburbListRows, pickSuburbFallback, suburbTotalsFallback, suburbTotalsResult, TOTALS_SCAN_STATEMENT_TIMEOUT_MS, TOTALS_WARM_STATEMENT_TIMEOUT_MS, WARMED_READ_REVALIDATE_SECONDS, CADENCE_READ_REVALIDATE_SECONDS, type LandingEvent, type LandingLocal, type LocalRow, type SuburbCountRow, type TotalsScanCursor } from './seo-server'
import { cityDef } from './cities'
import { isDbSaturation } from './db-guard'
import { isLandingSuburb, namesAnotherTown, slugify } from './seo'

const sydney = cityDef('Sydney')
const hobart = cityDef('Hobart')

test('scanInChunks walks the whole set in board-sized chunks', async () => {
  const all = Array.from({ length: 650 }, (_, i) => i)
  const calls: number[] = []
  const { rows, truncated } = await scanInChunks(async (skip, take) => {
    calls.push(skip)
    return all.slice(skip, skip + take)
  })
  assert.equal(rows.length, 650)
  assert.equal(truncated, false)
  assert.deepEqual(calls, [0, 300, 600], 'chunks are the board scan size, stopping at the first short chunk')
})

test('scanInChunks flags a capped scan instead of passing a partial count as exact', async () => {
  const { rows, truncated } = await scanInChunks(async (_skip, take) => Array.from({ length: take }, () => 1))
  assert.equal(truncated, true)
  assert.equal(rows.length, 60_000, 'the cap is the board exact-gather cap')
})

type FakeRow = { id: string; date: Date; time: string | null }
const fakeRow = (id: string, dateKey: string, time: string | null): FakeRow => ({ id, date: new Date(`${dateKey}T00:00:00.000Z`), time })

/** Interpret the where fragment totalsScanCursorWhere builds, against a fake row. */
const matchesCursorWhere = (row: FakeRow, where: unknown): boolean => {
  const w = where as Record<string, unknown>
  if (Array.isArray(w.OR)) return w.OR.some((part) => matchesCursorWhere(row, part))
  return Object.entries(w).every(([field, cond]) => {
    const value = (row as unknown as Record<string, unknown>)[field]
    if (cond === null) return value === null
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime()
    if (typeof cond === 'object' && cond !== null && 'gt' in cond) {
      const gt = (cond as { gt: unknown }).gt
      if (value === null || value === undefined) return false
      if (value instanceof Date && gt instanceof Date) return value.getTime() > gt.getTime()
      return (value as string) > (gt as string)
    }
    return value === cond
  })
}

/** A fetcher over a fixture already in scan order, seeking by the real cursor fragment. */
const keysetFetch = (all: FakeRow[]) => async (after: TotalsScanCursor | null, take: number): Promise<FakeRow[]> => {
  const rest = after ? all.filter((r) => matchesCursorWhere(r, totalsScanCursorWhere(after))) : all
  return rest.slice(0, take)
}

test('totalsScanCursorWhere names exactly the rows after the cursor', () => {
  const at = (time: string | null, id: string) => totalsScanCursorWhere({ date: new Date('2027-03-05T00:00:00.000Z'), time, id })
  const timed = at('19:00', 'b0010')
  const probes: Array<[FakeRow, boolean, string]> = [
    [fakeRow('z9', '2027-03-06', null), true, 'a later date is after any cursor on an earlier one'],
    [fakeRow('a1', '2027-03-04', '23:00'), false, 'an earlier date is never after'],
    [fakeRow('b0011', '2027-03-05', '19:00'), true, 'the same (date, time) slot continues by id'],
    [fakeRow('b0009', '2027-03-05', '19:00'), false, 'the same slot does not revisit earlier ids'],
    [fakeRow('c1', '2027-03-05', '20:00'), true, 'a later time on the date is after'],
    [fakeRow('c2', '2027-03-05', '18:00'), false, 'an earlier time on the date is not'],
    [fakeRow('c3', '2027-03-05', null), true, 'untimed rows sort after every timed row on the date'],
    [fakeRow('b0010', '2027-03-05', '19:00'), false, 'the cursor row itself is not after itself'],
  ]
  for (const [row, want, why] of probes) assert.equal(matchesCursorWhere(row, timed), want, why)
  const untimed = at(null, 'c0010')
  const untimedProbes: Array<[FakeRow, boolean, string]> = [
    [fakeRow('z9', '2027-03-06', '08:00'), true, 'a later date is after an untimed cursor'],
    [fakeRow('c0011', '2027-03-05', null), true, 'untimed rows continue among themselves by id'],
    [fakeRow('c0009', '2027-03-05', null), false, 'an untimed cursor does not revisit earlier untimed ids'],
    [fakeRow('b9', '2027-03-05', '23:59'), false, 'every timed row on the date sorts before an untimed cursor'],
    [fakeRow('c0010', '2027-03-05', null), false, 'the untimed cursor row itself is not after itself'],
  ]
  for (const [row, want, why] of untimedProbes) assert.equal(matchesCursorWhere(row, untimed), want, why)
})

test('scanTotalsInChunks walks the whole set in board-sized chunks, across tie and untimed boundaries', async () => {
  // Built in scan order: 290 timed rows on day one; a 40-row tie group
  // at one time straddling the first chunk boundary (rows 291–330);
  // the date's untimed rows; then a second date. The walk must return
  // exactly this sequence — the same rows in the same order the offset
  // walk returned — crossing each boundary by cursor, not by count.
  const all: FakeRow[] = []
  for (let i = 1; i <= 290; i++) all.push(fakeRow(`a${String(i).padStart(4, '0')}`, '2027-03-05', '08:00'))
  for (let i = 1; i <= 40; i++) all.push(fakeRow(`b${String(i).padStart(4, '0')}`, '2027-03-05', '19:00'))
  for (let i = 1; i <= 25; i++) all.push(fakeRow(`c${String(i).padStart(4, '0')}`, '2027-03-05', null))
  for (let i = 1; i <= 320; i++) all.push(fakeRow(`d${String(i).padStart(4, '0')}`, '2027-03-06', '09:00'))
  let calls = 0
  const fetch = keysetFetch(all)
  const { rows, truncated } = await scanTotalsInChunks(async (after, take) => {
    calls++
    return fetch(after, take)
  })
  assert.equal(truncated, false)
  assert.equal(calls, 3, 'two full chunks and a short one, then the walk stops')
  assert.deepEqual(rows.map((r) => r.id), all.map((r) => r.id), 'the keyset walk returns the offset walk’s set, in the offset walk’s order')
})

test('scanTotalsInChunks crosses a chunk boundary inside the untimed rows', async () => {
  // 290 timed rows then 30 untimed rows on day one: the first chunk
  // ends ten rows into the untimed group, so the second chunk is
  // fetched under an untimed cursor — the walk transition the
  // fragment's null branch exists for.
  const all: FakeRow[] = []
  for (let i = 1; i <= 290; i++) all.push(fakeRow(`a${String(i).padStart(4, '0')}`, '2027-03-05', '08:00'))
  for (let i = 1; i <= 30; i++) all.push(fakeRow(`c${String(i).padStart(4, '0')}`, '2027-03-05', null))
  for (let i = 1; i <= 100; i++) all.push(fakeRow(`d${String(i).padStart(4, '0')}`, '2027-03-06', '09:00'))
  let calls = 0
  const fetch = keysetFetch(all)
  const { rows, truncated } = await scanTotalsInChunks(async (after, take) => {
    calls++
    return fetch(after, take)
  })
  assert.equal(truncated, false)
  assert.equal(calls, 2, 'one full chunk ending inside the untimed group, then the rest')
  assert.deepEqual(rows.map((r) => r.id), all.map((r) => r.id), 'the walk crosses the untimed boundary without losing or repeating a row')
})

test('scanTotalsInChunks on an empty set fetches once and reports no truncation', async () => {
  let calls = 0
  const { rows, truncated } = await scanTotalsInChunks(async () => {
    calls++
    return [] as FakeRow[]
  })
  assert.equal(calls, 1)
  assert.deepEqual(rows, [])
  assert.equal(truncated, false)
})

test('scanTotalsInChunks flags a capped walk instead of passing a partial count as exact', async () => {
  let n = 0
  const { rows, truncated } = await scanTotalsInChunks(async (_after, take) =>
    Array.from({ length: take }, () => fakeRow(`x${String(++n).padStart(6, '0')}`, '2027-03-05', null)))
  assert.equal(truncated, true)
  assert.equal(rows.length, 60_000, 'the cap is the board exact-gather cap, as in the offset walk')
})

test('scanTotalsInOneStatement fetches the whole set in a single statement', async () => {
  const all = Array.from({ length: 650 }, (_, i) => i)
  const calls: number[] = []
  const { rows, truncated } = await scanTotalsInOneStatement(async (take) => {
    calls.push(take)
    return all.slice(0, take)
  })
  assert.deepEqual(calls, [60_001], 'one fetch, sized one past the cap so a capped set is visible in the return')
  assert.equal(rows.length, 650)
  assert.equal(truncated, false)
})

test('scanTotalsInOneStatement flags the cap exactly where the walk does', async () => {
  // The walk flags a set that REACHES the cap: a set of exactly
  // BOARD_SCAN_MAX_RAW rows ends on a full chunk, so the walk cannot
  // tell it from an over-cap set and calls both partial. The
  // one-statement scan asks for one row past the cap and must flag
  // the same boundary — at the cap and over it, never under it.
  const atSize = (size: number) => scanTotalsInOneStatement(async (take) => Array.from({ length: Math.min(take, size) }, () => null))
  const under = await atSize(59_999)
  assert.equal(under.truncated, false)
  assert.equal(under.rows.length, 59_999)
  const at = await atSize(60_000)
  assert.equal(at.truncated, true, 'a set exactly at the cap is partial, as the walk flags it')
  assert.equal(at.rows.length, 60_000)
  const over = await atSize(60_005)
  assert.equal(over.truncated, true)
  assert.equal(over.rows.length, 60_000, 'a capped return carries the cap, as the walk’s does')
})

test('the one-statement totals scan returns the walk’s rows and the walk’s totals', async () => {
  // The totals fill reads its set through scanTotalsInOneStatement;
  // the printed totals must be the walk's totals, so over one fixture
  // set the two fetches must return the same rows in the same order
  // and shape to the same totals. The fixtures span four chunks (so
  // the walk really walks: a chunk ends inside the untimed group, so
  // the walk crosses the timed/untimed boundary of one date by the
  // fragment's null branch), and carry the rows the shaping drops or
  // collapses: a past row, a duplicate showing, a title naming
  // another day, an other-state address, and a row filed under the
  // city itself, which no suburb counts.
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima', 'metro', 'nectar', 'ocean', 'piano', 'quartz', 'river', 'solar', 'tango', 'urban', 'velvet', 'wagon', 'xenon', 'yellow', 'zephyr', 'anchor', 'beacon', 'cobalt', 'dagger']
  const all: SuburbCountRow[] = []
  let seq = 0
  const nextId = () => `r${String(seq++).padStart(4, '0')}`
  all.push(sub({ id: nextId(), title: 'Old Show', date: new Date('2020-01-03T00:00:00Z'), time: '19:00' }))
  let i = 0
  for (let d = 0; d < 26; d++) {
    const date = new Date(Date.UTC(2027, 2, 5 + d))
    for (let j = 0; j < 25; j++, i++) {
      all.push(sub({
        id: nextId(), title: `Show ${i}`, date, time: '19:00', venueName: `Venue ${words[j]}`,
        suburb: i % 2 ? 'Enmore' : 'Newtown',
        venueAddress: i % 2 ? '118-132 Enmore Rd, Enmore NSW 2042' : '1 King St, Newtown NSW 2042',
      }))
    }
  }
  for (let j = 0; j < 10; j++) {
    all.push(sub({ id: nextId(), title: `Show T${j}`, date: new Date('2027-04-02T00:00:00Z'), time: '09:00', venueName: `Venue ${words[j]}`, suburb: 'Newtown', venueAddress: '1 King St, Newtown NSW 2042' }))
  }
  // The untimed titles are word pairs, not numbered: sameShowing
  // treats one core title containing another as the same showing,
  // so 'Show U3' and 'Show U33' at one venue would collapse — a
  // fixture artefact, not a fetch difference. A base-30 word pair
  // keeps all 260 titles distinct under every collapse test.
  for (let j = 0; j < 260; j++) {
    all.push(sub({ id: nextId(), title: `Show ${words[j % words.length]} ${words[Math.floor(j / words.length) % words.length]}`, date: new Date('2027-04-02T00:00:00Z'), time: null, venueName: `Venue ${words[j % words.length]}`, suburb: 'Enmore' }))
  }
  const lastDay = new Date('2027-04-03T00:00:00Z')
  all.push(sub({ id: nextId(), title: 'Far Away', date: lastDay, time: '18:00', venueName: 'Forum Melbourne', venueAddress: '154 Flinders St, Melbourne VIC 3000', suburb: 'Newtown' }))
  all.push(sub({ id: nextId(), title: 'City Show', date: lastDay, time: '19:00', venueName: 'Town Hall', venueAddress: '483 George St, Sydney NSW 2000', suburb: 'Sydney' }))
  all.push(sub({ id: nextId(), title: 'Encore Night', date: lastDay, time: '20:00', venueName: 'The Warren', suburb: 'Enmore' }))
  all.push(sub({ id: nextId(), title: 'Encore Night', date: lastDay, time: '20:00', venueName: 'The Warren', suburb: 'Enmore', ticketUrl: 'https://example.com/tickets' }))
  all.push(sub({ id: nextId(), title: 'Encore Night 7 November', date: lastDay, time: '21:00', venueName: 'Solo Room', suburb: 'Newtown' }))

  let walkCalls = 0
  const fetch = keysetFetch(all as unknown as FakeRow[])
  const walk = await scanTotalsInChunks(async (after, take) => {
    walkCalls++
    return (await fetch(after, take)) as unknown as SuburbCountRow[]
  })
  let oneCalls = 0
  const one = await scanTotalsInOneStatement(async (take) => {
    oneCalls++
    return all.slice(0, take)
  })
  assert.equal(oneCalls, 1, 'the fill’s set is one statement')
  assert.equal(walkCalls, 4, 'the fixture set spans four chunks, so the walk really walks')
  assert.equal(walk.truncated, false)
  assert.equal(one.truncated, false)
  assert.deepEqual(one.rows.map((r) => r.id), walk.rows.map((r) => r.id), 'same rows, in the scan’s order')

  const locals = [loc({ id: 'l1', title: 'Show 2' }), loc({ id: 'l2' })]
  const fromWalk = suburbGuideTotalsFromRows(walk.rows, locals, sydney, 1)
  const fromOne = suburbGuideTotalsFromRows(one.rows, locals, sydney, 1)
  assert.deepEqual(fromOne, fromWalk, 'the totals the fill prints are the walk’s totals')
  assert.deepEqual(fromOne, [
    { name: 'Enmore', slug: 'enmore', count: 586 },
    { name: 'Newtown', slug: 'newtown', count: 336 },
  ], 'duplicates collapsed, past, title-mismatched and other-state rows dropped, the city-suburb row uncounted, one local deduped against a shaped title and one counted')
})

test('a truncated guide gather returns the degraded result, not the partial shaped count', () => {
  // landingEvents returns this when its gather is capped — the same
  // shape its DB-saturation catch returns — because every guide surface
  // prints a positive total as exact (the headline and mobile count
  // lines, "Showing the next N of TOTAL", the meta description, the FAQ
  // facts, JSON-LD numberOfItems) and none of them suppress a number on
  // the degraded flag alone.
  const r = degradedLandingResult('2027-03-05', null)
  assert.equal(r.degraded, true)
  assert.equal(r.total, 0, 'no total, so no surface can print the partial count as fact')
  assert.deepEqual(r.events, [])
  assert.equal(r.titles.size, 0)
  assert.equal(r.from, '2027-03-05')
  assert.equal(r.to, null)
})

test('landingData drops the printed total when the events gather degraded', () => {
  // The page total is the events total plus the page's local arm.
  // When the events gather degraded, its count is unverified, and
  // the local arm's count alone must not be printed as the page's
  // total — the page renders (listings included) with the total
  // dropped to the zero every total surface suppresses on (owner,
  // 2026-12-02). Pin the composition at source level, the way the
  // topicTotal cache pin below does: landingData itself needs the
  // database, so its arithmetic is what can be pinned here.
  const src = readFileSync(new URL('./seo-server.ts', import.meta.url), 'utf8')
  const start = src.indexOf('async function gatherLandingData')
  assert.notEqual(start, -1, 'seo-server.ts: gatherLandingData is where this test expects it')
  const region = src.slice(start, src.indexOf('export const lastRefreshAt', start))
  assert.match(region, /total: ev\.degraded \? 0 : ev\.total \+ local\.length/, 'a degraded gather drops the combined total; a verified one keeps events + local')
  assert.match(region, /degraded: ev\.degraded/, 'the degraded flag still reaches the page, so robots and the list section keep their failed-read treatment')
})

test('guide structured data states no numberOfItems for a dropped total', () => {
  // A dropped total is 0 with the page's listings still listed (a
  // degraded gather whose local arm answered). The ItemList must
  // omit numberOfItems rather than state 0 beside its items; a
  // verified total states its number exactly as before.
  const base = {
    origin: 'https://example.test', path: '/sydney/events', heading: 'Events in Sydney', description: 'blurb',
    city: sydney, crumbs: [], events: [] as LandingEvent[], local: [loc()], refreshed: null, facts: [],
  }
  const dropped = guideStructuredData({ ...base, total: 0 }) as Array<Record<string, any>>
  const droppedList = dropped.find((n) => n['@type'] === 'CollectionPage')?.mainEntity
  assert.ok(droppedList, 'the ItemList still lists the page’s listings')
  assert.equal(droppedList.itemListElement.length, 1)
  assert.ok(!('numberOfItems' in droppedList), 'no numberOfItems is stated for a dropped total')
  const verified = guideStructuredData({ ...base, total: 7 }) as Array<Record<string, any>>
  const verifiedList = verified.find((n) => n['@type'] === 'CollectionPage')?.mainEntity
  assert.equal(verifiedList?.numberOfItems, 7, 'a verified total states its number as before')
})

test('a truncated suburb scan is a distinct fail-safe from DB saturation', () => {
  const err = new SuburbScanTruncatedError('Sydney')
  assert.match(err.message, /Sydney/)
  assert.equal(isDbSaturation(err), false, 'the truncation fail-safe is not the saturation one: partial counts are discarded, not served')
})

const ev = (over: Record<string, unknown> = {}): LandingEvent => ({
  id: 'a', title: 'Gig Night', date: new Date('2027-03-05T00:00:00Z'), endDate: null, time: '19:00', endTime: null,
  venueName: 'Enmore Theatre', venueAddress: '118-132 Enmore Rd, Enmore NSW 2042', suburb: 'Enmore',
  category: 'Music', subTags: [], isLGBTI: false, isFree: false, price: null, priceMin: null, priceMax: null,
  imageUrl: null, ticketUrl: null, status: 'SCHEDULED', latitude: null, longitude: null,
  organiserName: null, organiserUrl: null, city: 'Sydney', source: 'ticketmaster', sources: [],
  lastVerifiedAt: null, statusSource: null, duplicateOfId: null,
  ...over,
} as unknown as LandingEvent)

test('the guide total counts shaped rows: duplicates collapse, past, mis-filed and title-mismatched rows drop', () => {
  // landingEvents' total is the length of this shaped sequence and the
  // page is a slice of it, so the printed total can never exceed what
  // the list can show (the guide counterpart of the board's E2E-17 fix).
  const shaped = shapeLandingEvents([
    ev({ id: 'a' }),
    ev({ id: 'b' }),
    ev({ id: 'c', venueName: 'The Vanguard', title: 'Other Gig' }),
    ev({ id: 'd', title: 'Old Gig', date: new Date('2020-01-03T00:00:00Z') }),
    ev({ id: 'e', title: 'Far Away', venueName: 'Forum Melbourne', venueAddress: '154 Flinders St, Melbourne VIC 3000', suburb: 'Melbourne' }),
    ev({ id: 'f', title: 'Gig Night 7 November' }),
  ], sydney)
  assert.deepEqual(shaped.map((e) => e.id), ['a', 'c'], 'one row per showing; the past, other-state and wrong-date rows are not counted')
})

const sub = (over: Record<string, unknown> = {}): SuburbCountRow => ({
  id: 'a', title: 'Gig Night', date: new Date('2027-03-05T00:00:00Z'), endDate: null, time: '19:00', endTime: null,
  endsAt: null, allDay: false, venueName: 'Enmore Theatre', venueAddress: '118-132 Enmore Rd, Enmore NSW 2042',
  suburb: 'Enmore', city: 'Sydney', ticketUrl: null, source: 'ticketmaster', description: null,
  ...over,
} as unknown as SuburbCountRow)

test('suburb counts count showings the suburb page can show, not stored rows', () => {
  const counts = suburbCountsFromRows([
    sub({ id: 'a' }),
    sub({ id: 'b' }),
    sub({ id: 'c', title: 'Other Gig', venueName: 'The Vanguard' }),
    sub({ id: 'f', suburb: 'enmore', title: 'Third Gig', venueName: 'The Warren' }),
    sub({ id: 'd', suburb: 'newtown', title: 'Solo Show', venueName: 'King Street Theatre' }),
    sub({ id: 'e', suburb: 'Newtown', title: 'Past Show', date: new Date('2020-01-03T00:00:00Z') }),
  ], sydney, 1)
  assert.deepEqual(counts, [
    { name: 'Enmore', slug: 'enmore', count: 3 },
    { name: 'newtown', slug: 'newtown', count: 1 },
  ], 'duplicate showings collapse, casing variants share a slug, and the past row is not counted')
  assert.deepEqual(suburbCountsFromRows([sub({ id: 'a' })], sydney, 3), [], 'the minimum still applies to the shaped count')
})

test('suburb counts group exactly the rows the shared shaping core keeps', () => {
  const rows = [
    sub({ id: 'a' }),
    sub({ id: 'b' }),
    sub({ id: 'c', title: 'Other Gig', venueName: 'The Vanguard' }),
    sub({ id: 'd', suburb: 'Newtown', title: 'Solo Show', venueName: 'King Street Theatre' }),
    sub({ id: 'e', suburb: 'Newtown', title: 'Past Show', date: new Date('2020-01-03T00:00:00Z') }),
    sub({ id: 'f', suburb: 'Melbourne', title: 'Far Away', venueName: 'Forum Melbourne', venueAddress: '154 Flinders St, Melbourne VIC 3000' }),
    sub({ id: 'g', title: 'Gig Night 7 November' }),
    sub({ id: 'h', suburb: 'Sydney', title: 'City Show', venueName: 'City Recital Hall', venueAddress: '2 Angel Place, Sydney NSW 2000' }),
  ]
  // The expected counts are derived from the shared core itself, grouped
  // the way suburbCountsFromRows documents (landing suburbs only, by
  // slug, minimum applied): the core drops the past row, the other-state
  // row and the title/date-mismatched row, collapses the duplicate
  // showing, and keeps the city-named row that is not a landing suburb.
  // If the count path ever re-inlines its own drops and collapse and
  // they drift from the core, this fails.
  const kept = shapeLandingRows(rows, sydney)
  const bySlug = new Map<string, { name: string; slug: string; count: number }>()
  for (const r of kept) {
    if (!isLandingSuburb(r.suburb, sydney)) continue
    const slug = slugify(r.suburb)
    const cur = bySlug.get(slug)
    bySlug.set(slug, { name: cur?.name ?? r.suburb, slug, count: (cur?.count ?? 0) + 1 })
  }
  const expected = [...bySlug.values()].filter((c) => c.count >= 1).sort((a, b) => b.count - a.count)
  assert.deepEqual(expected.map((c) => [c.slug, c.count]), [['enmore', 2], ['newtown', 1]], 'the core kept the collapsed Enmore pair plus one, and the Newtown solo')
  assert.deepEqual(suburbCountsFromRows(rows, sydney, 1), expected, 'the count path counts the shared core’s rows, grouped by suburb slug')
})

test('guide list section: a failed read omits the section instead of claiming an empty city', () => {
  // The degraded result is what landingEvents returns when the gather is
  // capped or the DB is saturated: no listings and no total. GuideLanding
  // must not dress that in the "It's quiet" empty state — a load failure
  // is not an empty city — so the section is omitted for that render.
  const r = degradedLandingResult('2027-03-05', null)
  assert.equal(guideListMode({ events: r.events.length, local: 0, total: r.total, degraded: r.degraded }), 'omitted')
  assert.equal(guideListMode({ events: 0, local: 0, total: 0, degraded: true }), 'omitted')
})

test('guide list section: a successful read that found nothing keeps the empty state', () => {
  assert.equal(guideListMode({ events: 0, local: 0, total: 0, degraded: false }), 'empty')
  assert.equal(guideListMode({ events: 0, local: 0, total: 0 }), 'empty', 'an absent degraded flag is a successful read')
})

test('guide list section: any listings render as a list, even if the read also degraded', () => {
  assert.equal(guideListMode({ events: 3, local: 0, total: 3, degraded: false }), 'list')
  assert.equal(guideListMode({ events: 0, local: 2, total: 2, degraded: false }), 'list')
  assert.equal(guideListMode({ events: 3, local: 0, total: 3, degraded: true }), 'list', 'what a degraded read still holds is shown, not hidden')
})

test('guide list section: a positive total with no listings never renders the empty state', () => {
  // The headline prints a positive total as an exact count of upcoming
  // events; the empty state claims there are none. The two must never
  // share a render, whatever produced the mismatch.
  assert.equal(guideListMode({ events: 0, local: 0, total: 10131, degraded: false }), 'omitted')
})

test('every GuideLanding call site passes its read’s degraded flag', () => {
  // The degraded prop is required by GuideLanding's props type, but no CI
  // step type-checks (next.config.js sets typescript.ignoreBuildErrors and
  // ci.yml runs only yarn test and the browser build), so a call site that
  // omits it still compiles — and renders a failed read as an empty city.
  // That is exactly how the combo pages slipped through. Pin the caller
  // set and the prop at source level: a new caller fails here until it
  // passes a real degraded value and is added to the list below.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const callers = new Map<string, string>()
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue
      const abs = join(dir, name)
      if (statSync(abs).isDirectory()) { walk(abs); continue }
      if (!/\.tsx?$/.test(name) || /\.(test|spec)\.tsx?$/.test(name) || name.endsWith('.d.ts')) continue
      const src = readFileSync(abs, 'utf8')
      if (src.includes('<GuideLanding')) callers.set(relative(root, abs).split('\\').join('/'), src)
    }
  }
  walk(root)
  assert.deepEqual([...callers.keys()].sort(), [
    'app/[city]/[topic]/page.tsx',
    'lib/combo-page.tsx',
    'lib/season-page.tsx',
  ], 'the GuideLanding caller set is exactly the topic, combo and season pages')
  for (const [path, src] of callers) {
    const start = src.indexOf('<GuideLanding')
    const block = src.slice(start, src.indexOf('/>', start))
    assert.match(block, /degraded=\{/, `${path} must pass its read’s degraded flag to GuideLanding`)
  }
})

const loc = (over: Partial<LandingLocal> = {}): LandingLocal => ({
  id: 'l1', title: 'Newtown Markets', category: 'MARKET', description: '', suburb: 'Newtown', address: '1 King St, Newtown',
  startTime: '09:00', endTime: '15:00', priceNote: null, date: '2027-03-06', schedule: 'One-off', recurring: false, organiserName: 'Sam',
  ...over,
})

test('suburb guide totals are the totals the suburb pages print: shaped events plus the page local arm', () => {
  const rows = [
    sub({ id: 'n1', suburb: 'Newtown', title: 'Gig Night', venueName: 'King Street Theatre', venueAddress: '1 King St, Newtown NSW 2042' }),
    sub({ id: 'n2', suburb: 'Newtown', title: 'Gig Night', venueName: 'King Street Theatre', venueAddress: '1 King St, Newtown NSW 2042', source: 'eventbrite' }),
    sub({ id: 'n3', suburb: 'Newtown', title: 'Solo Show', venueName: 'King Street Theatre', venueAddress: '1 King St, Newtown NSW 2042', date: new Date('2027-03-06T00:00:00Z') }),
    sub({ id: 'n4', suburb: 'Newtown', title: 'Past Show', venueName: 'King Street Theatre', venueAddress: '1 King St, Newtown NSW 2042', date: new Date('2020-01-03T00:00:00Z') }),
    sub({ id: 'n5', suburb: 'Newtown', title: 'Gig Night 7 November', venueName: 'King Street Theatre', venueAddress: '1 King St, Newtown NSW 2042' }),
    sub({ id: 'n6', suburb: 'Newtown', title: 'Far Away', venueName: 'Forum Melbourne', venueAddress: '154 Flinders St, Melbourne VIC 3000' }),
    sub({ id: 'e1' }),
    sub({ id: 'e2', suburb: 'enmore', title: 'Third Gig', venueName: 'The Warren', date: new Date('2027-03-07T00:00:00Z') }),
  ]
  const locals = [
    loc({ id: 'l1', title: 'Gig Night', suburb: 'Newtown' }),
    loc({ id: 'l2', title: 'Newtown Markets', suburb: 'Newtown' }),
    loc({ id: 'l3', title: 'Enmore Yoga', suburb: 'Enmore' }),
    loc({ id: 'l4', title: 'Far Thing', suburb: 'Melbourne' }),
  ]
  // The page side, built the way landingData builds a suburb page:
  // landingEvents' shaped rows for the suburb (the shared core, grouped
  // by slug), plus landingLocal's rows for the suburb whose title no
  // shaped event on the page already carries.
  const kept = shapeLandingRows(rows, sydney)
  const pageTotal = (slug: string) => {
    const events = kept.filter((r) => isLandingSuburb(r.suburb, sydney) && slugify(r.suburb) === slug)
    const titles = new Set(events.map((r) => normTitle(r.title ?? '')))
    const localCount = locals.filter((l) => isLandingSuburb(l.suburb, sydney) && slugify(l.suburb) === slug && !titles.has(normTitle(l.title))).length
    return events.length + localCount
  }
  assert.equal(pageTotal('newtown'), 3, 'page construction: duplicate showing collapsed, past, title-mismatched and other-state rows dropped, one local counted, the title-matching local not')
  assert.equal(pageTotal('enmore'), 3, 'page construction: two shaped events plus one local')
  // The events-only count path is the page total minus the local arm.
  assert.deepEqual(
    Object.fromEntries(suburbCountsFromRows(rows, sydney, 1).map((c) => [c.slug, c.count])),
    { enmore: 2, newtown: 2 },
    'the shaped event counts the nav total builds on',
  )
  const totals = suburbGuideTotalsFromRows(rows, locals, sydney, 1)
  assert.deepEqual(
    Object.fromEntries(totals.map((t) => [t.slug, t.count])),
    { newtown: pageTotal('newtown'), enmore: pageTotal('enmore') },
    'the nav total for a suburb equals the total its page prints',
  )
  assert.deepEqual(totals.map((t) => t.slug), ['newtown', 'enmore'], 'equal counts keep scan order (Newtown’s rows came first)')
})

test('another-town names: Hobart pages drop other Tasmanian towns, not Hobart venues (E2E-28)', () => {
  assert.equal(namesAnotherTown('Hobart', { suburb: 'Devonport' }), true)
  assert.equal(namesAnotherTown('Hobart', { suburb: 'Invermay' }), true, 'a Launceston suburb is not a Hobart suburb')
  assert.equal(namesAnotherTown('Hobart', { suburb: 'Youngtown' }), true, 'the wider Launceston suburbs are not Hobart suburbs either')
  assert.equal(namesAnotherTown('Hobart', { suburb: 'Huonville' }), true, 'the Huon Valley is not Hobart')
  assert.equal(namesAnotherTown('Hobart', { venueAddress: '1 Main St, Geeveston TAS 7116' }), true)
  assert.equal(namesAnotherTown('Hobart', { venueAddress: 'Salamanca Place, Hobart TAS 7000' }), false)
  assert.equal(namesAnotherTown('Hobart', { suburb: 'Sandy Bay' }), false)
  assert.equal(namesAnotherTown('Hobart', { venueName: 'Franklin', suburb: 'Hobart' }), false, 'a Hobart venue named Franklin is not the Huon town')
  assert.equal(namesAnotherTown('Hobart', { suburb: 'Kingston' }), false, 'Greater Hobart suburbs stay')
  // Accepted trade-off, the same one the long-standing list already
  // makes with 'stanley' and 'penguin': a Hobart VENUE named for one of
  // these towns is treated as that town. Franklin above stays safe only
  // because its name is not listed — the town of Franklin itself still
  // drops, by its 7113 postcode, when a row carries it.
  assert.equal(namesAnotherTown('Hobart', { venueName: 'Ross', suburb: 'Hobart' }), true, 'a venue named for a listed town is treated as that town — the pinned trade-off')
  assert.equal(namesAnotherTown('Sydney', { suburb: 'Devonport' }), false, 'the guard only exists for Hobart')
})

test('suburb guide totals drop a local listing from another Tasmanian town (E2E-28)', () => {
  const totals = suburbGuideTotalsFromRows([], [
    loc({ id: 'h1', title: 'Sandy Bay Market', suburb: 'Sandy Bay', address: '1 Beach Rd, Sandy Bay TAS 7005' }),
    loc({ id: 'h2', title: 'Harvest Market', suburb: 'Invermay', address: '2 Invermay Rd, Invermay TAS 7248' }),
    loc({ id: 'h3', title: 'Huon Valley Market', suburb: 'Huonville', address: '1 Main St, Huonville TAS 7109' }),
  ], hobart, 1)
  assert.deepEqual(totals.map((t) => t.slug), ['sandy-bay'], 'only the Hobart suburb prints a total')
})

test('the guide model rows take the other-town drop, like the landing shaping core (E2E-28)', () => {
  // queryGuideRows reads the database, so its drops cannot be unit-run;
  // the repo has no CI type-check either. Pin the wiring at source level,
  // the same treatment as the GuideLanding caller set above: if the guide
  // model ever loses the drop, its suburb directory links towns the
  // landing lists refuse to show, and this fails.
  const src = readFileSync(join(fileURLToPath(new URL('../', import.meta.url)), 'lib/seo-server.ts'), 'utf8')
  const start = src.indexOf('async function queryGuideRows')
  const body = src.slice(start, src.indexOf('export const GUIDE_CACHE_BYTES', start))
  assert.match(body, /namesAnotherTown\(city\.name, raw\)/, 'event rows drop other-town rows')
  assert.match(body, /namesAnotherTown\(city\.name, \{ suburb: l\.suburb, venueAddress: l\.address \}\)/, 'local rows drop other-town rows')
})

const lr = (over: Record<string, unknown> = {}): LocalRow => ({
  id: 'l1', title: 'Garage Sale', category: 'GARAGE', description: '', suburb: 'Newtown', address: '1 King St, Newtown NSW 2042',
  startDate: '2027-03-06', endDate: null, startTime: '08:00', endTime: '14:00', recurrence: 'NONE', recurUntil: null,
  priceNote: null, organiserName: 'Sam',
  ...over,
} as unknown as LocalRow)

test('presentLocalListings maps next occurrences and shows a repeated listing once', () => {
  const out = presentLocalListings([
    lr({ id: 'a' }),
    lr({ id: 'b', title: 'Later Sale', startDate: '2027-06-05' }),
    lr({ id: 'c' }),
    lr({ id: 'd', title: 'Weekly Yoga', category: 'COMMUNITY', startDate: '2027-02-20', recurrence: 'WEEKLY', startTime: '07:00' }),
  ], 'Sydney', '2027-03-01', '2027-04-30')
  assert.deepEqual(out.map((x) => x.id).sort(), ['a', 'd'], 'the out-of-range listing drops and the identical repeat shows once')
  const weekly = out.find((x) => x.id === 'd')!
  assert.equal(weekly.date, '2027-03-06', 'a weekly listing started before the window maps to its next occurrence inside it')
  assert.equal(weekly.recurring, true)
  assert.equal(out.find((x) => x.id === 'a')!.date, '2027-03-06')
})

test('presentLocalListings drops another-town listings, so the suburb page and its printed total agree (E2E-28)', () => {
  const out = presentLocalListings([
    lr({ id: 'a', suburb: 'Kingston', address: '1 Channel Highway, Kingston TAS 7050' }),
    lr({ id: 'b', title: 'Grove Hall Yoga', suburb: 'Kingston', address: '7120 Huon Highway, Grove TAS 7117' }),
    lr({ id: 'c', suburb: 'Huonville', address: '1 Main Road, Huonville TAS 7109' }),
  ], 'Hobart', '2027-03-01', '2027-04-30')
  assert.deepEqual(out.map((x) => x.id), ['a'], 'a listing filed under a Hobart suburb but addressed in the Huon drops from the page arm too — the totals count through this same pipeline, so the two cannot disagree')
})

test('a failed suburb totals read serves last good totals, marked not ok, for an hour', () => {
  // citySuburbTotals' fail-safe: a failed read (truncated scan,
  // saturated database, failed local read) serves the totals this
  // process last computed — attached to an ok: false result, so no
  // caller mistakes them for a fresh read — while they are under an
  // hour old. Past that they are treated as unavailable: a number that
  // old is not a page's count either.
  const totals = [{ name: 'Newtown', slug: 'newtown', count: 281 }]
  const at = 1_000_000_000_000
  assert.deepEqual(suburbTotalsFallback({ at, totals }, at + 5 * 60 * 1000), { ok: false, totals }, 'fresh last good totals ride along, marked not ok')
  assert.deepEqual(suburbTotalsFallback({ at, totals }, at + SUBURB_TOTALS_MEMO_MAX_AGE_MS), { ok: false, totals }, 'exactly an hour old still serves')
  assert.deepEqual(suburbTotalsFallback({ at, totals }, at + SUBURB_TOTALS_MEMO_MAX_AGE_MS + 1), { ok: false, totals: [] }, 'past an hour the last good totals are unavailable')
  assert.deepEqual(suburbTotalsFallback(undefined, at), { ok: false, totals: [] }, 'a process that never computed totals has nothing to serve')
})

test('a cached suburb totals payload is the read only while its computation is under an hour old', () => {
  // The totals data cache serves its last successful fill while
  // revalidations fail in the background — a failure the app layer
  // cannot see — so the fill's computation time travels with the
  // payload and every return, cache hits included, is judged by it.
  // On 2026-11-28 the Sydney fill of ~20:43 was served as ok: true
  // past 22:00 while every revalidation timed out under database
  // saturation: the suburb pages' totals declined as the evening's
  // events ended, and the nav's never moved.
  const totals = [{ name: 'Newtown', slug: 'newtown', count: 281 }]
  const computedAt = 1_000_000_000_000
  assert.deepEqual(suburbTotalsResult({ totals, computedAt }, computedAt), { ok: true, totals }, 'a just-computed payload is the read')
  assert.deepEqual(suburbTotalsResult({ totals, computedAt }, computedAt + SUBURB_TOTALS_MEMO_MAX_AGE_MS), { ok: true, totals }, 'a computation exactly an hour old still counts as the read')
  assert.deepEqual(suburbTotalsResult({ totals, computedAt }, computedAt + SUBURB_TOTALS_MEMO_MAX_AGE_MS + 1), { ok: false, totals: [] }, 'past an hour the payload is no answer: not ok, and its totals drop rather than print as current')
})

test('the suburb totals memo is stamped with the computation time, not the read time', () => {
  // citySuburbTotals used to stamp suburbTotalsMemo with Date.now()
  // on every non-throwing return, cache hits included, so the memo's
  // clock measured the last render that received the totals rather
  // than the age of the data — the hour bound in suburbTotalsFallback
  // could then only fire after an hour with no guide renders at all.
  // Pin the wiring at source level, the way the landingSelect fields
  // are pinned above: no CI step type-checks, and the re-stamp is a
  // one-line regression.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const cacheStart = src.indexOf('const cachedSuburbTotals')
  assert.notEqual(cacheStart, -1, 'seo-server.ts: cachedSuburbTotals is where this test expects it')
  const cacheRegion = src.slice(cacheStart, src.indexOf('const suburbTotalsMemo', cacheStart))
  assert.match(cacheRegion, /computedAt: Date\.now\(\)/, 'the payload is stamped inside the cached function, at computation')
  const start = src.indexOf('export const citySuburbTotals')
  assert.notEqual(start, -1, 'seo-server.ts: citySuburbTotals is where this test expects it')
  const region = src.slice(start, src.indexOf('export function eventImageUrl', start))
  assert.match(region, /at: payload\.computedAt/, 'the memo is stamped from the payload computation time')
  assert.doesNotMatch(region, /at: Date\.now\(\)/, 'the memo must not be stamped with the read time')
  assert.match(region, /suburbTotalsResult\(payload/, 'every cached return is judged by the computation age')
})

test('suburb link counts come only from the totals read', () => {
  // The number beside a suburb link is the totals read's own: fresh on
  // ok, last good on a failed read that still holds totals, and no
  // count at all when the read holds none. Nothing else is ever
  // substituted — in particular not the guide model's inventory total,
  // which counts stored rows without the pages' showing collapse.
  const fresh = { ok: true, totals: [{ name: 'Newtown', slug: 'newtown', count: 281 }] }
  assert.equal(suburbLinkCount(fresh, 'newtown'), 281)
  assert.equal(suburbLinkCount(fresh, 'enmore'), 0, 'a fresh read is authoritative: a suburb it does not list counts 0')
  const lastGood = { ok: false, totals: fresh.totals }
  assert.equal(suburbLinkCount(lastGood, 'newtown'), 281, 'a failed read still prints its last good totals')
  assert.equal(suburbLinkCount(lastGood, 'enmore'), null, 'a suburb missing from last good totals gets no count: last good may predate it')
  assert.equal(suburbLinkCount({ ok: false, totals: [] }, 'newtown'), null, 'a failed read with nothing kept prints no count')
})

test('the landing fetch selects the totals-only fields: endsAt, allDay and description', () => {
  // Guide pages and the suburb totals read shape their rows with the
  // same core (shapeLandingRows), whose past-ness judgement reads
  // endsAt — but the totals fetch (suburbCountSelect) selected it and
  // the landing fetch did not, so for a row whose endsAt came from a
  // linked-fill donor or an overnight extension the page judged it
  // past while the totals read kept it, and the two printed counts
  // differed by a row or two (Newtown 280 vs 279 and Marrickville
  // 400 vs 399 after #328). #329 pinned the endsAt parity at source
  // level: no CI step type-checks, and the omission is a one-line
  // regression.
  // allDay and description were held back at that point ON PURPOSE:
  // each changes rendered output — allDay prints an "All day" clock
  // label on guide cards, and description feeds the guide JSON-LD
  // and refineStoredCategory's category re-presentation — so adding
  // them was a display change awaiting the owner's approval. Tama
  // approved the guide display alignment on 2026-11-28, so all three
  // fields are now selected: the guides judge and present rows with
  // the same fields the board and the totals read use. Pin all three.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const start = src.indexOf('const landingSelect')
  assert.notEqual(start, -1, 'seo-server.ts: landingSelect is where this test expects it')
  const block = src.slice(start, src.indexOf('} satisfies Prisma.EventSelect', start))
  assert.match(block, /endsAt: true/, 'the landing fetch selects endsAt, matching the totals fetch')
  assert.match(block, /allDay: true/, 'the landing fetch selects allDay, matching the totals fetch (owner-approved display alignment, 2026-11-28)')
  assert.match(block, /description: true/, 'the landing fetch selects description, matching the totals fetch (owner-approved display alignment, 2026-11-28)')
})

test('suburb link counts never fall back to the guide model total', () => {
  // The guide model's suburb totals (d.total) count stored rows with
  // no showing collapse, so they disagree with the suburb pages by
  // design. #324 moved the nav to citySuburbTotals but left d.total as
  // the fallback when that read failed — and the read fails on any
  // cold process under saturation, so the model number kept printing
  // beside the links (Newtown labelled 292 over a page printing 280).
  // Pin both renderers to the totals read at source level, the way the
  // GuideLanding caller set is pinned above: no CI step type-checks,
  // and the substitution is a one-line regression.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const regions: Record<string, [string, string]> = {
    'app/[city]/[topic]/page.tsx': ['const pageCount', 'const origin'],
    'lib/combo-page.tsx': ['suburbs={', 'guides={'],
  }
  for (const [path, [from, to]] of Object.entries(regions)) {
    const src = readFileSync(join(root, path), 'utf8')
    const start = src.indexOf(from)
    assert.notEqual(start, -1, `${path}: the suburb link construction is where this test expects it`)
    const region = src.slice(start, src.indexOf(to, start))
    assert.match(region, /suburbLinkCount\(/, `${path} takes its suburb link counts from the totals read`)
    assert.doesNotMatch(region, /d\.total/, `${path} must not fall back to the guide model total for a suburb count`)
  }
  // resolve() in the topic page also builds suburb objects — the
  // model's extra suburbs — and stamps a count field on them. Those
  // counts cannot print today (LandingPage overrides every printed
  // count), but the field sits one deleted override away from live,
  // so pin the construction itself: membership may come from the
  // model, a stamped count may not.
  const page = readFileSync(join(root, 'app/[city]/[topic]/page.tsx'), 'utf8')
  const resolveStart = page.indexOf('async function resolve')
  assert.notEqual(resolveStart, -1, 'page.tsx: resolve() is where this test expects it')
  const resolveRegion = page.slice(resolveStart, page.indexOf('function headingFor', resolveStart))
  assert.match(resolveRegion, /model\.decisions/, 'page.tsx: resolve() builds its extra suburbs from the guide model')
  assert.doesNotMatch(resolveRegion, /count:\s*d\.total/, 'page.tsx: resolve() must not stamp a suburb count from the guide model total')
  const landing = readFileSync(join(root, 'components/guide-landing.tsx'), 'utf8')
  assert.match(landing, /count: number \| null/, 'GuideLanding admits a suburb link with no count')
  assert.match(landing, /s\.count !== null/, 'GuideLanding renders the count only when one is supplied')
})

test('the totals scan statement budget defaults to the render-path value and threads only inside the warm context', async () => {
  // The render path's budget is the 8s every other guide read uses,
  // and it is the default everywhere: only a caller wrapped in
  // runWithTotalsScanBudget — the finalize warm, with the warm's
  // 25s — sees anything else, and the default is restored when the
  // warm context ends. Threading the budget this way (rather than as
  // an argument to the cached totals function) keeps the warm on the
  // same cache entries the renders read: an extra argument would key
  // a separate entry the render path never sees.
  assert.equal(TOTALS_SCAN_STATEMENT_TIMEOUT_MS, 8_000, 'the render-path budget is the standard guide-read budget')
  assert.equal(totalsScanStatementTimeoutMs(), TOTALS_SCAN_STATEMENT_TIMEOUT_MS, 'outside any warm context the scan runs at the render budget')
  assert.ok(TOTALS_WARM_STATEMENT_TIMEOUT_MS >= 20_000 && TOTALS_WARM_STATEMENT_TIMEOUT_MS <= 30_000, 'the warm budget is in the 20–30s band sized for the cron context')
  const inside = await runWithTotalsScanBudget(TOTALS_WARM_STATEMENT_TIMEOUT_MS, async () => totalsScanStatementTimeoutMs())
  assert.equal(inside, TOTALS_WARM_STATEMENT_TIMEOUT_MS, 'inside the warm context the scan runs at the warm budget')
  const nested = await runWithTotalsScanBudget(25_000, async () => {
    const deep = await runWithTotalsScanBudget(30_000, async () => totalsScanStatementTimeoutMs())
    return { deep, after: totalsScanStatementTimeoutMs() }
  })
  assert.deepEqual(nested, { deep: 30_000, after: 25_000 }, 'a nested context restores the outer budget on exit')
  assert.equal(totalsScanStatementTimeoutMs(), TOTALS_SCAN_STATEMENT_TIMEOUT_MS, 'the render budget is restored after the warm context ends')
})

test('the totals scan reads its statement budget from the threaded context; no other guide scan does', () => {
  // Pin at source level, the way the other totals invariants are
  // pinned above: both reads of the totals scan (the shared event
  // scan in suburbScanRows and the city-wide local read in
  // queryCitySuburbTotals) take the threaded budget, and no read
  // there hard-codes the render value — a hard-coded 8s would
  // silently cap the warm at the render budget while the warm's
  // own accounting assumed 25s.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const start = src.indexOf('function suburbScanRows')
  assert.notEqual(start, -1, 'seo-server.ts: suburbScanRows is where this test expects it')
  const region = src.slice(start, src.indexOf('export interface SuburbTotalsPayload', start))
  const threaded = region.match(/withServerStatementTimeout\(totalsScanStatementTimeoutMs\(\)/g) ?? []
  assert.equal(threaded.length, 2, 'both reads of the totals scan take the threaded budget')
  assert.doesNotMatch(region, /withServerStatementTimeout\(8_000/, 'no read in the totals scan hard-codes the render budget')
})

test('the totals fill fetches its set in one statement, with the walk’s where, select and order', () => {
  // The equivalence test above pins the two fetches at the fetcher
  // seam over fixtures; it cannot see the call site. Pin the call
  // site at source level, the way the budget pin above does: the
  // fill's event fetch goes through the shared suburbScanRows
  // scan (scanTotalsInOneStatement with the scan's where, the
  // suburb-count select and the (date, time, id) order the
  // showing collapse depends on). A return to the chunked walk,
  // or a dropped order, is a one-line regression.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const start = src.indexOf('function suburbScanRows')
  assert.notEqual(start, -1, 'seo-server.ts: suburbScanRows is where this test expects it')
  const region = src.slice(start, src.indexOf('export interface SuburbTotalsPayload', start))
  assert.match(region, /scanTotalsInOneStatement\(\(take\) => withServerStatementTimeout/, 'the event set is fetched in one statement under the threaded budget')
  assert.doesNotMatch(region, /scanTotalsInChunks\(/, 'the fill no longer walks its set in chunks')
  assert.match(region, /where: \{ city: \{ in: boardCitiesFor\(city\.name\) \}/, 'the one fetch uses the totals scan’s where')
  assert.match(region, /await suburbScanRows\(city, today\)/, 'the totals fill groups the shared scan')
  assert.match(region, /select: suburbCountSelect/, 'the one fetch uses the suburb-count select')
  assert.match(region, /orderBy: \[\{ date: 'asc' \}, \{ time: 'asc' \}, \{ id: 'asc' \}\]/, 'the one fetch keeps the scan’s (date, time, id) order')
})

test('scanInChunks stops issuing chunks once the caller’s deadline has passed', async () => {
  // A first chunk that takes 60ms against a 30ms deadline: the scan
  // returns what it holds, flagged truncated, and never issues the
  // second chunk. The partial set degrades at the caller (the same
  // treatment as the cap) instead of the walk stacking another raced
  // statement past the budget the caller gave it.
  const all = Array.from({ length: 900 }, (_, i) => i)
  let calls = 0
  const { rows, truncated } = await scanInChunks(async (skip, take) => {
    calls++
    await new Promise((r) => setTimeout(r, 60))
    return all.slice(skip, skip + take)
  }, Date.now() + 30)
  assert.equal(calls, 1, 'the second chunk is never issued')
  assert.equal(rows.length, 300)
  assert.equal(truncated, true, 'a deadline stop is reported like the cap: the count is partial')
})

test('scanInChunks with a deadline already spent fetches nothing', async () => {
  let calls = 0
  const { rows, truncated } = await scanInChunks(async () => {
    calls++
    return [1]
  }, Date.now() - 1)
  assert.equal(calls, 0)
  assert.deepEqual(rows, [])
  assert.equal(truncated, true)
})

test('scanInChunks inside its deadline walks the whole set', async () => {
  const all = Array.from({ length: 650 }, (_, i) => i)
  const { rows, truncated } = await scanInChunks(async (skip, take) => all.slice(skip, skip + take), Date.now() + 60_000)
  assert.equal(rows.length, 650)
  assert.equal(truncated, false)
})

test('the one-statement suburbs scan returns the offset walk’s rows and the walk’s counts', async () => {
  // queryCitySuburbs reads its set through scanTotalsInOneStatement;
  // the counts it prints must be the offset walk's counts, so over
  // one fixture set the two fetches must return the same rows in the
  // same order and shape to the same per-suburb counts. The fixture
  // spans three chunks (so the walk really walks) and carries the
  // rows the shaping drops or collapses: a past row and a duplicate
  // showing. The numbered titles core to nothing under
  // collapseShowings' digit-stripping, so they never collapse; the
  // duplicate pair therefore carries a real title at one venue, the
  // #366 fixture's construction — a numbered "duplicate" would core
  // to nothing too and silently count twice.
  const all: SuburbCountRow[] = []
  let seq = 0
  const nextId = () => `s${String(seq++).padStart(4, '0')}`
  all.push(sub({ id: nextId(), title: 'Old Show', date: new Date('2020-01-03T00:00:00Z'), time: '19:00', venueName: 'Venue Old', suburb: 'Enmore' }))
  for (let i = 0; i < 650; i++) {
    const date = new Date(Date.UTC(2027, 2, 5 + Math.floor(i / 50)))
    all.push(sub({
      id: nextId(), title: `Show ${i}`, date, time: '19:00', venueName: `Venue ${i}`,
      suburb: i % 2 ? 'Newtown' : 'Enmore',
      venueAddress: i % 2 ? '1 King St, Newtown NSW 2042' : '118-132 Enmore Rd, Enmore NSW 2042',
    }))
  }
  const lastDay = new Date(Date.UTC(2027, 2, 17))
  all.push(sub({ id: nextId(), title: 'Encore Night', date: lastDay, time: '20:00', venueName: 'The Warren', suburb: 'Enmore' }))
  all.push(sub({ id: nextId(), title: 'Encore Night', date: lastDay, time: '20:00', venueName: 'The Warren', suburb: 'Enmore', ticketUrl: 'https://example.com/tickets' }))
  let walkCalls = 0
  const walk = await scanInChunks(async (skip, take) => {
    walkCalls++
    return all.slice(skip, skip + take)
  })
  let oneCalls = 0
  const one = await scanTotalsInOneStatement(async (take) => {
    oneCalls++
    return all.slice(0, take)
  })
  assert.equal(oneCalls, 1, 'the suburbs set is one statement')
  assert.equal(walkCalls, 3, 'the fixture set spans three chunks, so the walk really walks')
  assert.equal(walk.truncated, false)
  assert.equal(one.truncated, false)
  assert.deepEqual(one.rows.map((r) => r.id), walk.rows.map((r) => r.id), 'same rows, in the scan’s order')
  const fromWalk = suburbCountsFromRows(walk.rows, sydney, 1)
  const fromOne = suburbCountsFromRows(one.rows, sydney, 1)
  assert.deepEqual(fromOne, fromWalk, 'the counts the fill prints are the walk’s counts')
  assert.deepEqual(fromOne, [
    { name: 'Enmore', slug: 'enmore', count: 326 },
    { name: 'Newtown', slug: 'newtown', count: 325 },
  ], 'the past row dropped, the duplicate showing collapsed to one, every other row counted once')
})

test('the suburbs fill fetches its set in one statement, with the walk’s where, select and order', () => {
  // Pin the call site at source level, the way the totals fill is
  // pinned above: queryCitySuburbs groups the shared
  // suburbScanRows scan (scanTotalsInOneStatement with the
  // suburb-count select and the (date, time, id) order the
  // showing collapse depends on, at the threaded statement
  // budget — since renders were refused out of this fill, the
  // statement only ever runs in the totals warm, so it takes the
  // warm's 25s like the totals fill's statements rather than the
  // 8s a render race used to allow it). A return to the chunked
  // walk is a one-line regression no CI type check would catch.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const fillStart = src.indexOf('async function queryCitySuburbs')
  assert.notEqual(fillStart, -1, 'seo-server.ts: queryCitySuburbs is where this test expects it')
  assert.match(src.slice(fillStart, src.indexOf('const cachedSuburbs', fillStart)), /await suburbScanRows\(city, today\)/, 'the suburbs fill groups the shared scan')
  const start = src.indexOf('function suburbScanRows')
  assert.notEqual(start, -1, 'seo-server.ts: suburbScanRows is where this test expects it')
  const region = src.slice(start, src.indexOf('export function runWithTotalsScanBudget', start))
  assert.match(region, /scanTotalsInOneStatement\(\(take\) => withServerStatementTimeout\(totalsScanStatementTimeoutMs\(\)/, 'the suburbs set is fetched in one statement at the threaded budget')
  assert.doesNotMatch(region, /withServerStatementTimeout\(8_000/, 'the suburbs fill does not hard-code the old render budget')
  assert.doesNotMatch(region, /scanInChunks\(/, 'the suburbs fill no longer walks its set in chunks')
  assert.match(region, /boardCitiesFor\(city\.name\)/, 'the one fetch reads the board’s member cities, as the walk did')
  assert.match(region, /duplicateOfId: null/, 'the one fetch keeps the walk’s duplicate filter')
  assert.match(region, /NOT_CANCELLED_STATUS_WHERE/, 'the one fetch keeps the walk’s status filter, compound-aware (red796 H-B)')
  assert.match(region, /suburb: \{ not: null \}/, 'the one fetch keeps the walk’s suburb filter')
  assert.match(region, /PUBLIC_EVENT_AND/, 'the one fetch keeps the walk’s public-event conditions')
  assert.match(region, /select: suburbCountSelect/, 'the one fetch uses the suburb-count select')
  assert.match(region, /orderBy: \[\{ date: 'asc' \}, \{ time: 'asc' \}, \{ id: 'asc' \}\]/, 'the one fetch keeps the scan’s (date, time, id) order')
})

test('the saturation cooldown suppresses fills for one orphan lifetime, then expires', () => {
  // The cooldown is the circuit-breaker the render wrappers consult
  // before filling: after a fill fails on database saturation, the
  // read serves its last-good answer for the window instead of
  // re-walking into the statements the failed fill abandoned. The
  // window is the role statement cap (#367): a statement a lost race
  // abandons can hold a backend for up to 30s, so a shorter window
  // would re-enter while it still holds one.
  assert.equal(FILL_SATURATION_COOLDOWN_MS, 30_000, 'the window is one full lifetime of an abandoned statement')
  const key = 'test|cooldown-window'
  const t0 = 1_700_000_000_000
  assert.equal(fillCoolingDown(key, t0), false, 'no cooldown before any failure')
  noteFillSaturation(key, t0)
  assert.equal(fillCoolingDown(key, t0), true)
  assert.equal(fillCoolingDown(key, t0 + FILL_SATURATION_COOLDOWN_MS - 1), true, 'still cooling one ms before the window ends')
  assert.equal(fillCoolingDown(key, t0 + FILL_SATURATION_COOLDOWN_MS), false, 'the cooldown ends with the window')
})

test('a success clears the saturation cooldown; a new failure restarts it', () => {
  const key = 'test|cooldown-clear'
  const t0 = 1_700_000_000_000
  noteFillSaturation(key, t0)
  clearFillCooldown(key)
  assert.equal(fillCoolingDown(key, t0 + 1), false, 'a fill that succeeded ends the cooldown at once: the database answered')
  noteFillSaturation(key, t0 + 5_000)
  assert.equal(fillCoolingDown(key, t0 + 5_000 + FILL_SATURATION_COOLDOWN_MS - 1), true, 'a later failure starts a fresh window')
  clearFillCooldown(key)
})

test('a saturation failure in any fill marks the whole city, and only expiry clears the mark', () => {
  // Saturation is a database condition, not a read condition: when
  // one fill for a city observes it, every other render-path fill
  // for that city must refuse to start for the window — the 21:29
  // cycle on 2026-11-29 had a /sydney/events render start a second
  // full Sydney scan while the warm's own scan was failing, because
  // the only cooldowns were per-read and per-process-fresh. A
  // success under some other read's key must not clear the mark:
  // one read answering proves nothing about the statements another
  // abandoned, so the mark simply expires with the window.
  const city = 'Testville'
  const t0 = 1_700_000_000_000
  assert.equal(cityCoolingDown(city, t0), false, 'no mark before any failure')
  noteCitySaturation(city, t0)
  assert.equal(cityCoolingDown(city, t0), true)
  assert.equal(cityCoolingDown(city, t0 + FILL_SATURATION_COOLDOWN_MS - 1), true, 'the city mark lasts the full window')
  clearFillCooldown('totals|Testville|2026-11-29')
  assert.equal(cityCoolingDown(city, t0 + 1), true, 'clearing a per-read key does not clear the city mark')
  assert.equal(cityCoolingDown(city, t0 + FILL_SATURATION_COOLDOWN_MS), false, 'the city mark expires with the window')
  assert.equal(cityCoolingDown('Otherville', t0), false, 'the mark is per city')
})

test('the suburb reads serve their last-good answer inside the saturation cooldown instead of refilling', () => {
  // Pin the wiring at source level: both render wrappers consult
  // the cooldown before filling and start it on a saturation
  // failure, and the totals read's warm exemption is explicit — the
  // finalize warm is the designated filler, so a render cooldown
  // must never suppress it and its failures must never start one.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const start = src.indexOf('export const citySuburbs')
  assert.notEqual(start, -1, 'seo-server.ts: citySuburbs is where this test expects it')
  const region = src.slice(start, src.indexOf('export type SuburbGuideTotal', start))
  assert.match(region, /fillCoolingDown\(cooldownKey/, 'citySuburbs checks the cooldown before filling')
  assert.match(region, /cityCoolingDown\(city\.name/, 'citySuburbs also checks the city mark before filling: saturation observed by any fill suppresses this one')
  assert.match(region, /noteFillSaturation\(cooldownKey/, 'a saturated suburbs fill starts the cooldown')
  assert.match(region, /noteCitySaturation\(city\.name/, 'a saturated suburbs fill marks the city for the other reads')
  const tStart = src.indexOf('export const citySuburbTotals')
  assert.notEqual(tStart, -1, 'seo-server.ts: citySuburbTotals is where this test expects it')
  const tRegion = src.slice(tStart, src.indexOf('export function eventImageUrl', tStart))
  assert.match(tRegion, /const warm = inTotalsWarmContext\(\)/, 'the totals read distinguishes the warm from a render')
  assert.match(tRegion, /if \(!warm && \(\(deadline !== null/, 'the cooldown and the deadline never suppress the warm')
  assert.match(tRegion, /cityCoolingDown\(city\.name/, 'a render totals read also checks the city mark before filling')
  assert.match(tRegion, /if \(!warm\) noteFillSaturation\(cooldownKey/, 'a warm failure never starts the totals read’s own cooldown')
  assert.match(tRegion, /noteCitySaturation\(city\.name/, 'any saturated totals fill — the warm’s included — marks the city for renders')
})

test('the render deadline is set by runWithRenderDeadline, nests to the earlier deadline, and is restored after', async () => {
  assert.equal(renderDeadlineAt(), null, 'no deadline outside a render context')
  const kept = await runWithRenderDeadline(60_000, async () => {
    const outer = renderDeadlineAt()
    assert.ok(outer !== null && outer > Date.now() && outer <= Date.now() + 60_000, 'the deadline is the budget, from now')
    const inner = await runWithRenderDeadline(120_000, async () => renderDeadlineAt())
    return { outer, inner }
  })
  assert.equal(kept.inner, kept.outer, 'a nested looser budget keeps the outer deadline: nesting never extends the budget')
  const tightened = await runWithRenderDeadline(60_000, async () => {
    const before = Date.now()
    const inner = await runWithRenderDeadline(1, async () => renderDeadlineAt())
    return { inner, before }
  })
  assert.ok(tightened.inner !== null && tightened.inner >= tightened.before && tightened.inner <= tightened.before + 5_000, 'a nested tighter budget tightens the deadline')
  assert.equal(renderDeadlineAt(), null, 'the context is restored on exit')
  assert.ok(LANDING_EVENTS_DEADLINE_MS < LANDING_RENDER_DEADLINE_MS, 'the gather budget sits inside the whole-read budget, leaving the local arm its room')
  assert.equal(LANDING_RENDER_DEADLINE_MS, 3_500, 'a cold guide render waits at most this long on its list, degraded if necessary — not the 30s a saturated gather used to hold it for')
  assert.ok(PAGE_RESOLVE_DEADLINE_MS + LANDING_RENDER_DEADLINE_MS < 10_000, 'resolve plus the page reads fit the hard page deadline with room to render')
})

test('the landing gather runs under a deadline and the landing read under the render deadline', () => {
  // Pin the wiring at source level: landingEvents computes its
  // gather deadline from its own budget and any enclosing render
  // deadline and issues its scan under it, and landingData — the
  // composite every guide, combo and season page reads through —
  // sets the render deadline its arms consult.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const start = src.indexOf('export async function landingEvents')
  assert.notEqual(start, -1, 'seo-server.ts: landingEvents is where this test expects it')
  const region = src.slice(start, src.indexOf('export type LandingLocal', start))
  assert.match(region, /const deadlineAt = warm/, 'the gather deadline distinguishes the warm fill from a render')
  assert.match(region, /Math\.min\(Date\.now\(\) \+ LANDING_EVENTS_DEADLINE_MS, renderDeadlineAt\(\)/, 'a render gather’s deadline is its own budget or the enclosing render deadline, whichever is first')
  assert.match(region, /Math\.max\(LANDING_EVENTS_DEADLINE_MS, totalsScanStatementTimeoutMs\(\)\)/, 'the warm’s topic-total gather runs at the warm statement budget, not the render race')
  assert.match(region, /scanTotalsInOneStatement\(/, 'the gather reads its set in one statement, the totals fill’s fetch')
  assert.doesNotMatch(region, /scanInChunks\(/, 'the gather no longer walks its set in offset chunks: under saturation a walk must win every chunk’s race, and each abandoned chunk stays on the shared database')
  assert.match(region, /warm \? Math\.max\(8_000, deadlineAt - Date\.now\(\)\) : Math\.max\(250, Math\.min\(8_000, deadlineAt - Date\.now\(\)\)\)/, 'the one statement races the gather’s remaining deadline: floored at 8s in the warm, capped at the deadline itself in a render')
  assert.match(region, /select: totalsOnly \? totalsScanSelect : landingScanSelect/, 'the scan reads a light select (no sources JSON, no image-manifest relation over the whole set); a totals-only gather reads the totals select, lighter still')
  assert.match(region, /id: \{ in: slice\.map/, 'the displayed slice is re-read with the full select by id')
  assert.match(region, /take > 1 && Date\.now\(\) < deadlineAt/, 'the re-read is gated: not for totals-only callers, and not past the gather deadline')
  assert.match(region, /warm \? 8_000 : Math\.max\(250, Math\.min\(8_000, deadlineAt - Date\.now\(\)\)\)/, 'the slice re-read’s race is capped at the render deadline too')
  assert.match(region, /if \(Date\.now\(\) >= deadlineAt\) return degradedLandingResult\(from, to\)/, 'a gather whose deadline is already spent issues nothing and degrades')
  assert.match(region, /noteFillSaturation\(cooldownKey/, 'a saturated gather starts the city’s cooldown')
  assert.match(region, /if \(!warm && \(fillCoolingDown\(cooldownKey, Date\.now\(\)\) \|\| cityCoolingDown\(city\.name, Date\.now\(\)\)\)\) return degradedLandingResult\(from, to\)/, 'a cooling city’s render gather serves the degraded result without walking; the warm’s topic-total fill is exempt, or its own earlier phases’ saturation mark would suppress every total behind them')
  assert.match(region, /noteCitySaturation\(city\.name/, 'a saturated gather marks the city for the other reads')
  assert.doesNotMatch(region, /clearFillCooldown\(cooldownKey\)/, 'a landing success does not clear the shared per-city cooldown: gathers of different sizes share the key, so one success proves nothing about the gather that failed')
  const localStart = src.indexOf('export async function landingLocal')
  assert.notEqual(localStart, -1, 'seo-server.ts: landingLocal is where this test expects it')
  const localRegion = src.slice(localStart, src.indexOf('async function landingDataRead', localStart))
  assert.match(localRegion, /if \(deadline !== null && Date\.now\(\) >= deadline\) \{ markLocalArmCutShort\(\); return \[\] \}/, 'the local arm is skipped, not raced, past the render deadline — and the skip is marked in the same evaluation, so a truncated arm can never slip past the mark')
  const dataStart = src.indexOf('async function landingDataRead')
  assert.notEqual(dataStart, -1, 'seo-server.ts: landingData is where this test expects it')
  const dataRegion = src.slice(dataStart, src.indexOf('const totalsCache', dataStart))
  assert.match(dataRegion, /runWithRenderDeadline\(LANDING_RENDER_DEADLINE_MS/, 'the composite landing read sets the render deadline for its arms')
})

test('topicTotal never caches a degraded total, and renders never fill it', () => {
  // Pin at source level: a degraded landingEvents result
  // (saturation, cap, or a partial local arm) must never be
  // memoised or stored — cached, it would print as the guide's
  // exact count long past the saturation that produced it. The
  // fill refuses outside the totals warm, so a render serves
  // last-good forms (memo, fallback-day entries) or no count,
  // and a no-answer starts the negative-cache window instead of
  // re-walking the fallback lookups on every render.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const fillStart = src.indexOf('async function fillTopicTotal')
  assert.notEqual(fillStart, -1, 'seo-server.ts: fillTopicTotal is where this test expects it')
  const fill = src.slice(fillStart, src.indexOf('const cachedTopicTotal', fillStart))
  assert.ok(fill.includes("if (!inTotalsWarmContext()) throw new RenderFillRefusedError(cityName, 'topic total fill')"), 'the topic-total fill refuses outside the warm')
  assert.ok(fill.indexOf('RenderFillRefusedError') < fill.indexOf('await gatherTopicTotal'), 'the refusal precedes the fill’s gather, so a refused render issues nothing')
  assert.match(fill, /computedAt: Date\.now\(\)/, 'the fill stamps its computation time for the age judgement')
  const start = src.indexOf('async function topicTotalRead')
  assert.notEqual(start, -1, 'seo-server.ts: topicTotal is where this test expects it')
  const region = src.slice(start, src.indexOf('export async function topicTotals', start))
  assert.match(region, /err instanceof RenderFillRefusedError/, 'the wrapper catches the refusal and serves last-good forms')
  assert.match(region, /for \(const dayKey of suburbFallbackDayKeys\(today\)\)/, 'then the warmed fallback entries (today-1, today-2), so counts survive the off day and the burst morning')
  assert.match(region, /noteNegativeFill\(k, Date\.now\(\)\)/, 'a no-answer starts the negative-cache window')
  assert.match(region, /negativeFillCoolingDown\(k, Date\.now\(\)\)/, 'inside that window the wrapper serves memo-or-zero without the lookups')
  assert.match(region, /deadline !== null && Date\.now\(\) >= deadline/, 'past the render deadline the wrapper serves memo-or-zero: the request path never waits on a totals fill')
  const degradedAt = region.indexOf('err instanceof DegradedTopicTotal')
  assert.notEqual(degradedAt, -1, 'the wrapper handles a degraded warm gather')
  assert.equal(region.slice(degradedAt).includes('totalsCache.set'), false, 'a degraded total is never written to the memo')
  const totals = src.slice(src.indexOf('export async function topicTotals'), src.indexOf('export const cityEventCounts'))
  assert.match(totals, /runBoundedWorkers\(TOPICS, renderWalkShouldStop/, 'topicTotals fills two topics at a time and checks the budget/deadline before each next topic')
})

test('inTotalsWarmContext marks only the warm’s budget context', async () => {
  // The cooldown exemption for the totals warm rests on this marker:
  // it must be true exactly inside runWithTotalsScanBudget — the
  // context only refresh.ts's warm wraps its totals read in — and
  // false for every render.
  assert.equal(inTotalsWarmContext(), false)
  const inside = await runWithTotalsScanBudget(TOTALS_WARM_STATEMENT_TIMEOUT_MS, async () => inTotalsWarmContext())
  assert.equal(inside, true)
  assert.equal(inTotalsWarmContext(), false, 'the marker is restored when the warm context ends')
})

test('the suburbs and totals fills refuse to run outside the totals warm', () => {
  // The warm is the only filler of the two caches: a render that
  // finds an entry stale or missing must never start the scan —
  // through the 2026-11-29 burst those render-triggered
  // revalidations were the saturation load itself. Pin the refusal
  // at source level, the way the fills' fetches are pinned above:
  // both fills open with the warm-context check, ahead of any
  // statement, so a refused render issues nothing.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const refusal = 'if (!inTotalsWarmContext()) throw new RenderFillRefusedError(city.name)'
  const suburbsStart = src.indexOf('async function queryCitySuburbs')
  assert.notEqual(suburbsStart, -1, 'seo-server.ts: queryCitySuburbs is where this test expects it')
  const suburbsRegion = src.slice(suburbsStart, src.indexOf('const cachedSuburbs', suburbsStart))
  assert.ok(suburbsRegion.includes(refusal), 'the suburbs fill refuses outside the warm')
  assert.ok(suburbsRegion.indexOf(refusal) < suburbsRegion.indexOf('await suburbScanRows'), 'the suburbs refusal precedes the fill’s only statement')
  const totalsStart = src.indexOf('async function queryCitySuburbTotals')
  assert.notEqual(totalsStart, -1, 'seo-server.ts: queryCitySuburbTotals is where this test expects it')
  const totalsRegion = src.slice(totalsStart, src.indexOf('export interface SuburbTotalsPayload', totalsStart))
  assert.ok(totalsRegion.includes(refusal), 'the totals fill refuses outside the warm')
  assert.ok(totalsRegion.indexOf(refusal) < totalsRegion.indexOf('await suburbScanRows'), 'the totals refusal precedes the fill’s statements')
})

test('the render wrappers serve their fail-safe on a refused fill, and a refusal is not saturation', () => {
  // A refusal must reach the wrappers as its own signal: classified
  // as database saturation it would start the very cooldowns whose
  // expiry invites the next fill attempt, and thrown past the
  // wrappers it would fail the page instead of degrading it. Pin
  // the classification behaviourally and the wiring at source
  // level: each wrapper catches the refusal ahead of its other
  // fail-safe branches and serves the same last-good answer those
  // branches serve.
  const refusal = new RenderFillRefusedError('Sydney')
  assert.equal(isDbSaturation(refusal), false, 'a refusal is not a database failure: no cooldown may start from one')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const suburbsStart = src.indexOf('export const citySuburbs')
  assert.notEqual(suburbsStart, -1, 'seo-server.ts: citySuburbs is where this test expects it')
  const suburbsRegion = src.slice(suburbsStart, src.indexOf('export type SuburbGuideTotal', suburbsStart))
  const suburbsRefusal = suburbsRegion.indexOf('err instanceof RenderFillRefusedError')
  assert.notEqual(suburbsRefusal, -1, 'citySuburbs catches the refusal')
  assert.ok(suburbsRefusal < suburbsRegion.indexOf('err instanceof SuburbScanTruncatedError'), 'the refusal is handled ahead of the other fail-safe branches')
  assert.match(suburbsRegion, /const memo = suburbMemoRows\(key, Date\.now\(\), bustAt\)/, 'a refused suburbs read serves the age-judged memo first')
  assert.match(suburbsRegion, /for \(const dayKey of suburbFallbackDayKeys\(today\)\)/, 'then the warmed fallback entries (today-1, today-2), so counts survive the off day and the burst morning')
  assert.match(suburbsRegion, /suburbMemo\.set\(key, \{ at: payload\.computedAt, rows: payload\.rows \}\)/, 'the suburbs memo is stamped with its computation time, like the totals memo — never render time')
  assert.match(suburbsRegion, /return suburbListRows\(payload, Date\.now\(\)\)/, 'a served list is age-judged by computation time, so a stale fill drops instead of printing as current')
  assert.match(src, /function suburbMemoRows\(key: string, now: number, bustAt = 0\)/, 'the suburbs memo read is a single age-judged helper')
  assert.match(src, /now - memo\.at > SUBURB_TOTALS_MEMO_MAX_AGE_MS/, 'the suburbs memo drops entries older than the shared cadence bound')
  const totalsStart = src.indexOf('export const citySuburbTotals')
  assert.notEqual(totalsStart, -1, 'seo-server.ts: citySuburbTotals is where this test expects it')
  const totalsRegion = src.slice(totalsStart, src.indexOf('export function eventImageUrl', totalsStart))
  const totalsRefusal = totalsRegion.indexOf('err instanceof RenderFillRefusedError')
  assert.notEqual(totalsRefusal, -1, 'citySuburbTotals catches the refusal')
  assert.ok(totalsRefusal < totalsRegion.indexOf('err instanceof SuburbScanTruncatedError'), 'the refusal is handled ahead of the other fail-safe branches')
  assert.match(totalsRegion, /keptFallback\(\)/, 'a refused totals read serves the totals fail-safe')
  assert.match(totalsRegion, /for \(const dayKey of suburbFallbackDayKeys\(today\)\)/, 'then the warmed fallback payloads (today-1, today-2), so counts survive the off day and the burst morning')
})

test('the warmed suburbs, totals and guide model entries stay fresh for the warm cadence', () => {
  // With the fills refusing outside the warm, the data-cache
  // window is the only thing standing between a render and the
  // degraded form. Under the 48-hour ingest cadence the warm-only
  // suburb families carry a 50-hour window (cadence plus grace)
  // so counts survive the off day, while the shared warmed
  // window stays one hour for the date-windowed reads renders
  // refill (landing data, topic totals, guide model).
  assert.equal(WARMED_READ_REVALIDATE_SECONDS, 3600, 'the shared warmed window stays one hour')
  assert.equal(CADENCE_READ_REVALIDATE_SECONDS, 50 * 3600, 'topic totals and the guide model carry the 50-hour cadence window: the warm that refilled them hourly is 48-hourly now, and an hourly expiry stampedes renders (saturation fault, 1 Jan 2027)')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const suburbsCache = src.slice(src.indexOf('const cachedSuburbs'), src.indexOf('const suburbMemo'))
  assert.match(suburbsCache, /revalidate: SUBURB_READ_REVALIDATE_SECONDS/, 'the suburbs entry uses the 50-hour cadence window')
  assert.match(suburbsCache, /tags: \[SUBURB_EVENT_TAG\]/, 'the suburbs entry rides its own tag: an off-day public invalidation cannot wipe it with no refill until the next burst')
  const totalsCache = src.slice(src.indexOf('const cachedSuburbTotals'), src.indexOf('const suburbTotalsMemo'))
  assert.match(totalsCache, /revalidate: SUBURB_READ_REVALIDATE_SECONDS/, 'the totals entry uses the 50-hour cadence window')
  assert.match(totalsCache, /tags: \[SUBURB_EVENT_TAG\]/, 'the totals entry rides its own tag, invalidated only by the warm that refills it')
  const modelCache = src.slice(src.indexOf('const cachedGuideModel'), src.indexOf('export interface CityGuideModel'))
  assert.match(modelCache, /revalidate: CADENCE_READ_REVALIDATE_SECONDS/, 'the guide model entry uses the cadence window')
  const topicTotalCache = src.slice(src.indexOf('const cachedTopicTotal'), src.indexOf('async function topicTotalRead'))
  assert.match(topicTotalCache, /revalidate: CADENCE_READ_REVALIDATE_SECONDS/, 'the topic total entry uses the cadence window')
})

test('landing shaping redacts community rows and strips gate fields', () => {
  const kept = shapeLandingRows([sub({
    id: 'school', title: 'School Fete', venueName: '5 Park Road Hall',
    venueAddress: '5 Park Road, Randwick NSW 2031', suburb: 'Randwick',
    description: 'Meet at 5 Park Road.', latitude: -33.91, longitude: 151.24,
    imageUrl: 'https://img.example/kids.jpg', communityKey: 'school-fundraisers',
    locationVisibility: 'PRECISE', childrenInImage: false, imageKidSafe: false,
    communityFlags: ['SCHOOL_IMAGE'],
  })], sydney) as any[]
  assert.equal(kept.length, 1)
  assert.equal(kept[0].venueAddress, null)
  assert.equal(kept[0].latitude, null)
  assert.equal(kept[0].longitude, null)
  assert.equal(kept[0].imageUrl, null)
  assert.ok(!String(kept[0].description).includes('Park Road'))
  for (const k of ['locationVisibility','childrenInImage','imageKidSafe','communityFlags']) assert.ok(!(k in kept[0]), k)
  assert.equal(shapeLandingRows([sub({ id: 'private', title: 'Private Party' })], sydney).length, 0, 'held-back private title dropped')
})

test('event JSON-LD redacts a school row at the structured-data boundary', () => {
  const ld = eventJsonLd(ev({
    title: 'School Fete', venueName: '5 Park Road Hall', venueAddress: '5 Park Road, Randwick NSW 2031',
    suburb: 'Randwick', description: 'Meet at 5 Park Road.', latitude: -33.91, longitude: 151.24,
    imageUrl: 'https://img.example/kids.jpg', communityKey: 'school-fundraisers',
    locationVisibility: 'PRECISE', childrenInImage: false, imageKidSafe: false, communityFlags: [],
  }) as any, 'https://example.test') as any
  const json = JSON.stringify(ld)
  assert.ok(!json.includes('Park Road'), 'no street in JSON-LD')
  assert.ok(!json.includes('kids.jpg'), 'no withheld picture in JSON-LD')
  assert.equal(ld.location.geo, undefined)
})

test('suburb fallback: burst-morning today-2 entry serves inside 50 hours, then drops', () => {
  // Regression (blue/red Medium, PR #807 fix round): bursts fill
  // Sydney dates two apart. The Sat 2027-01-02 20:29 UTC warm
  // fills Sun 2027-01-03 (Sydney). Mon 2027-01-04 serves
  // today-1; Tue 2027-01-05 before the ~07:29 Sydney warm,
  // today and today-1 were never filled and the last good
  // entry is today-2. Asking only for today-1 returned empty
  // lists and no counts for ~7 hours every second day in a
  // cold process.
  assert.deepEqual(suburbFallbackDayKeys('2027-01-05'), ['2027-01-04', '2027-01-03'])
  assert.deepEqual(suburbFallbackDayKeys('2027-01-04'), ['2027-01-03', '2027-01-02'])
  const computedAt = Date.parse('2027-01-02T20:29:00Z') // Sun 2027-01-03 07:29 AEDT
  const rows = [{ name: 'Enmore', slug: 'enmore', count: 5 }]
  const listPayload = { rows, computedAt }
  const totalsPayload = { totals: rows, computedAt }
  // Tue 00:30 Sydney: today-1 missing, today-2 age ~41h — serves.
  const tueEarly = Date.parse('2027-01-05T00:30:00+11:00')
  assert.equal(pickSuburbFallback([null, listPayload], tueEarly), listPayload, 'lists: today-2 serves on the burst morning')
  assert.equal(pickSuburbFallback([null, totalsPayload], tueEarly), totalsPayload, 'totals: today-2 serves on the burst morning')
  assert.deepEqual(suburbListRows(listPayload, tueEarly), rows)
  // Tue 07:29 Sydney, warm due: age exactly 48h — still serves.
  assert.deepEqual(suburbListRows(listPayload, Date.parse('2027-01-05T07:29:00+11:00')), rows)
  // Past the 50-hour bound (missed burst): drops, never prints
  // as current — for the fallback pick and the served list alike.
  const missed = computedAt + SUBURB_TOTALS_MEMO_MAX_AGE_MS + 1
  assert.equal(pickSuburbFallback([null, listPayload], missed), null, 'a computation past 50 hours is no answer')
  assert.deepEqual(suburbListRows(listPayload, missed), [], 'a stale list drops instead of serving forever')
  // A fresh-but-empty computation is authoritative: the older
  // entry must not resurrect counts the warm said are gone.
  const emptyFresh = { rows: [] as typeof rows, computedAt: tueEarly }
  assert.equal(pickSuburbFallback([emptyFresh, listPayload], tueEarly), emptyFresh)
  // Newest in-bound entry wins on the ordinary off day.
  const monday = { rows, computedAt: Date.parse('2027-01-03T20:29:00Z') }
  assert.equal(pickSuburbFallback([monday, listPayload], Date.parse('2027-01-04T12:00:00+11:00')), monday)
})

test('the negative cache suppresses repeat no-answer lookups, then expires or clears', () => {
  // The backoff behind the warm-only wrappers: a read that found
  // no usable value (no memo, no warmed entry in bound, or a
  // degraded warm fill) must not re-walk its fallback lookups on
  // every render, and a degraded fill must not make every
  // request retry at full price. The window sits inside the
  // reads' ten-minute memo freshness, so a warm fill landing
  // mid-window is picked up no later than a memo hit allowed.
  assert.equal(NEGATIVE_FILL_COOLDOWN_MS, 5 * 60_000)
  const key = 'test|negative-window'
  const t0 = 1_700_000_000_000
  assert.equal(negativeFillCoolingDown(key, t0), false, 'no window before any no-answer')
  noteNegativeFill(key, t0)
  assert.equal(negativeFillCoolingDown(key, t0), true)
  assert.equal(negativeFillCoolingDown(key, t0 + NEGATIVE_FILL_COOLDOWN_MS - 1), true, 'still cooling one ms before the window ends')
  assert.equal(negativeFillCoolingDown(key, t0 + NEGATIVE_FILL_COOLDOWN_MS), false, 'the window ends with its bound')
  noteNegativeFill(key, t0)
  clearNegativeFill(key)
  assert.equal(negativeFillCoolingDown(key, t0 + 1), false, 'a usable value ends the window at once')
  assert.equal(negativeFillCoolingDown('test|negative-other', t0), false, 'the window is per read')
})

test('warm-only payloads serve inside the cadence bound, then drop; legacy entries are bounded by day-key start', () => {
  // The age judgement every warm-only family now carries: a
  // computation past 50 hours is no answer (a missed burst must
  // not print as current), a fallback pick skips missing and
  // aged candidates for the newest usable one, and a legacy
  // payload with no computedAt is bounded by its day key's
  // start in the city timezone — never restamped at read time,
  // which would let it serve unbounded while the site has
  // traffic.
  const tz = 'Australia/Sydney'
  const dayKey = '2027-01-03'
  const dayStart = payloadComputedAt(undefined, dayKey, tz)
  assert.equal(new Date(dayStart).toISOString(), '2027-01-02T13:00:00.000Z', 'legacy stamp is the city-zone day start (AEDT), not UTC midnight or read time')
  assert.equal(cadencePayloadUsable(undefined, dayStart + SUBURB_TOTALS_MEMO_MAX_AGE_MS, dayKey, tz), true, 'a legacy payload serves to the bound from its day start')
  assert.equal(cadencePayloadUsable(undefined, dayStart + SUBURB_TOTALS_MEMO_MAX_AGE_MS + 1, dayKey, tz), false, 'past the bound a legacy payload drops instead of serving forever')
  const t0 = dayStart
  assert.equal(cadencePayloadUsable(t0, t0 + SUBURB_TOTALS_MEMO_MAX_AGE_MS, dayKey, tz), true, 'at the bound it still serves')
  assert.equal(cadencePayloadUsable(t0, t0 + SUBURB_TOTALS_MEMO_MAX_AGE_MS + 1, dayKey, tz), false, 'past the bound it drops')
  const aged = { total: 9, local: 0, computedAt: t0 }
  const fresh = { total: 4, local: 1, computedAt: t0 + SUBURB_TOTALS_MEMO_MAX_AGE_MS }
  const now = t0 + SUBURB_TOTALS_MEMO_MAX_AGE_MS + 1
  const cand = (payload: typeof aged | { total: number; local: number; computedAt: undefined } | null, key = dayKey) => ({ payload, dayKey: key })
  assert.equal(pickCadenceFallback([cand(null), cand(aged)], now, tz), null, 'missing and aged candidates are no answer')
  assert.equal(pickCadenceFallback([cand(aged), cand(fresh)], now, tz)?.payload, fresh, 'the newest usable computation wins')
  assert.equal(pickCadenceFallback([cand(fresh), cand(aged)], now, tz)?.payload, fresh, 'an older entry never resurrects a replaced count')
  const legacy = { total: 7, local: 0, computedAt: undefined }
  assert.equal(pickCadenceFallback([cand(legacy, '2027-01-05'), cand(fresh)], now, tz)?.payload, legacy, 'a legacy fallback entry inside its day-key bound serves')
  assert.equal(pickCadenceFallback([cand(legacy), cand(fresh)], now, tz)?.payload, fresh, 'a legacy entry past its day-key bound is skipped for a usable computation')
})

test('topic-total and guide-model memos are age-judged; tonight never serves another night', () => {
  const t0 = 1_700_000_000_000
  const memo = { at: t0, n: 42, day: '2027-01-03' }
  assert.equal(topicTotalMemoValue(memo, t0 + 60_000, false, '2027-01-04'), 42, 'the off day serves the last good count')
  assert.equal(topicTotalMemoValue(memo, t0 + SUBURB_TOTALS_MEMO_MAX_AGE_MS + 1, false, '2027-01-05'), null, 'past the bound the count drops rather than printing as current')
  assert.equal(topicTotalMemoValue(memo, t0 + 60_000, true, '2027-01-03'), 42, 'tonight serves its own day’s memo')
  assert.equal(topicTotalMemoValue(memo, t0 + 60_000, true, '2027-01-04'), null, 'yesterday’s tonight count is a different night’s number')
  assert.equal(topicTotalMemoValue(undefined, t0, false, '2027-01-03'), null)
  const model = { ok: true, decisions: [], suburbs: [], seasons: [] }
  assert.equal(guideModelMemoValue({ at: t0, model }, t0 + 60_000), model)
  assert.equal(guideModelMemoValue({ at: t0, model }, t0 + SUBURB_TOTALS_MEMO_MAX_AGE_MS + 1), null, 'a model past the bound drops to the no-model form')
  assert.equal(guideModelMemoValue(undefined, t0), null)
})

test('the guide-model fill refuses outside the totals warm, and its wrapper serves last-good forms', () => {
  // The model fill is a full-city scan plus evaluation; in the
  // request path beside the page's own gather it was one arm of
  // the 1 Jan 2027 guide timeouts. Pin the refusal ahead of the
  // scan and the wrapper's fail-safe wiring at source level,
  // the way the suburb fills are pinned above.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const cacheStart = src.indexOf('const cachedGuideModel')
  assert.notEqual(cacheStart, -1, 'seo-server.ts: cachedGuideModel is where this test expects it')
  const fill = src.slice(cacheStart, src.indexOf('export interface CityGuideModel', cacheStart))
  assert.ok(fill.includes("if (!inTotalsWarmContext()) throw new RenderFillRefusedError(cityName, 'guide model fill')"), 'the guide-model fill refuses outside the warm')
  assert.ok(fill.indexOf('RenderFillRefusedError') < fill.indexOf('await queryGuideRows'), 'the refusal precedes the fill’s scan, so a refused render issues nothing')
  assert.match(fill, /computedAt: Date\.now\(\)/, 'the fill stamps its computation time for the age judgement')
  const loadStart = src.indexOf('async function loadCityGuideModel')
  assert.notEqual(loadStart, -1, 'seo-server.ts: loadCityGuideModel is where this test expects it')
  const region = src.slice(loadStart, src.indexOf('export const cityGuideModel', loadStart))
  assert.match(region, /err instanceof RenderFillRefusedError/, 'the wrapper catches the refusal and serves last-good forms')
  assert.match(region, /for \(const dayKey of suburbFallbackDayKeys\(today\)\)/, 'then the warmed fallback models (today-1, today-2), so the model survives the off day and the burst morning')
  assert.match(region, /noteNegativeFill\(`model\|\$\{key\}`/, 'a no-model answer starts the negative-cache window')
  assert.match(region, /negativeFillCoolingDown\(`model\|\$\{key\}`/, 'inside that window the wrapper serves memo-or-nothing without the lookups')
  assert.match(region, /deadline !== null && Date\.now\(\) >= deadline/, 'past the render deadline the wrapper serves memo-or-nothing: the request path never waits on a model fill')
  assert.match(region, /noteCitySaturation\(city\.name/, 'a saturated warm fill marks the city for renders')
  const rowsStart = src.indexOf('async function queryGuideRows')
  const rows = src.slice(rowsStart, src.indexOf('export const GUIDE_CACHE_BYTES', rowsStart))
  assert.equal(rows.includes('withServerStatementTimeout(8_000'), false, 'the model scan runs at the warm statement budget, not the render race it can no longer run under')
  assert.match(rows, /withServerStatementTimeout\(totalsScanStatementTimeoutMs\(\)/, 'the model scan takes the threaded warm budget')
})

test('withReadDeadline serves the fallback past the budget and absorbs a late rejection', async () => {
  const fast = await withReadDeadline(Promise.resolve('read'), 1_000, () => 'fallback')
  assert.equal(fast, 'read', 'a read inside the budget is the answer')
  const startedAt = Date.now()
  const slow = await withReadDeadline(new Promise<string>(() => {}), 20, () => 'fallback')
  assert.equal(slow, 'fallback', 'a read past the budget serves the fallback instead of holding the page')
  assert.ok(Date.now() - startedAt < 1_000, 'the wait was the budget, not the read')
  const spent = await withReadDeadline(Promise.resolve('read'), 0, () => 'fallback')
  assert.equal(spent, 'fallback', 'a spent budget issues no wait at all')
  // A read that rejects after the fallback served must not
  // surface as an unhandled rejection (the test process would
  // fail on one): the race absorbs it.
  let rejectLate: (err: Error) => void = () => {}
  const late = new Promise<string>((_resolve, reject) => { rejectLate = reject })
  assert.equal(await withReadDeadline(late, 10, () => 'fallback'), 'fallback')
  rejectLate(new Error('late saturation'))
  await new Promise((r) => setTimeout(r, 20))
})

test('landing last-good serving is age-judged, and dated reads never serve another day', () => {
  const now = 1_800_000_000_000
  const data = { events: [], local: [], total: 7, from: '2027-01-01', to: null, degraded: true }
  const memo = { at: now - 60_000, day: '2027-01-01', data }
  assert.equal(landingMemoValue(memo, now, false, '2027-01-02'), data, 'an undated last-good list serves inside the cadence bound')
  assert.equal(landingMemoValue(memo, now, true, '2027-01-02'), null, 'a dated read never serves another day’s list')
  assert.equal(landingMemoValue(memo, now, true, '2027-01-01'), data, 'a dated read serves its own day’s list')
  const aged = { ...memo, at: now - SUBURB_TOTALS_MEMO_MAX_AGE_MS - 1 }
  assert.equal(landingMemoValue(aged, now, false, '2027-01-01'), null, 'past the cadence bound the last-good list drops to the degraded form')
  assert.equal(landingMemoValue(undefined, now, false, '2027-01-01'), null)
  // Fallback-day eligibility: undated topics only.
  assert.equal(landingFallbackEligible('events'), true)
  assert.equal(landingFallbackEligible('live-music'), true)
  assert.equal(landingFallbackEligible(null), true, 'a suburb page’s undated list may serve last-good')
  assert.equal(landingFallbackEligible('tonight'), false, 'yesterday’s tonight is a different night')
  assert.equal(landingFallbackEligible('this-weekend'), false, 'last weekend’s list is not this weekend’s')
  assert.equal(landingFallbackEligible('markets', 'saturday'), false, 'a when read names its window')
  assert.equal(landingFallbackEligible(null, undefined, { from: '2027-01-01', to: '2027-01-31' }), false, 'a range read names its window')
})

test('the degraded landing form carries the read’s own window and no total', () => {
  const ranged = degradedLandingData(sydney, null, undefined, { from: '2027-03-01', to: '2027-03-31' })
  assert.deepEqual(
    { events: ranged.events, local: ranged.local, total: ranged.total, from: ranged.from, to: ranged.to, degraded: ranged.degraded },
    { events: [], local: [], total: 0, from: '2027-03-01', to: '2027-03-31', degraded: true },
  )
  const undated = degradedLandingData(sydney, null)
  assert.equal(undated.to, null)
  assert.equal(undated.degraded, true)
  assert.equal(guideListMode({ events: undated.events.length, local: undated.local.length, total: undated.total, degraded: undated.degraded }), 'omitted', 'the degraded form omits the list section rather than dressing a failed load as an empty city')
})

test('city/topic landing fills refuse outside the warm, before any statement', () => {
  // Pin at source level like the topic-total refusal: the fill
  // throws before the gather is reached, the wrapper serves
  // last-good forms and negative-caches a no-answer, and the
  // variant entry keeps the render fill under the deadline.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const src = readFileSync(join(root, 'lib/seo-server.ts'), 'utf8')
  const fillStart = src.indexOf('async function fillLandingData')
  assert.notEqual(fillStart, -1, 'seo-server.ts: fillLandingData is where this test expects it')
  const fill = src.slice(fillStart, src.indexOf('const cachedLandingData', fillStart))
  assert.ok(fill.includes("if (covered && !inTotalsWarmContext()) throw new RenderFillRefusedError(cityName, 'landing data fill')"), 'the city/topic landing fill refuses outside the warm')
  assert.ok(fill.indexOf('RenderFillRefusedError') < fill.indexOf('gatherLandingData('), 'the refusal is before the gather — no statement is issued')
  assert.match(fill, /if \(gathered\.data\.degraded \|\| gathered\.partial\) throw new DegradedLandingData\(gathered\.data\)/, 'a degraded or partial gather is never stored as good')
  const wrapper = src.slice(src.indexOf('async function landingDataRead'), src.indexOf('export async function warmLandingData'))
  assert.match(wrapper, /negativeFillCoolingDown\(key/, 'a no-answer negative-caches, so renders stop retrying at full price')
  assert.match(wrapper, /noteNegativeFill\(key/, 'the fallback and degraded paths start the negative window')
  assert.match(wrapper, /suburbFallbackDayKeys\(today\)/, 'last-good serving asks the warmed fallback-day entries')
  assert.match(wrapper, /withReadDeadline<SerializedLandingData \| null>\(\s*cached\(\.\.\.args, today\),\s*remaining\(\),/, 'the cache read itself races the hard deadline')
  assert.match(wrapper, /degradedLandingData\(city, topic, when, range\)/, 'past the deadline with no last-good, the degraded form serves')
  assert.match(wrapper, /inTotalsWarmContext\(\)/, 'the warm is exempt from the deadline race and the negative gate')
})

test('an age-valid fallback-day serve indexes: past and ended rows drop, degraded stays as computed', () => {
  // Off-day guide: the fallback computation ran yesterday
  // (inside the 50h bound), its slice leads with yesterday's
  // rows and a today row that has already ended. Serving it
  // marked degraded noindexed every guide on the off day;
  // serving it unfiltered listed ended events. The serve-time
  // filter drops both, suppresses the now-disagreeing total,
  // and leaves degraded false so metadata indexes on the
  // model's decision.
  const now = Date.parse('2027-01-04T20:00:00+11:00') // Monday evening Sydney
  const data = {
    events: [
      ev({ id: 'yesterday', date: new Date('2027-01-03T00:00:00Z'), time: '19:00', endTime: '22:00' }),
      ev({ id: 'ended-today', date: new Date('2027-01-04T00:00:00Z'), time: '10:00', endTime: '12:00' }),
      ev({ id: 'tonight', date: new Date('2027-01-04T00:00:00Z'), time: '19:00', endTime: '23:00' }),
      ev({ id: 'tomorrow', date: new Date('2027-01-05T00:00:00Z'), time: '19:00', endTime: '22:00' }),
      ev({ id: 'multi-day', date: new Date('2027-01-02T00:00:00Z'), endDate: new Date('2027-01-10T00:00:00Z'), time: '10:00', endTime: '17:00' }),
    ],
    local: [
      loc({ id: 'local-past', date: '2027-01-03' }),
      loc({ id: 'local-ended', date: '2027-01-04', startTime: '09:00', endTime: '15:00' }),
      loc({ id: 'local-late', date: '2027-01-04', startTime: '18:00', endTime: '23:00' }),
    ],
    total: 42,
    from: '2027-01-03',
    to: null,
    degraded: false,
  }
  const served = presentLandingData(data, sydney, now)
  assert.deepEqual(served.events.map((e) => e.id), ['tonight', 'tomorrow', 'multi-day'], 'past and ended-today rows never list; ongoing multi-day rows stay')
  assert.deepEqual(served.local.map((l) => l.id), ['local-late'], 'past and ended local rows drop the same way')
  assert.equal(served.degraded, false, 'a successful computation serving still-upcoming rows is not degraded')
  assert.equal(served.total, 0, 'the stored total counted dropped rows, so it suppresses rather than printing as exact')
  assert.equal(served.from, '2027-01-04', 'the window starts today, not the fallback day')
  assert.equal(guideIndexable({ degraded: served.degraded, modelOk: true, selfIndex: true, total: served.total, minIndex: 3 }), true, 'the off-day serve indexes on the model decision')
  assert.equal(guideIndexable({ degraded: true, modelOk: true, selfIndex: true, total: 42, minIndex: 3 }), false, 'a genuinely degraded read still never indexes')
  // No drops: the data returns untouched, total included.
  const fresh = { ...data, events: [data.events[3]], local: [], total: 7, from: '2027-01-04' }
  assert.equal(presentLandingData(fresh, sydney, now), fresh, 'a serve with nothing past keeps its exact total')
})

test('bounded workers check the stop budget before starting each next item', async () => {
  // The abandoned-worker rule: once the budget is over, no
  // worker starts another topic/city gather, however many
  // remain queued.
  let stopped = false
  const started: string[] = []
  const count = await runBoundedWorkers(['a', 'b', 'c', 'd', 'e'], () => stopped, async (item) => {
    started.push(item)
    await new Promise((r) => setTimeout(r, 5))
    stopped = true
  })
  assert.equal(count, 2, 'only the two in-flight workers started work')
  assert.deepEqual(started.sort(), ['a', 'b'], 'no next item starts after the budget is over')
  const all: string[] = []
  await runBoundedWorkers(['a', 'b', 'c'], () => false, async (item) => { all.push(item) })
  assert.deepEqual(all.sort(), ['a', 'b', 'c'], 'inside the budget every item runs')
})

test('variant fills are capped per city in-process', () => {
  const city = 'Testville-variant-cap'
  assert.equal(acquireVariantFill(city), true)
  assert.equal(acquireVariantFill(city), true)
  assert.equal(acquireVariantFill(city), false, `past ${VARIANT_FILL_PER_CITY_CAP} concurrent variant fills, renders serve last-good instead of gathering`)
  releaseVariantFill(city)
  assert.equal(acquireVariantFill(city), true, 'a freed slot admits the next fill')
  releaseVariantFill(city)
  releaseVariantFill(city)
})

test('an oversize landing payload trims its slice to store, total intact', () => {
  const big = 'x'.repeat(400_000)
  const payload = {
    events: Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, description: big })) as never[],
    local: [] as never[],
    total: 123,
    from: '2027-01-04',
    to: null,
    degraded: false,
    computedAt: 1_700_000_000_000,
  }
  const trimmed = trimLandingPayloadForCache(payload as never, 1_500_000)
  assert.ok(trimmed, 'the payload trims instead of becoming a permanent cache miss')
  assert.ok(JSON.stringify(trimmed).length <= 1_500_000, 'the trimmed payload fits the cache guard')
  assert.equal(trimmed.total, 123, 'the exact total survives trimming; only the displayed slice shortens')
  assert.ok(trimmed.events.length < 8 && trimmed.events.length > 0, 'soonest rows are kept')
})
