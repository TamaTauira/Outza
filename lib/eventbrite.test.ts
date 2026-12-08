import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CITIES } from './cities'
import { readPrice } from './price'
import { eventbriteExternalId, eventbriteSessionSpans, eventbriteSpanMaySplit, filedCity, freePassMayMarkFree, leafEmptyVerdict, priceFromAvailability } from './sources/eventbrite'

const eventbriteSource = readFileSync(new URL('./sources/eventbrite.ts', import.meta.url), 'utf8')

test('a flattened multi-day run splits into the per-day sessions its description states', () => {
  const e = {
    start_date: '2026-12-03',
    start_time: '08:00:00',
    end_date: '2026-12-05',
    end_time: '17:00:00',
    full_description: [
      'Big brands, low prices! Beauty Warehouse Sale is back.',
      '📅 Thursday 3 Dec: 2pm–5pm',
      '📅 Friday 4 Dec: 8am–5pm',
      '📅 Saturday 5 Dec: 8am–5pm',
      'Card only. No prams in the aisles, please.',
    ].join('\n'),
    summary: 'Big brands, low prices!',
  }
  assert.deepEqual(eventbriteSessionSpans(e), [
    { date: '2026-12-03', time: '14:00', endDate: null, endTime: '17:00' },
    { date: '2026-12-04', time: '08:00', endDate: null, endTime: '17:00' },
    { date: '2026-12-05', time: '08:00', endDate: null, endTime: '17:00' },
  ])
})

test('a multi-day run without a per-day schedule in its text keeps its one structured span', () => {
  const e = {
    start_date: '2026-12-03',
    start_time: '08:00:00',
    end_date: '2026-12-05',
    end_time: '17:00:00',
    full_description: 'Three days of bargains. Doors open early; come hungry.',
    summary: 'Three days of bargains.',
  }
  assert.deepEqual(eventbriteSessionSpans(e), [
    { date: '2026-12-03', time: '08:00:00', endDate: '2026-12-05', endTime: '17:00:00' },
  ])
  const single = { start_date: '2026-12-03', start_time: '19:00:00', end_date: '2026-12-03', end_time: '22:00:00', full_description: 'One night only. Friday 4 Dec: 8am–5pm is next week’s show.', summary: '' }
  assert.equal(eventbriteSessionSpans(single).length, 1)
})

test('the live /d/ feed shape (full_description null) can only ever yield the flattened span', () => {
  // The /d/ search payload carries a full_description key whose value is
  // null for real events (verified against the live feed on 2026-12-03:
  // 20 of 20 results null). With only the summary to read, the split cannot
  // engage at ingest — which is why storeResults fetches the event page for
  // would-be multi-day runs and retries with its text.
  const feedShape = {
    start_date: '2026-12-03',
    start_time: '08:00:00',
    end_date: '2026-12-05',
    end_time: '17:00:00',
    full_description: null,
    summary: 'Big brands, low prices! Shop amazing deals across cosmetics, skincare, haircare, fragrance and body care at our warehouse sale.',
  }
  assert.deepEqual(eventbriteSessionSpans(feedShape), [
    { date: '2026-12-03', time: '08:00:00', endDate: '2026-12-05', endTime: '17:00:00' },
  ])
  // The same result enriched with the event page's description text (the
  // shape eventbriteDescriptionFromHtml returns for this very event) splits.
  const pageText = [
    'Beauty Warehouse Sale is here!',
    'Shop big beauty brands for low prices across cosmetics, skincare, haircare, fragrance and body care.',
    '📍 25 Hiles St, Alexandria NSW 2015',
    '📅 Thursday 3 Dec: 2pm–5pm',
    '📅 Friday 4 Dec: 8am–5pm',
    '📅 Saturday 5 Dec: 8am–5pm',
    'Card only.',
  ].join('\n')
  assert.deepEqual(eventbriteSessionSpans({ ...feedShape, full_description: pageText }), [
    { date: '2026-12-03', time: '14:00', endDate: null, endTime: '17:00' },
    { date: '2026-12-04', time: '08:00', endDate: null, endTime: '17:00' },
    { date: '2026-12-05', time: '08:00', endDate: null, endTime: '17:00' },
  ])
})

