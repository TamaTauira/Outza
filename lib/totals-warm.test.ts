import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CITIES } from './cities'
import { warmTotalsCities } from './refresh'
import { REFRESH_CHUNKS, TOTALS_WARM_BUDGET_MS, TOTALS_WARM_CITY_BUDGET_MS } from './refresh-plan'
import { CRON_EVERY_MS } from './ops/watchdog'

test('the totals warm budgets fit their own invocation, with nothing else drawing on them', () => {
  assert.ok(TOTALS_WARM_CITY_BUDGET_MS <= TOTALS_WARM_BUDGET_MS, 'a city can never be offered more than the whole warm')
  // The warm is its own cron chunk now (minute 29), so its wall clock
  // is the whole invocation: the 240s cap leaves 60s of the 300s
  // function limit for the invalidation before the walk and the cron
  // route's heartbeat and response after it. As finalize's last step
  // the warm had only a 60s cap on whatever the post-steps left, and
  // saturated cycles starved it to zero.
  assert.equal(TOTALS_WARM_BUDGET_MS, 240_000)
  assert.equal(TOTALS_WARM_CITY_BUDGET_MS, 120_000)
  assert.ok(TOTALS_WARM_BUDGET_MS + 60_000 <= 300_000, 'the warm leaves headroom inside its own function limit')
})

test('the warm walks every catalogue city, two at a time', async () => {
  assert.equal(CITIES.length, 9, 'the catalogue is nine cities')
  const seen: string[] = []
  const budgets = new Map<string, number>()
  let active = 0
  let maxActive = 0
  const outcome = await warmTotalsCities(CITIES, async (city, budgetMs) => {
    budgets.set(city.name, budgetMs)
    active++
    maxActive = Math.max(maxActive, active)
    await new Promise((r) => setTimeout(r, 5))
    active--
    seen.push(city.name)
    return true
  }, { budgetMs: TOTALS_WARM_BUDGET_MS, cityBudgetMs: TOTALS_WARM_CITY_BUDGET_MS })
  assert.deepEqual([...seen].sort(), CITIES.map((c) => c.name).sort(), 'every catalogue city was warmed')
  assert.deepEqual(outcome.warmed, CITIES.map((c) => c.name), 'all nine warmed, reported in catalogue order')
  assert.deepEqual(outcome.failed, [])
  assert.deepEqual(outcome.skipped, [])
  assert.equal(maxActive, 2, 'the walk runs two cities at a time, never more')
  for (const city of CITIES) {
    assert.equal(budgets.get(city.name), TOTALS_WARM_CITY_BUDGET_MS, `${city.name} was offered the full per-city budget while the warm's clock was fresh`)
  }
})

test('one city failing does not stop the walk or the cities behind it', async () => {
  const attempted: string[] = []
  const outcome = await warmTotalsCities(CITIES, async (city) => {
    attempted.push(city.name)
    if (city.name === 'Perth') throw new Error('scan timed out')
    if (city.name === 'Darwin') return false
    return true
  }, { budgetMs: TOTALS_WARM_BUDGET_MS, cityBudgetMs: TOTALS_WARM_CITY_BUDGET_MS })
  assert.deepEqual([...attempted].sort(), CITIES.map((c) => c.name).sort(), 'every city was attempted despite the failures')
  assert.deepEqual(outcome.failed, ['Perth', 'Darwin'], 'a throw and a false both count as that city failing, nothing more')
  assert.deepEqual(outcome.warmed, CITIES.map((c) => c.name).filter((n) => n !== 'Perth' && n !== 'Darwin'))
  assert.deepEqual(outcome.skipped, [])
})

test('cities the warm budget runs out on are skipped, not failed, and offers shrink to what is left', async () => {
  let t = 0
  const budgets = new Map<string, number>()
  const outcome = await warmTotalsCities(CITIES, async (city, budgetMs) => {
    budgets.set(city.name, budgetMs)
    t += 30_000 // each city consumes 30s of the warm's wall clock
    return true
  }, { budgetMs: 50_000, cityBudgetMs: 45_000, now: () => t })
  // The first wave starts against a fresh clock: Sydney is offered
  // the per-city cap. Its 30s of work leaves 20s, so Melbourne's
  // offer is capped by what remains, not by the per-city budget.
  // Together they overrun the 50s warm, so every later city is
  // skipped rather than started with no time to finish.
  assert.equal(budgets.get('Sydney'), 45_000)
  assert.equal(budgets.get('Melbourne'), 20_000, 'an offer is the smaller of the per-city budget and the time left in the warm')
  assert.deepEqual(outcome.warmed, ['Sydney', 'Melbourne'])
  assert.deepEqual(outcome.failed, [])
  assert.deepEqual(outcome.skipped, CITIES.map((c) => c.name).slice(2))
})

