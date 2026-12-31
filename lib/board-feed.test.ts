import assert from 'node:assert/strict'
import test from 'node:test'
import { boardEndedCount, boardMapCounts, boardScanPlan, boardWhere, gatherBoardRows, gatherShapedRow, newBoardGather, sanitiseBoardImage, type BoardArgs } from './board-feed'

const args: BoardArgs = {
  page: 1, limit: 20, search: '', categories: [], subTags: [], suburb: '',
  isFree: false, maxPrice: null, isLGBTI: false, dateFrom: '', dateTo: '',
  sortBy: 'date', city: 'Sydney', promoterId: '',
}

test('the board date filter bounds the endsAt branch by the event\u2019s own span', () => {
  const where = boardWhere(args)
  const and = (where.AND ?? []) as any[]
  const clause = and.find((c) => Array.isArray(c?.OR) && c.OR.some((b: any) => b?.date?.gte && Array.isArray(b?.OR)))
  assert.ok(clause, 'the date-eligibility clause exists')
  const [first, second] = clause.OR
  assert.ok(first.date.gte, 'future-dated rows enter on their date')
  assert.ok(second.endsAt.gt, 'the still-running branch keys on a future endsAt')
  const bounds = second.OR as any[]
  assert.ok(bounds.some((b) => b?.endDate?.gte), 'a multi-day endDate inside its span qualifies')
  assert.ok(bounds.some((b) => b?.endDate === null && b?.date?.gte), 'an after-midnight finish from yesterday qualifies')
  // No branch may admit a row on a future endsAt alone.
  const alone = clause.OR.some((b: any) => b?.endsAt?.gt && !b?.date && !b?.OR)
  assert.equal(alone, false)
})

test('the still-running branch reaches back exactly one day and no further', () => {
  // Pins the ~48-hour shape at the SQL level: a no-endDate row dated
  // yesterday with a future endsAt is admitted by this branch (an
  // over-fetch), and isPastEvent in shapeBoard is what drops it. The
  // reach-back is exactly one day from the same today the first branch
  // uses, and the multi-day bound shares that today.
  const where = boardWhere(args)
  const and = (where.AND ?? []) as any[]
  const clause = and.find((c) => Array.isArray(c?.OR) && c.OR.some((b: any) => b?.date?.gte && Array.isArray(b?.OR)))
  assert.ok(clause, 'the date-eligibility clause exists')
  const [first, second] = clause.OR
  const bounds = second.OR as any[]
  const overnight = bounds.find((b) => b?.endDate === null && b?.date?.gte)
  assert.ok(overnight, 'the after-midnight bound exists')
  assert.equal(first.date.gte.getTime() - overnight.date.gte.getTime(), 86_400_000, 'the reach-back is exactly one day')
  const multiDay = bounds.find((b) => b?.endDate?.gte)
  assert.ok(multiDay, 'the multi-day bound exists')
  assert.equal(multiDay.endDate.gte.getTime(), first.date.gte.getTime(), 'the multi-day bound shares the same today')
})

type GatherRow = { id: string; date: Date; time: string | null; city: string; venueName: string; title: string }

const gatherRow = (id: string, over: Partial<GatherRow> = {}): GatherRow => ({
  id,
  date: new Date('2026-12-05T00:00:00Z'),
  time: '19:00',
  city: 'Sydney',
  venueName: 'Enmore Theatre',
  title: 'Gig Night',
  ...over,
})

test('the gather counts each showing once, however the scan chunks fall', () => {
  // The board total is the length of this gathered sequence and the page
  // is a slice of it, so a second copy of a showing — in the same chunk
  // or a later one — must never inflate the count (E2E-17).
  const gather = newBoardGather<GatherRow>()
  assert.equal(gatherShapedRow(gather, gatherRow('a')), true)
  assert.equal(gatherShapedRow(gather, gatherRow('b')), false, 'the same night at the same venue is one listing')
  assert.equal(gatherShapedRow(gather, gatherRow('c', { venueName: 'The Vanguard' })), true)
  assert.equal(gatherShapedRow(gather, gatherRow('a', { title: 'Another Night' })), false, 'a repeated id is one listing')
  assert.equal(gather.rows.length, 2)
  assert.deepEqual(gather.rows.map((r) => r.id), ['a', 'c'])
})