test('only a would-be multi-day run earns an event-page fetch, never an overnight session', () => {
  // The warehouse span: three calendar days of daytime hours.
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-03', start_time: '08:00:00', end_date: '2026-12-05', end_time: '17:00:00' }), true)
  // A two-day daytime run still may state per-day times.
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-03', start_time: '08:00:00', end_date: '2026-12-04', end_time: '17:00:00' }), true)
  // A club night crossing one midnight is a single session, not a run.
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-04', start_time: '20:00:00', end_date: '2026-12-05', end_time: '05:00:00' }), false)
  // Same-day and missing spans never split.
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-03', start_time: '19:00:00', end_date: '2026-12-03', end_time: '22:00:00' }), false)
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-03', end_date: null }), false)
  assert.equal(eventbriteSpanMaySplit(null), false)
  // A feed-supplied full description does not settle it either way: the
  // split reads the longer of that text and the summary, and the page
  // text can segment differently — the span still earns the fetch.
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-03', start_time: '08:00:00', end_date: '2026-12-05', end_time: '17:00:00', full_description: 'Thursday 3 Dec: 2pm-5pm' }), true)
  // The day count is the splitter's own: it refuses a count over 31, so
  // a season-long exhibition never earns a fetch, and exactly 31 days
  // is the boundary. A span ending at midnight closes the day before
  // and counts one day fewer — 32 calendar days ending 00:00 is a
  // 31-day run and still earns the fetch; the same span ending 17:00
  // counts 32 and does not. A one-day count (two dates, midnight end)
  // can never split.
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-03', start_time: '08:00:00', end_date: '2027-03-05', end_time: '17:00:00' }), false)
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-03', start_time: '08:00:00', end_date: '2027-01-02', end_time: '17:00:00' }), true)
  assert.equal(eventbriteSpanMaySplit({ start_date: '2027-01-01', start_time: '08:00:00', end_date: '2027-02-01', end_time: '00:00:00' }), true)
  assert.equal(eventbriteSpanMaySplit({ start_date: '2027-01-01', start_time: '08:00:00', end_date: '2027-02-01', end_time: '17:00:00' }), false)
  assert.equal(eventbriteSpanMaySplit({ start_date: '2026-12-03', start_time: '08:00:00', end_date: '2026-12-04', end_time: '00:00:00' }), false)
})

test('an empty leaf is a clean read only when the listing itself reports no events', () => {
  // Nothing there, and the listing says so: clean.
  assert.equal(leafEmptyVerdict({ results: [], objectCount: 0 }), 'clean')
  // Nothing returned, but the listing reports hundreds of events: the
  // response came back reduced or filtered — the leaf was not read, and
  // must count as under-covered so retirement never treats the sweep as
  // covering it.
  assert.equal(leafEmptyVerdict({ results: [], objectCount: 512 }), 'phantom')
  // Rows in hand are a read either way.
  assert.equal(leafEmptyVerdict({ results: [{}], objectCount: 512 }), 'clean')
})