test('the warm runs as its own cron chunk: invalidate first, then warm, and finalize no longer warms', () => {
  // The warm used to be finalize's last step, downstream of post-steps
  // whose budgets are non-cancelling races; on saturated cycles the
  // finalize invocation was killed before it ever ran, and the totals
  // were never recomputed. As its own chunk (minute 29, after
  // finalize's latest possible end) nothing upstream can starve it.
  // The warm still runs after the quality and retirement passes —
  // their merges, suburb fixes and hides are inputs to the totals —
  // because minute 29 follows the whole finalize invocation. Pin the
  // placement at source level: no CI step type-checks, and the
  // ordering is the design.
  const src = readFileSync(new URL('./refresh.ts', import.meta.url), 'utf8')
  const fin = src.slice(src.indexOf('async function finalizeCycle'))
  assert.ok(fin.includes('await invalidatePublicListings()'), 'finalize still invalidates the public listings: renders need the tag dropped hourly')
  assert.equal(fin.includes('warmSuburbTotals'), false, 'finalize no longer warms: the warm has its own invocation')
  const runner = src.slice(src.indexOf('export async function runTotalsWarm'), src.indexOf('export type TotalsWarmOutcome'))
  assert.ok(runner.includes('await invalidatePublicListings()'), 'the warm runner invalidates first')
  assert.ok(runner.includes('await warmSuburbTotals()'), 'the warm runner warms the suburb totals')
  assert.ok(runner.indexOf('await invalidatePublicListings()') < runner.indexOf('await warmSuburbTotals()'), 'invalidate-then-warm: the walk recomputes the fills the invalidation dropped instead of serving the cached ones')
  const chunk = src.slice(src.indexOf('export function runRefreshChunk'), src.indexOf('export function refreshAllSources'))
  assert.ok(chunk.includes('chunk.warm'), 'runRefreshChunk branches on the warm chunk flag')
  assert.ok(chunk.includes('runTotalsWarm()'), 'the warm branch runs the warm runner')
  assert.ok(chunk.includes('runWithJobPrisma'), 'the warm runs on the job pool like every other chunk')
  const execute = src.slice(src.indexOf('async function execute'), src.indexOf('async function boundedImagePass'))
  assert.equal(execute.includes('warmSuburbTotals'), false, 'the non-finalize refresh path never warms')
  const invalidate = src.slice(src.indexOf('async function invalidatePublicListings'), src.indexOf('export async function runTotalsWarm'))
  assert.equal(invalidate.includes('warmSuburbTotals'), false, 'the invalidation itself does not warm: several paths call it, only the warm chunk warms')
})

test('the warm fills the suburbs cache as well as the totals, inside the warm context', () => {
  // Renders no longer fill either cache — the fills refuse outside
  // the totals warm — so the warm is the suburbs cache's only
  // filler as well. It fills the entry the renders read (min 1,
  // the call both guide surfaces make) inside the same budgeted
  // warm-context run as the totals read, ahead of it, so a long
  // totals scan cannot crowd the cheaper fill out of the city's
  // budget. Pin the wiring at source level like the placement
  // above.
  const src = readFileSync(new URL('./refresh.ts', import.meta.url), 'utf8')
  const warm = src.slice(src.indexOf('async function warmSuburbTotals'), src.indexOf('async function noteVolume'))
  assert.ok(warm.includes('citySuburbs(city, 1)'), 'the warm fills the suburbs entry the renders read')
  assert.ok(warm.indexOf('citySuburbs(city, 1)') < warm.indexOf('return citySuburbTotals(city)'), 'the suburbs fill runs ahead of the totals read in the same run')
  assert.ok(warm.indexOf('runWithTotalsScanBudget') < warm.indexOf('citySuburbs(city, 1)'), 'the suburbs fill runs inside the warm context, where the fill is not refused')
  // The suburbs read fails safe instead of rejecting, so a fill
  // that never lands returns an empty list: the warm must log
  // that, or a suburbs cache that stays empty behind a green
  // totals outcome is invisible.
  assert.ok(warm.includes('suburb list warm produced no suburbs'), 'an empty suburbs result in the warm is logged, not silently accepted')
  // The warm-context marker doubles as the fills' authorisation:
  // nothing else in refresh.ts may open that context, or a render
  // path added later could quietly regain the right to fill.
  const calls = [...src.matchAll(/runWithTotalsScanBudget\(/g)]
  assert.equal(calls.length, 1, 'refresh.ts opens the totals warm context in exactly one place')
  assert.ok(src.indexOf('runWithTotalsScanBudget(') > src.indexOf('async function warmSuburbTotals'), 'the single warm-context call site is the totals warm')
})

test('the warm can never reject: its whole body, dynamic import included, sits inside a try/catch', () => {
  // runTotalsWarm awaits warmSuburbTotals unwrapped and returns the
  // cron route's result — a rejection (e.g. the seo-server module
  // failing to load) would fail the warm invocation's response and
  // lose the summary line the runtime logs are checked against. Every
  // budgeted step guards its own failures; the warm must too, at its
  // top level, not just per city. Pin it at source level like the
  // placement above.
  const src = readFileSync(new URL('./refresh.ts', import.meta.url), 'utf8')
  const warm = src.slice(src.indexOf('async function warmSuburbTotals'), src.indexOf('async function noteVolume'))
  const importAt = warm.indexOf("await import('@/lib/seo-server')")
  assert.ok(importAt > -1, 'the warm still loads the totals read from seo-server')
  assert.ok(warm.indexOf('try {') > -1 && warm.indexOf('try {') < importAt, 'the try opens before the dynamic import, so a module-load failure is caught too')
  assert.ok(warm.indexOf('} catch (err) {') > importAt, 'the catch closes around the import and the walk')
  assert.ok(warm.includes("console.error('[refresh] suburb totals warm failed'"), 'a caught failure is logged, not swallowed silently')
  assert.equal(warm.includes('throw'), false, 'the warm never rethrows: it returns normally on every path')
})

test('every refresh chunk has a watchdog heartbeat entry, so a silent chunk raises a fault', () => {
  // The cron route writes a `refresh-<chunk id>` heartbeat for every
  // chunk, but the watchdog only alerts on names listed in
  // CRON_EVERY_MS. The totals-warm chunk shipped without an entry, so
  // it could have gone quiet forever and never raised a fault. Pin the
  // whole table against the chunk list so the two cannot drift apart
  // again when the next chunk is added.
  for (const chunk of REFRESH_CHUNKS) {
    assert.equal(CRON_EVERY_MS[`refresh-${chunk.id}`], 60 * 60 * 1000, `missing hourly watchdog entry for refresh-${chunk.id}`)
  }
})