test('the gather still joins showings split across a 45-minute block edge', () => {
  const gather = newBoardGather<GatherRow>()
  assert.equal(gatherShapedRow(gather, gatherRow('a', { time: '19:00' })), true)
  assert.equal(gatherShapedRow(gather, gatherRow('b', { time: '19:44' })), false, '44 minutes apart is the same showing')
  assert.equal(gatherShapedRow(gather, gatherRow('c', { time: '20:30' })), true, '90 minutes apart is a different showing')
})

test('an untimed copy of a timed showing is the same showing, in either order', () => {
  const timedFirst = newBoardGather<GatherRow>()
  assert.equal(gatherShapedRow(timedFirst, gatherRow('a')), true)
  assert.equal(gatherShapedRow(timedFirst, gatherRow('b', { time: null })), false)
  const untimedFirst = newBoardGather<GatherRow>()
  assert.equal(gatherShapedRow(untimedFirst, gatherRow('a', { time: null })), true)
  assert.equal(gatherShapedRow(untimedFirst, gatherRow('b')), false)
})

test('the same showing on another day is a separate listing', () => {
  const gather = newBoardGather<GatherRow>()
  assert.equal(gatherShapedRow(gather, gatherRow('a')), true)
  assert.equal(gatherShapedRow(gather, gatherRow('b', { date: new Date('2026-12-06T00:00:00Z') })), true)
  assert.equal(gather.rows.length, 2)
})

test('a page sliced from the gather is the tail of the sequence the total counts', () => {
  const gather = newBoardGather<GatherRow>()
  const venues = ['Enmore Theatre', 'The Vanguard', 'Metro Theatre', 'Oxford Art Factory', 'The Lansdowne']
  venues.forEach((venueName, i) => gatherShapedRow(gather, gatherRow(`r${i}`, { venueName })))
  const total = gather.rows.length
  const page2 = gather.rows.slice(2, 4)
  assert.equal(total, 5)
  assert.deepEqual(page2.map((r) => r.id), ['r2', 'r3'], 'page 2 continues the same sequence page 1 was counted from')
})

test('the scan plan keeps date-bounded board queries exact, however large the set', () => {
  // EventList and the server seed always pass a listSpan dateFrom/dateTo,
  // and their total is printed as an exact number — so a bounded query
  // gathers exactly even when the raw set is far over the threshold.
  const bounded: BoardArgs = { ...args, dateFrom: '2026-12-05', dateTo: '2026-12-05' }
  assert.equal(boardScanPlan(bounded, 50_000).mode, 'exact')
  assert.equal(boardScanPlan(bounded, null).mode, 'exact')
})

test('the scan plan gathers exactly only under the raw threshold when unbounded', () => {
  const unbounded: BoardArgs = { ...args, dateFrom: '', dateTo: '', city: '', search: 'jazz', limit: 6 }
  assert.equal(boardScanPlan(unbounded, 2_000).mode, 'exact')
  const page = boardScanPlan(unbounded, 50_000)
  assert.equal(page.mode, 'page')
  // The suggestions caller (limit 6) needs its page plus one lookahead
  // row — not the whole national set.
  assert.equal(page.needed, 7)
  assert.ok(page.maxRaw < 50_000, 'the page-mode scan budget is below the matching set')
  const search = boardScanPlan({ ...unbounded, limit: 40 }, 50_000)
  assert.equal(search.needed, 41)
})