test('the walk splits a failed window before abandoning anything, and logs every finished leaf', () => {
  // A failed first page used to abandon the whole (up to 31-day) window
  // unsplit. Now the failure branch tries the split first; only an
  // unsplittable single-day leaf is abandoned, loudly, and noted as a
  // failure so the sweep cannot close over the gap.
  const failBranch = eventbriteSource.indexOf('if (!first) {')
  assert.ok(failBranch >= 0)
  const block = eventbriteSource.slice(failBranch, failBranch + 1200)
  assert.match(block, /scrapeSplitWindow\(city, path, forceFree, start, end, walk\)/)
  assert.ok(block.indexOf('scrapeSplitWindow') < block.indexOf('ebNoteFailure'), 'the split must be tried before the failure is noted')
  assert.match(block, /console\.error\(`\[eventbrite\] \$\{city\.name\} \$\{path\} \$\{start\}\.\.\$\{end\}: first page failed and the window cannot split/)
  // Leaf completions report their saved counts against the listing's own
  // reported total, including the empty leaf: per-leaf coverage is
  // provable from the log after the fact.
  assert.match(eventbriteSource, /console\.log\(`\[eventbrite\] leaf done \$\{city\.name\} \$\{path\} \$\{start\}\.\.\$\{end\}: \$\{saved\} saved \(listing reports \$\{first\.objectCount\} events\)`\)/)
  assert.match(eventbriteSource, /leaf counts as under-covered, not read/)
  // A phantom leaf (reports events, returns none) parks the walk as a
  // failure so the sweep stays open and resumes there — and a leaf the
  // walk was sent back to re-read, phantom again, is accepted loudly
  // rather than starving every future sweep's completion.
  const phantomBranch = eventbriteSource.indexOf("leafEmptyVerdict(first) === 'phantom'")
  assert.ok(phantomBranch >= 0)
  const pBlock = eventbriteSource.slice(phantomBranch, phantomBranch + 2200)
  assert.match(pBlock, /ebNoteFailure\(walk, start, end, 1\)/)
  assert.match(pBlock, /accepting the leaf as covered/)
  assert.ok(pBlock.indexOf('ebNoteFailure') < pBlock.indexOf('accepting the leaf as covered'), 'the failure park must come before the repeat-acceptance')
  // The acceptance requires the resume position's parked provenance,
  // not just its coordinates — a completion marker for day D is
  // byte-identical to a park at leaf [D+1, D+1] without it.
  assert.match(pBlock, /walk\.resume\.parked === true/)
})

test('every gated split fetch leaves exactly one log line, and a null fetch warns', () => {
  // The split fetch used to be silent in two of its three failure
  // modes: a bot-protection body extracts to no description, and a
  // spent source budget makes fetchHtml return without fetching —
  // neither left a trace, so a split that never engaged could not be
  // diagnosed from the log. The gate block now reports each gated
  // event exactly once, sizes only, and warns when the fetch came
  // back null.
  const gate = eventbriteSource.indexOf('if (spans.length === 1 && eventbriteSpanMaySplit(e)) {')
  assert.ok(gate >= 0)
  const block = eventbriteSource.slice(gate, gate + 2400)
  // The line is built after the fetch and the split retry, so spans
  // is the count the save below will use.
  assert.ok(block.indexOf('await fetchHtml(page)') < block.indexOf('const splitLine'), 'the log line must follow the fetch it reports')
  assert.ok(block.indexOf('eventbriteSessionSpans({ ...e, full_description: full })') < block.indexOf('const splitLine'), 'the log line must follow the split retry it reports')
  assert.match(block, /`\[eventbrite\] split fetch \$\{eventbriteExternalId\(e\)\}: fetch=\$\{fetchState\} html=\$\{html \? Buffer\.byteLength\(html, 'utf8'\) : 'null'\} desc=\$\{full\?\.length \?\? 0\} spans=\$\{spans\.length\}`/)
  // One emission site for the success case, one for the null case:
  // exactly one line per gated event, at warn level when html is null.
  // The counts are file-wide, so a second emission site added anywhere
  // fails here rather than double-logging in production.
  assert.match(block, /if \(html\) console\.log\(splitLine\)\s+else console\.warn\(splitLine\)/)
  assert.equal((eventbriteSource.match(/console\.log\(splitLine\)/g) ?? []).length, 1)
  assert.equal((eventbriteSource.match(/console\.warn\(splitLine\)/g) ?? []).length, 1)
  // The budget cause is classified from the budget state itself, not
  // guessed from the null: sourceOverBudget is read before the fetch
  // (a capture taken after it could never see the pre-fetch state)
  // and again after a null return (the 429 retry loop can spend the
  // last of the budget mid-fetch).
  assert.match(block, /const budgetGone = sourceOverBudget\(\)/)
  assert.ok(block.indexOf('const budgetGone = sourceOverBudget()') < block.indexOf('await fetchHtml(page)'), 'the pre-fetch budget capture must precede the fetch')
  assert.match(block, /budgetGone \|\| sourceOverBudget\(\)/)
  assert.match(eventbriteSource, /import \{[^}]*\bsourceOverBudget\b[^}]*\} from '@\/lib\/source-budget'/)
})

test('eventbrite events carry their source id as externalId', () => {
  assert.equal(eventbriteExternalId({ id: 123456789 }), '123456789')
  assert.equal(eventbriteExternalId({ id: '98765' }), '98765')
  assert.equal(eventbriteExternalId({ id: '' }), null)
  assert.equal(eventbriteExternalId({}), null)
  assert.equal(eventbriteExternalId(null), null)
  assert.equal(eventbriteExternalId(undefined), null)
})

test('a paid ticket class wins over the is_free flag in the availability price', () => {
  const mixed = priceFromAvailability({
    is_free: true,
    minimum_ticket_price: { major_value: '0' },
    maximum_ticket_price: { major_value: '25' },
  })
  assert.notEqual(mixed, 'Free')
  assert.equal(readPrice(mixed).isFree, false)
  assert.equal(readPrice(mixed).max, 25)
  assert.equal(priceFromAvailability({ is_free: true }), 'Free')
  assert.equal(
    priceFromAvailability({ minimum_ticket_price: { major_value: '20' }, maximum_ticket_price: { major_value: '40' } }),
    '$20 – $40',
  )
  assert.equal(priceFromAvailability(null), null)
})

test('zero-only Eventbrite amounts without is_free are unknown, not free (P1-014)', () => {
  assert.equal(
    priceFromAvailability({ is_free: false, minimum_ticket_price: { major_value: '0' }, maximum_ticket_price: { major_value: '0' } }),
    null,
  )
  assert.equal(
    priceFromAvailability({ minimum_ticket_price: { major_value: '0' }, maximum_ticket_price: { major_value: '0' } }),
    null,
  )
  assert.equal(priceFromAvailability({ is_free: false, minimum_ticket_price: { major_value: '0' } }), null)
  // The explicit free signal still certifies free, zero amounts or none.
  assert.equal(
    priceFromAvailability({ is_free: true, minimum_ticket_price: { major_value: '0' }, maximum_ticket_price: { major_value: '0' } }),
    'Free',
  )
  assert.equal(priceFromAvailability({ is_free: true }), 'Free')
})

test('the free-events pass may mark an event free only on positive evidence of free', () => {
  // Some free classes, some paid: not a free event, however the passes land.
  assert.equal(freePassMayMarkFree({ is_free: true, maximum_ticket_price: { major_value: '25' } }, 'Free'), false)
  assert.equal(freePassMayMarkFree(null, '$20'), false)
  // The is_free flag alone is not evidence. This case used to return true:
  // with no amount evidence anywhere, the bare flag certified the event free
  // by itself — and a 'Free' price string derived from that same flag counted
  // as corroboration. Both routes are circular and now return false.
  assert.equal(freePassMayMarkFree({ is_free: true }, null), false)
  assert.equal(freePassMayMarkFree({ is_free: true }, 'Free'), false)
  // Positive evidence from actual amounts: $0 amounts mark free, with or
  // without the flag, and a $0 maximum needs no flag at all. A positive
  // amount alongside the flag still blocks.
  assert.equal(
    freePassMayMarkFree({ is_free: true, minimum_ticket_price: { major_value: '0' }, maximum_ticket_price: { major_value: '0' } }, null),
    true,
  )
  assert.equal(
    freePassMayMarkFree({ minimum_ticket_price: { major_value: '0' }, maximum_ticket_price: { major_value: '0' } }, 'Free'),
    true,
  )
  assert.equal(freePassMayMarkFree({ is_free: true, maximum_ticket_price: { major_value: '25' } }, null), false)
  assert.equal(freePassMayMarkFree({ maximum_ticket_price: { major_value: '0' } }, null), true)
  // A wholly-Free resolved price from the destination lookup still counts.
  assert.equal(freePassMayMarkFree(null, 'Free'), true)
  // No price evidence at all: the free listing alone is not proof.
  assert.equal(freePassMayMarkFree(null, null), false)
  assert.equal(freePassMayMarkFree({}, null), false)
})

test('a pin-less eventbrite result files by its address, not the searched city', () => {
  const perth = CITIES.find((c) => c.name === 'Perth')!
  // Wellington, New Zealand, surfaced on a Perth search: positively
  // foreign, so it is skipped rather than filed under Perth.
  assert.equal(filedCity(perth, NaN, NaN, '54 Courtenay Place, Te Aro, Wellington 6011, New Zealand'), null)
  // A Tasmanian address files under Hobart.
  assert.equal(filedCity(perth, NaN, NaN, '1 Davey Street, Hobart TAS 7000'), 'Hobart')
  // A Sydney address on a Perth search files under Sydney.
  assert.equal(filedCity(perth, NaN, NaN, '123 Pitt Street, Sydney NSW 2000'), 'Sydney')
  // A country word inside a street name is not foreign evidence.
  assert.equal(filedCity(perth, NaN, NaN, '10 France Street, Auburn NSW 2144'), 'Sydney')
  // An address stating another state, with no resolvable catalogue place,
  // is skipped rather than filed under the searched city.
  assert.equal(filedCity(perth, NaN, NaN, '1 Beach Road, VIC 3220'), null)
  // No evidence at all: the searched city remains the fallback.
  assert.equal(filedCity(perth, NaN, NaN, 'Unit 4, 12 Smith Street'), 'Perth')
  assert.equal(filedCity(perth, NaN, NaN, null), 'Perth')
})