test('a page-only caller over a large matching set does not full-scan', async () => {
  // A synthetic 50,000-row matching set, served in 300-row chunks. Each
  // row is a distinct showing (unique venue), so shaping keeps them all.
  const RAW_TOTAL = 50_000
  let scanned = 0
  const fetchChunk = async (skip: number, take: number) => {
    const rows = Array.from({ length: Math.min(take, RAW_TOTAL - skip) }, (_, i) => ({ n: skip + i }))
    scanned += rows.length
    return rows
  }
  const shape = (rows: { n: number }[]) => rows.map((r) => gatherRow(`r${r.n}`, { venueName: `Venue ${r.n}`, title: `Show ${r.n}` }))
  const plan = boardScanPlan({ ...args, dateFrom: '', dateTo: '', city: '', search: 'jazz', limit: 6, page: 1 }, RAW_TOTAL)
  const outcome = await gatherBoardRows(fetchChunk as never, shape as never, plan)
  assert.ok(outcome.rows.length >= 7, 'the page plus its lookahead row is gathered')
  assert.ok(scanned <= 300, `one chunk should satisfy the page, scanned ${scanned}`)
  assert.ok(scanned < RAW_TOTAL, 'the full matching set was not scanned')
  assert.equal(outcome.totalExact, false, 'a page-mode total is a lower bound, never presented as exact')
  assert.equal(outcome.hasMore, true)
  assert.equal(outcome.scanTruncated, false)
})

test('an exact gather walks to the end of the set and reports an exact total', async () => {
  const RAW_TOTAL = 650
  const fetchChunk = async (skip: number, take: number) =>
    Array.from({ length: Math.min(take, RAW_TOTAL - skip) }, (_, i) => ({ n: skip + i }))
  const shape = (rows: { n: number }[]) => rows.map((r) => gatherRow(`r${r.n}`, { venueName: `Venue ${r.n}`, title: `Show ${r.n}` }))
  const plan = boardScanPlan({ ...args, dateFrom: '2026-12-05', dateTo: '2026-12-05', limit: 20, page: 1 }, RAW_TOTAL)
  const outcome = await gatherBoardRows(fetchChunk as never, shape as never, plan)
  assert.equal(outcome.rows.length, RAW_TOTAL)
  assert.equal(outcome.totalExact, true)
  assert.equal(outcome.exhausted, true)
  assert.equal(outcome.scanTruncated, false)
})

test('a scan that hits its safety cap flags the total instead of passing it off as exact', async () => {
  // Every chunk is full and shaping drops every row, so the gather can
  // only stop at the cap. The cap must surface as scanTruncated.
  const fetchChunk = async (_skip: number, take: number) => Array.from({ length: take }, (_, i) => ({ n: i }))
  const shape = (_rows: { n: number }[]) => [] as ReturnType<typeof gatherRow>[]
  const plan = { mode: 'exact' as const, needed: Number.POSITIVE_INFINITY, pageEnd: 20, maxRaw: 600, take: 300 }
  const errors: unknown[][] = []
  const originalError = console.error
  console.error = (...a: unknown[]) => { errors.push(a) }
  try {
    const outcome = await gatherBoardRows(fetchChunk as never, shape as never, plan)
    assert.equal(outcome.scanTruncated, true)
    assert.equal(outcome.totalExact, false)
    assert.equal(outcome.scanned, 600)
  } finally {
    console.error = originalError
  }
  assert.equal(errors.length, 1, 'the cap logs instead of truncating silently')
})

test('the ended count is a property of the whole set, not of the pages loaded', () => {
  // Same rule the list renders with: on today's single-day board, a
  // 09:00–10:00 listing is over by midday and a 19:00–20:00 one is not;
  // an all-day listing is not ended. The count comes from the full
  // gathered set, so it cannot change as more pages load.
  const today = '2026-12-05'
  const rows = [
    { date: new Date('2026-12-05T00:00:00Z'), time: '09:00', endTime: '10:00' },
    { date: new Date('2026-12-05T00:00:00Z'), time: '19:00', endTime: '20:00' },
    { date: new Date('2026-12-05T00:00:00Z'), time: null, endTime: null },
  ]
  assert.equal(boardEndedCount(rows, { dateFrom: today, dateTo: today }, today, 12 * 60), 1)
  // On a spanning board each row is judged on its own date: tomorrow's
  // morning listing is upcoming, not ended.
  const spanning = [...rows, { date: new Date('2026-12-06T00:00:00Z'), time: '09:00', endTime: '10:00' }]
  assert.equal(boardEndedCount(spanning, { dateFrom: today, dateTo: '2026-12-06' }, today, 12 * 60), 1)
})

test('picked styles narrow their own category, one clause per category', () => {
  const where = boardWhere({ ...args, categories: ['Music', 'Food & Drink'], subTags: ['Jazz', 'Wine Tasting'] })
  assert.equal(where.category, undefined, 'the plain category gate gives way to the style clauses')
  const and = (where.AND ?? []) as any[]
  const clause = and.find((c) => Array.isArray(c?.OR) && c.OR.some((b: any) => b?.category === 'Music'))
  assert.ok(clause, 'the style clause exists')
  assert.deepEqual(clause.OR, [
    { category: 'Music', subTags: { hasSome: ['Jazz'] } },
    { category: 'Food & Drink', subTags: { hasSome: ['Wine Tasting'] } },
  ])
})

test('a picked category with no style of its own selected stays whole', () => {
  const where = boardWhere({ ...args, categories: ['Music', 'Arts & Culture'], subTags: ['Jazz'] })
  const and = (where.AND ?? []) as any[]
  const clause = and.find((c) => Array.isArray(c?.OR) && c.OR.some((b: any) => b?.category === 'Music'))
  assert.ok(clause, 'the style clause exists')
  assert.deepEqual(clause.OR, [
    { category: 'Music', subTags: { hasSome: ['Jazz'] } },
    { category: 'Arts & Culture' },
  ])
})

test('styles with no category picked gate on the styles alone', () => {
  const where = boardWhere({ ...args, subTags: ['Jazz'] })
  const and = (where.AND ?? []) as any[]
  assert.ok(and.some((c) => Array.isArray(c?.subTags?.hasSome) && c.subTags.hasSome.includes('Jazz')), 'the styles gate on their own')
})

test('no styles keeps the plain category gate', () => {
  const where = boardWhere({ ...args, categories: ['Music'] })
  assert.deepEqual(where.category, { in: ['Music'] })
})

test('a board search word also matches the catalogue subTags', () => {
  // A jazz night the catalogue tags 'Jazz' must match a search for "jazz"
  // even when its title never says the word — the tag arm Ask's text clause
  // already has. Without it the word only ever matched title and venue text.
  const where = boardWhere({ ...args, search: 'jazz' })
  const and = (where.AND ?? []) as any[]
  const clause = and.find((c) => Array.isArray(c?.OR) && c.OR.some((b: any) => b?.title?.contains === 'jazz'))
  assert.ok(clause, 'the word clause exists')
  const tagArm = clause.OR.find((b: any) => Array.isArray(b?.subTags?.hasSome))
  assert.ok(tagArm, 'the word clause carries a subTags arm')
  assert.ok(tagArm.subTags.hasSome.includes('Jazz'), 'the stored Jazz tag is among the searched forms')
})

test('the map counts partition the board\u2019s stated set: pinned + unpinned = total', () => {
  // The chip's three numbers come from the one full gathered set (H8):
  // the stated set is the whole set less the ended rows — the same rule
  // boardEndedCount applies — and every counted row is either pinned or
  // without a location, so the three numbers can never contradict the
  // board or each other.
  const today = '2026-12-05'
  const pin = { latitude: -33.89, longitude: 151.19 }
  const rows = [
    { date: new Date('2026-12-05T00:00:00Z'), time: '19:00', endTime: '20:00', ...pin },
    { date: new Date('2026-12-05T00:00:00Z'), time: '20:00', endTime: '21:00', ...pin },
    { date: new Date('2026-12-05T00:00:00Z'), time: '19:30', endTime: '20:30', latitude: null, longitude: null },
    { date: new Date('2026-12-05T00:00:00Z'), time: null, endTime: null, latitude: null, longitude: null },
    // Already over by midday: excluded from all three numbers, pinned or not.
    { date: new Date('2026-12-05T00:00:00Z'), time: '09:00', endTime: '10:00', ...pin },
    { date: new Date('2026-12-05T00:00:00Z'), time: '08:00', endTime: '09:00', latitude: null, longitude: null },
  ]
  const span = { dateFrom: today, dateTo: today }
  const counts = boardMapCounts(rows, span, today, 12 * 60)
  assert.deepEqual(counts, { pinned: 2, total: 4, unpinned: 2 })
  assert.equal(counts.pinned + counts.unpinned, counts.total)
  assert.equal(counts.total, rows.length - boardEndedCount(rows, span, today, 12 * 60), 'the total is the stated set boardEndedCount leaves')
})

test('the map counts judge a spanning board\u2019s rows on their own dates', () => {
  const today = '2026-12-05'
  const pin = { latitude: -33.89, longitude: 151.19 }
  const rows = [
    { date: new Date('2026-12-05T00:00:00Z'), time: '09:00', endTime: '10:00', ...pin },
    { date: new Date('2026-12-06T00:00:00Z'), time: '09:00', endTime: '10:00', ...pin },
    { date: new Date('2026-12-06T00:00:00Z'), time: '09:00', endTime: '10:00', latitude: null, longitude: null },
  ]
  const counts = boardMapCounts(rows, { dateFrom: today, dateTo: '2026-12-06' }, today, 12 * 60)
  assert.deepEqual(counts, { pinned: 1, total: 2, unpinned: 1 }, 'today\u2019s finished listing is out; tomorrow\u2019s morning listing is upcoming, not ended')
})

test('the map counts hold at the boundaries: empty set, none pinned, all pinned', () => {
  const today = '2026-12-05'
  const span = { dateFrom: today, dateTo: today }
  assert.deepEqual(boardMapCounts([], span, today, 12 * 60), { pinned: 0, total: 0, unpinned: 0 })
  const unpinned = [{ date: new Date('2026-12-05T00:00:00Z'), time: '19:00', endTime: '20:00', latitude: null, longitude: null }]
  assert.deepEqual(boardMapCounts(unpinned, span, today, 12 * 60), { pinned: 0, total: 1, unpinned: 1 })
  const pinned = [{ date: new Date('2026-12-05T00:00:00Z'), time: '19:00', endTime: '20:00', latitude: -33.89, longitude: 151.19 }]
  assert.deepEqual(boardMapCounts(pinned, span, today, 12 * 60), { pinned: 1, total: 1, unpinned: 0 })
  // A half-located row is no pin at all — the markers draw on the same pair.
  const half = [{ date: new Date('2026-12-05T00:00:00Z'), time: '19:00', endTime: '20:00', latitude: -33.89, longitude: null }]
  assert.deepEqual(boardMapCounts(half, span, today, 12 * 60), { pinned: 0, total: 1, unpinned: 1 })
})


test('board shaping nulls derivative manifests with a redacted image and strips internals', () => {
  const redacted = sanitiseBoardImage({
    imageUrl: null,
    imageWidth: 1200, imageHeight: 900, imageColor: '#a33', imageBlur: 'data:image/webp;base64,KIDS',
    imageDisplay: { v: 1, base: 'https://cdn.example/kids', widths: [480], attempts: 1, hash: 'kids' },
    imageAsset: { status: 'OK', width: 10, height: 10, variants: { base: 'https://cdn.example/kids', sizes: { card: [400] } } },
  })
  assert.equal(redacted.imageDisplay, null)
  assert.equal(redacted.imageAsset, null)
  // Picture-derived fields clear too: blur is a miniature of the
  // redacted picture, colour/dimensions describe it.
  assert.equal(redacted.imageBlur, null)
  assert.equal(redacted.imageColor, null)
  assert.equal(redacted.imageWidth, null)
  assert.equal(redacted.imageHeight, null)
  assert.ok(!JSON.stringify(redacted).includes('KIDS'))

  const kept = sanitiseBoardImage({
    imageUrl: 'https://img.example/poster.jpg',
    imageWidth: 800, imageHeight: 600, imageColor: '#123', imageBlur: 'data:image/webp;base64,OK',
    imageDisplay: { v: 1, base: 'https://cdn.example/poster', widths: [480, 960], attempts: 2, hash: 'poster', failed: false, sourceUrl: 'https://img.example/poster.jpg' },
    imageAsset: { status: 'ENHANCED', width: 800, height: 600, sourceUrl: 'https://img.example/poster.jpg', variants: { base: 'https://cdn.example/poster', sizes: { card: [400] } } },
  })
  assert.deepEqual(kept.imageDisplay, { v: 1, base: 'https://cdn.example/poster', widths: [480, 960] })
  assert.equal(kept.imageBlur, 'data:image/webp;base64,OK', 'present image keeps its placeholder fields')
  assert.equal(kept.imageColor, '#123')
  assert.deepEqual(kept.imageAsset, {
    width: 800, height: 600,
    variants: { base: 'https://cdn.example/poster', sizes: { card: [400] } },
  })

  const pending = sanitiseBoardImage({
    imageUrl: 'https://img.example/poster.jpg',
    imageDisplay: { v: 1, pending: true, attempts: 0 },
    imageAsset: { status: 'PENDING', width: null, height: null, variants: null },
  })
  assert.equal(pending.imageDisplay, null, 'pending internals never leave')
  assert.equal(pending.imageAsset, null)
})

test('LOW_RES exposes only the lowQuality holding boolean, nested included', () => {
  const low = sanitiseBoardImage({
    imageUrl: 'https://img.example/tiny.jpg',
    imageDisplay: { v: 1, base: 'https://cdn.example/tiny', widths: [480], lowQuality: true, attempts: 4, hash: 'tiny', pending: false, sourceUrl: 'https://img.example/tiny.jpg' },
    imageAsset: {
      status: 'LOW_RES', width: 200, height: 150, sourceUrl: 'https://img.example/tiny.jpg',
      variants: { base: 'https://cdn.example/tiny', sizes: { card: [400], bogus: [1] }, v: 1, hash: 'nested-hash', attempts: 9 },
    },
  } as any)
  assert.deepEqual(low.imageDisplay, { v: 1, base: 'https://cdn.example/tiny', widths: [480], lowQuality: true })
  assert.deepEqual(low.imageAsset, {
    width: 200, height: 150, lowQuality: true,
    variants: { base: 'https://cdn.example/tiny', sizes: { card: [400] }, v: 1, lowQuality: true },
  })
  const json = JSON.stringify(low)
  for (const banned of ['LOW_RES', 'status', 'attempts', 'hash', 'pending', 'bogus']) {
    assert.ok(!json.includes(banned), `${banned} never leaves`)
  }
  // No servable variants: the holding signal still survives.
  const bare = sanitiseBoardImage({
    imageUrl: 'https://img.example/tiny.jpg',
    imageDisplay: { v: 1, pending: true, attempts: 1 },
    imageAsset: { status: 'LOW_RES', width: 200, height: 150, sourceUrl: 'https://img.example/tiny.jpg', variants: null },
  } as any)
  assert.deepEqual(bare.imageAsset, {
    width: 200, height: 150, lowQuality: true,
    variants: { base: '', sizes: {}, lowQuality: true },
  })
  // Redacted: signal and bases both null with the image.
  const redacted = sanitiseBoardImage({
    imageUrl: null,
    imageDisplay: { v: 1, base: 'https://cdn.example/kids', widths: [480], lowQuality: true , hash: 'kids'},
    imageAsset: { status: 'LOW_RES', width: 200, height: 150, sourceUrl: 'https://img.example/tiny.jpg', variants: { base: 'https://cdn.example/kids', sizes: { card: [400] } } },
  } as any)
  assert.equal(redacted.imageDisplay, null)
  assert.equal(redacted.imageAsset, null)
})

test('whitespace imageUrl is absent and clears every picture derivative', () => {
  const out = sanitiseBoardImage({
    imageUrl: '   ', imageWidth: 10, imageHeight: 10, imageColor: '#123', imageBlur: 'data:x',
    imageDisplay: { v: 1, base: 'https://cdn.example/x', widths: [480] , hash: 'x'},
    imageAsset: { status: 'OK', width: 10, height: 10, variants: { base: 'https://cdn.example/x', sizes: { card: [400] } } },
  } as any)
  assert.equal(out.imageUrl, null)
  assert.equal(out.imageDisplay, null)
  assert.equal(out.imageAsset, null)
  assert.equal(out.imageBlur, null)
})
