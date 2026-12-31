import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { cityDef } from './cities'
import {
  runWithTotalsScanBudget,
  sharedSuburbScan,
  suburbCountsFromRows,
  suburbGuideTotalsFromRows,
  type LandingLocal,
  type SuburbCountRow,
} from './seo-server'
import { cachedSitemapXml } from './sitemap-data'
import { epochDay, ingestBurstDue, INGEST_BURST_HOUR_UTC, INGEST_STALE_AFTER_MS } from './refresh-cadence'
import { CRON_EVERY_MS, CRON_LATE_AFTER_MS, lateHeartbeats } from './ops/watchdog'
import { drainChainDue, drainDepth, LOCAL_IMPORT_DRAIN_MAX_CHAINS, PRICE_ENRICH_DRAIN_MAX_CHAINS } from './ingest-drain'
import { planLocalImportBatch, LOCAL_IMPORT_BATCH_SIZE } from './local-import'
import { assessRefreshCycle, chunkHeartbeatDue, sourceLogStatus, type CycleLog } from './refresh-plan'

/**
 * Cost-decrease batch (1 Jan 2027): database egress trims that must
 * not change behaviour or freshness.
 *
 * P1 census: a Prisma update/create/upsert without `select`
 * returns the whole row (~2.5-3.5KB for Event, description and
 * image payloads included) even when the caller discards it. The
 * hot ingest/finalize paths below write fire-and-forget, so every
 * such write must select only what its caller reads (id, or the
 * owner-alert fields reportFault reads). updateMany/createMany
 * return a count only and are exempt by construction.
 */

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (path: string) => readFileSync(join(root, path), 'utf8')

/** The argument text of the call whose opening paren is at `open`, string-aware. */
function callArgs(src: string, open: number): string {
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return src.slice(open, i + 1)
  }
  throw new Error('unbalanced call')
}

const HOT_WRITES: Record<string, string[]> = {
  'lib/event-store.ts': ['event'],
  'lib/event-overrides.ts': ['event'],
  'lib/quality-pass.ts': ['event'],
  'lib/local-import.ts': ['localListing'],
  'lib/images/runner.ts': ['event', 'localListing', 'imageAsset', 'imageRun'],
  'lib/images/pipeline.ts': ['imageAsset'],
  'lib/source-record.ts': ['sourceRecord'],
  'lib/owner-alerts.ts': ['ownerAlert'],
}

test('P1 census: hot-path writes select only what the caller reads, never the whole row', () => {
  let checked = 0
  for (const [path, models] of Object.entries(HOT_WRITES)) {
    const src = read(path)
    const pattern = new RegExp(`\\.(${models.join('|')})\\.(update|create|upsert)\\(`, 'g')
    for (const match of src.matchAll(pattern)) {
      const args = callArgs(src, match.index + match[0].length - 1)
      const line = src.slice(0, match.index).split('\n').length
      assert.match(args, /\bselect:\s*\{/, `${path}:${line} ${match[1]}.${match[2]} returns the full row; add select: { id: true } (or the fields actually read)`)
      checked++
    }
  }
  assert.equal(checked, 35, `the census pins exactly the 35 hot-path writes; a new write joins the census deliberately, a deleted one is noticed (checked ${checked})`)
})

/**
 * P2 equivalence: phase one (suburb totals) and phase two (suburb
 * lists) of the totals warm now group ONE shared scan. The grouping
 * functions must produce byte-identical results from the shared
 * rows as from a private copy, and must not mutate the shared
 * rows — the second phase groups rows the first phase already
 * shaped, including community/school rows whose redaction spreads
 * instead of writing back.
 */

const sydney = cityDef('Sydney')

const sub = (over: Record<string, unknown> = {}): SuburbCountRow => ({
  id: 'a', title: 'Gig Night', date: new Date('2028-03-05T00:00:00Z'), endDate: null, time: '19:00', endTime: null,
  endsAt: null, allDay: false, venueName: 'Enmore Theatre', venueAddress: '118-132 Enmore Rd, Enmore NSW 2042',
  suburb: 'Enmore', city: 'Sydney', ticketUrl: null, source: 'ticketmaster', description: null, organiserName: null,
  communityKey: null, locationVisibility: null, childrenInImage: null, imageKidSafe: null, communityFlags: null,
  ...over,
} as unknown as SuburbCountRow)

const fixtureRows = (): SuburbCountRow[] => [
  sub({ id: 'a' }),
  // Duplicate showing of 'a': collapses in both groupings.
  sub({ id: 'b', source: 'eventbrite' }),
  sub({ id: 'c', title: 'Other Gig', venueName: 'The Vanguard' }),
  sub({ id: 'd', suburb: 'Newtown', title: 'Solo Show', venueName: 'King Street Theatre', venueAddress: '644 King St, Newtown NSW 2042' }),
  // Community/school-gated row: redaction must spread, not mutate the shared row.
  sub({
    id: 'e', suburb: 'Newtown', title: 'School Fete', venueName: 'Riverside Primary School',
    venueAddress: '12 Secret St, Newtown NSW 2042', description: 'Fun at 12 Secret St for everyone',
    communityKey: 'school', locationVisibility: 'SUBURB', communityFlags: ['SCHOOL'],
  }),
  sub({ id: 'f', suburb: 'Newtown', title: 'Past Show', date: new Date('2020-01-03T00:00:00Z') }),
]

const fixtureLocals: LandingLocal[] = [{
  id: 'l1', title: 'Newtown Markets', category: 'MARKET', description: '', suburb: 'Newtown', address: '1 King St, Newtown',
  startTime: '09:00', endTime: '15:00', priceNote: null, date: '2028-03-06', schedule: 'One-off', recurring: false, organiserName: 'Sam',
}]

test('P2: totals and lists grouped from one shared scan equal two private scans, rows unmutated', () => {
  const shared = fixtureRows()
  const snapshot = JSON.stringify(shared)
  const locals = fixtureLocals

  // Phase order in the warm: totals first, then lists, same rows.
  const totalsShared = suburbGuideTotalsFromRows(shared, locals, sydney, 1)
  const listsShared = suburbCountsFromRows(shared, sydney, 1)

  const totalsPrivate = suburbGuideTotalsFromRows(fixtureRows(), locals, sydney, 1)
  const listsPrivate = suburbCountsFromRows(fixtureRows(), sydney, 1)

  assert.deepEqual(totalsShared, totalsPrivate, 'suburb totals from the shared scan')
  assert.deepEqual(listsShared, listsPrivate, 'suburb lists from the shared scan')
  assert.equal(JSON.stringify(shared), snapshot, 'grouping never mutates the shared scan rows')
  assert.ok(totalsShared.length > 0 && listsShared.length > 0, 'the fixture actually groups')
})

test('P2: sharedSuburbScan loads once per city|today inside a warm, and evicts failures and truncations', async () => {
  let loads = 0
  const load = async () => ({ rows: fixtureRows(), truncated: false })
  await runWithTotalsScanBudget(25_000, async () => {
    const counting = async () => { loads++; return load() }
    const first = await sharedSuburbScan('Sydney', '2027-03-01', counting)
    const second = await sharedSuburbScan('Sydney', '2027-03-01', counting)
    assert.equal(loads, 1, 'the second phase reuses the first phase scan')
    assert.equal(first, second, 'both phases group the same scan result')
    await sharedSuburbScan('Melbourne', '2027-03-01', counting)
    await sharedSuburbScan('Sydney', '2027-03-02', counting)
    assert.equal(loads, 3, 'a different city or day scans separately')

    let attempts = 0
    const flaky = async () => {
      attempts++
      if (attempts === 1) throw new Error('saturated')
      return { rows: fixtureRows(), truncated: false }
    }
    await assert.rejects(sharedSuburbScan('Perth', '2027-03-01', flaky))
    await sharedSuburbScan('Perth', '2027-03-01', flaky)
    assert.equal(attempts, 2, 'a failed scan is evicted so the later phase can retry')

    let truncations = 0
    const truncated = async () => ({ rows: fixtureRows(), truncated: ++truncations === 1 })
    const partial = await sharedSuburbScan('Hobart', '2027-03-01', truncated)
    assert.equal(partial.truncated, true)
    const retried = await sharedSuburbScan('Hobart', '2027-03-01', truncated)
    assert.equal(retried.truncated, false)
    assert.equal(truncations, 2, 'a truncated scan is evicted so the later phase can retry')
  })

  // Outside a warm there is no memo: every call loads.
  let outside = 0
  const counting = async () => { outside++; return load() }
  await sharedSuburbScan('Sydney', '2027-03-01', counting)
  await sharedSuburbScan('Sydney', '2027-03-01', counting)
  assert.equal(outside, 2, 'no sharing outside the warm context')
})

test('P4a: concurrent cold sitemap hits share one build; a failed build retries', async () => {
  let builds = 0
  const build = async () => {
    builds++
    await new Promise((r) => setTimeout(r, 10))
    return `<xml>${builds}</xml>`
  }
  const [a, b, c] = await Promise.all([
    cachedSitemapXml('cost-egress-test', build),
    cachedSitemapXml('cost-egress-test', build),
    cachedSitemapXml('cost-egress-test', build),
  ])
  assert.equal(builds, 1, 'three concurrent cold hits, one build')
  assert.equal(a, b)
  assert.equal(b, c)
  assert.equal(await cachedSitemapXml('cost-egress-test', build), a, 'the TTL memory serves the built body')
  assert.equal(builds, 1)

  let attempts = 0
  const flaky = async () => {
    attempts++
    if (attempts === 1) throw new Error('db down')
    return '<xml>ok</xml>'
  }
  await assert.rejects(cachedSitemapXml('cost-egress-test-flaky', flaky))
  assert.equal(await cachedSitemapXml('cost-egress-test-flaky', flaky), '<xml>ok</xml>', 'a failed build caches nothing and the next hit retries')
})

test('P6 pins: digest pool memo is run-scoped and User reads never pull the password hash', () => {
  const rank = read('lib/newsletter/rank.ts')
  const index = read('lib/newsletter/index.ts')
  const digest = read('lib/digest.ts')
  assert.match(rank, /export function runWithDigestPoolMemo/, 'the pool memo scope is exported for the digest run')
  assert.match(digest, /runWithDigestPoolMemo\(async \(\) => \{/, 'runDueDigests wraps its send loop in the pool memo')
  for (const [name, src] of [['rank', rank], ['index', index]] as const) {
    assert.doesNotMatch(src, /prisma\.user\.findUnique\(\{ where: \{ id: userId \} \}\)/, `${name}: no unselected full-User read`)
    assert.doesNotMatch(src, /password:\s*true/, `${name}: the password hash is never selected`)
  }
})

/**
 * 48-hour ingest cadence (owner decision, 1 Jan 2027): daily
 * 20 UTC schedules plus an epoch day-parity gate in the routes.
 * Parity must space bursts exactly 48 hours across month/year
 * boundaries and Sydney DST, where a day-of-month schedule
 * cannot.
 */

test('ingest gate: burst days alternate exactly, across month and year boundaries', () => {
  const burstAt = (iso: string) => ingestBurstDue(Date.parse(iso))
  // Anchor pinned, not searched for: 2027-01-01 is an off day
  // and the first burst is 2027-01-02 20:02 UTC. A flipped
  // parity must fail here, not shift the first burst a day.
  assert.equal(burstAt('2027-01-01T20:02:00Z'), false, '2027-01-01 skips')
  assert.equal(burstAt('2027-01-02T20:02:00Z'), true, '2027-01-02 is the first burst')
  assert.equal(burstAt('2027-01-03T20:02:00Z'), false, '2027-01-03 skips')
  // Walk 400 days from the anchor: due, skip, due, skip — no
  // two consecutive dues and no gap over 48 hours, through
  // 31-day months, February and the year turn.
  const start = Date.parse('2027-01-02T20:02:00Z')
  for (let i = 0; i < 400; i++) {
    assert.equal(ingestBurstDue(start + i * 24 * 3600_000), i % 2 === 0, `day offset ${i}`)
  }
  // The whole burst hour shares one parity (all chunks :02-:31
  // inside one UTC day), so finalize assesses the same burst.
  const day = epochDay(start)
  assert.equal(epochDay(Date.parse('2027-06-15T20:31:00Z')) - epochDay(Date.parse('2027-06-15T20:02:00Z')), 0)
  assert.ok(day % 2 === 0)
  // Sydney DST transitions do not move the UTC gate.
  assert.equal(burstAt('2027-04-03T20:02:00Z'), !burstAt('2027-04-04T20:02:00Z'), 'AEDT end weekend still alternates')
  assert.equal(burstAt('2027-10-02T20:02:00Z'), !burstAt('2027-10-03T20:02:00Z'), 'AEDT start weekend still alternates')
  assert.equal(INGEST_BURST_HOUR_UTC, 20)
  assert.equal(INGEST_STALE_AFTER_MS, 54 * 3600_000)
})

test('watchdog: 48-hour jobs fault at 54 hours, never on a healthy off day', () => {
  const t0 = Date.parse('2027-01-02T20:23:00Z')
  const beats = [{ name: 'refresh-finalize', at: t0 }, { name: 'price-enrich', at: t0 }, { name: 'ops-resolve', at: t0 }]
  assert.equal(CRON_EVERY_MS['refresh-finalize'], 48 * 3600_000)
  assert.equal(CRON_LATE_AFTER_MS['refresh-finalize'], 54 * 3600_000)
  assert.deepEqual(lateHeartbeats(beats, t0 + 48 * 3600_000).map((l) => l.name), ['ops-resolve'],
    'at the next burst the ingest heartbeats are exactly on cadence; only the hourly job is late')
  assert.deepEqual(lateHeartbeats(beats, t0 + 54 * 3600_000).filter((l) => l.name !== 'ops-resolve'), [],
    '54 hours exactly is still inside grace')
  const late = lateHeartbeats(beats, t0 + 54 * 3600_000 + 1).filter((l) => l.name !== 'ops-resolve')
  assert.deepEqual(late.map((l) => l.name).sort(), ['price-enrich', 'refresh-finalize'],
    'a missed burst faults 6 hours after it was due')
  assert.equal(late[0].everyMs, 48 * 3600_000)
})

test('cron census: ingest crons daily at 20 UTC, product/ops crons unchanged', () => {
  const vercel = JSON.parse(read('vercel.json')) as { crons: { path: string; schedule: string }[] }
  const gated = vercel.crons.filter((c) => c.path.startsWith('/api/cron/refresh/') || c.path === '/api/cron/price-enrich')
  assert.equal(gated.length, 14, '13 refresh chunks + price-enrich gate with the burst')
  for (const cron of gated) assert.match(cron.schedule, /^\d+ 20 \* \* \*$/, `${cron.path} fires daily in the burst hour`)
  const byPath = new Map(vercel.crons.map((c) => [c.path, c.schedule]))
  assert.equal(byPath.get('/api/cron/digest'), '22 21 * * *', 'digest unchanged')
  assert.equal(byPath.get('/api/cron/watchlist'), '22 22 * * *', 'watchlist unchanged')
  assert.equal(byPath.get('/api/cron/owner-alerts'), '24 * * * *', 'owner-alerts unchanged')
  assert.equal(byPath.get('/api/cron/ops-resolve'), '30 * * * *', 'ops-resolve unchanged')
  assert.equal(byPath.get('/api/cron/synthetic'), '31 * * * *', 'synthetic unchanged')
  assert.equal(byPath.get('/api/cron/sponsorships'), '22 * * * *', 'sponsorships unchanged')
  // The gate runs before any database touch in both routes.
  // Compare call sites, not import lines: the imports name both
  // functions in either order and prove nothing about execution.
  const refresh = read('lib/cron-refresh.ts')
  assert.ok(refresh.indexOf('!ingestBurstDue(Date.now())') !== -1 && refresh.indexOf('!ingestBurstDue(Date.now())') < refresh.indexOf('await getSessionUser()'), 'refresh gate precedes session/DB')
  const price = read('app/api/cron/price-enrich/route.ts')
  assert.ok(price.indexOf('!ingestBurstDue(Date.now())') !== -1 && price.indexOf('!ingestBurstDue(Date.now())') < price.indexOf('await getSessionUser()'), 'price-enrich gate precedes session/DB')
})

test('ISR census: slow guide families lengthened, board and dynamic families untouched', () => {
  const revalidateOf = (path: string) => {
    const match = read(path).match(/export const revalidate = (\d+)/)
    return match ? Number(match[1]) : null
  }
  assert.equal(revalidateOf('app/[city]/[topic]/page.tsx'), 3600)
  assert.equal(revalidateOf('app/[city]/[topic]/[facet]/page.tsx'), 3600)
  assert.equal(revalidateOf('app/[city]/[topic]/[facet]/[rest]/page.tsx'), 3600)
  assert.equal(revalidateOf('app/guides/[slug]/page.tsx'), 21600, 'editorial guides are the slow family')
  assert.equal(revalidateOf('app/(board)/layout.tsx'), 600, 'home/board keeps its window: tonight rails are date-sensitive')
})

test('image ladder Option A: round-up widths only, q75 only', () => {
  const config = read('next.config.js')
  assert.match(config, /deviceSizes: \[480, 750, 960, 1200, 1600, 2560\]/)
  assert.match(config, /imageSizes: \[64, 128, 256, 384\]/)
  assert.match(config, /qualities: \[75\]/)
})

/**
 * Manual optimizer clients (red H1): next/image srcsets remap
 * to the trimmed ladder automatically, but hand-built
 * /_next/image URLs do not — the optimizer 400s any width or
 * quality outside next.config.js deviceSizes/imageSizes/
 * qualities. The square melt (w=640) and the native app
 * (640/828/1440) both broke this way. Census every manual
 * construction in shipped web code: literal w=/q= values, and
 * w=${var}/q=${var} whose variable is assigned numeric
 * literals (ternaries included) in the same file. An
 * unresolvable manual width fails the census — it must be
 * made provable, not assumed.
 */
test('manual /_next/image widths and qualities are all in the configured ladder', () => {
  const config = read('next.config.js')
  const ladderOf = (name: string) => {
    const match = config.match(new RegExp(`${name}: \\[([0-9, ]+)\\]`))
    assert.ok(match, `next.config.js declares ${name}`)
    return new Set(match[1].split(',').map((n) => Number(n.trim())))
  }
  const widths = new Set([...ladderOf('deviceSizes'), ...ladderOf('imageSizes')])
  const qualities = ladderOf('qualities')
  assert.ok(widths.has(750) && !widths.has(640), 'the ladder is the trimmed one this census guards')

  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir))) {
      const rel = `${dir}/${entry}`
      if (statSync(join(root, rel)).isDirectory()) walk(rel)
      else if (/\.(ts|tsx|js|jsx)$/.test(entry) && !/\.test\./.test(entry)) files.push(rel)
    }
  }
  for (const dir of ['app', 'components', 'lib']) walk(dir)
  assert.ok(files.length > 500, `the census walked shipped code (${files.length} files)`)

  let manual = 0
  for (const path of files) {
    const src = read(path)
    // next/image quality props must also be configured qualities.
    for (const match of src.matchAll(/quality=\{(\d+)\}/g)) {
      assert.ok(qualities.has(Number(match[1])), `${path}: quality={${match[1]}} is not a configured quality`)
    }
    // Constructions only: detection code that merely names the
    // path (includes('/_next/image')) builds no URL and is not
    // a manual client.
    for (const match of src.matchAll(/\/_next\/image\?/g)) {
      manual++
      const line = src.slice(0, match.index).split('\n').length
      const context = src.slice(match.index, match.index + 300)
      const check = (kind: 'w' | 'q', allowed: Set<number>) => {
        const literal = context.match(new RegExp(`[?&]${kind}=(\\d+)`))
        if (literal) {
          assert.ok(allowed.has(Number(literal[1])), `${path}:${line} manual ${kind}=${literal[1]} is outside the configured ladder (optimizer 400)`)
          return
        }
        const variable = context.match(new RegExp(`[?&]${kind}=\\$\\{(\\w+)\\}`))
        assert.ok(variable, `${path}:${line} manual /_next/image without a provable ${kind}= in ${JSON.stringify(context.slice(0, 120))}`)
        const assign = src.match(new RegExp(`(?:const|let) ${variable[1]} = ([^\\n]+)`))
        assert.ok(assign, `${path}:${line} manual ${kind}=\${${variable[1]}} is not assigned numeric literals in-file; make it provable`)
        const numbers = assign[1].match(/\d+/g)?.map(Number) ?? []
        assert.ok(numbers.length > 0, `${path}:${line} ${variable[1]} assignment carries no width literal`)
        for (const n of numbers) {
          assert.ok(allowed.has(n), `${path}:${line} manual ${kind} step ${n} (${variable[1]}) is outside the configured ladder (optimizer 400)`)
        }
      }
      check('w', widths)
      check('q', qualities)
    }
  }
  assert.ok(manual >= 1, 'the census found the manual melt construction it exists to guard')
})

/**
 * Drain chaining (red H2): capped invocations chain until the
 * window/queue completes, bounded by progress and the chain
 * cap, with the local-import cursor semantics untouched.
 */
test('local-import drain: a 62-draft window completes in chained batches, then stops', () => {
  const keys = Array.from({ length: 62 }, (_, i) => `import:${String(i).padStart(20, '0')}`)
  let resumeKey: string | null = null
  let depth = 0
  let invocations = 0
  for (;;) {
    invocations++
    const plan = planLocalImportBatch({ keys, resumeKey, attempts: 0 })
    const processed = keys.slice(plan.start, plan.end)
    assert.ok(processed.length <= LOCAL_IMPORT_BATCH_SIZE, 'each invocation keeps the 25-draft blast-radius cap')
    resumeKey = processed[processed.length - 1] ?? resumeKey
    const more = !plan.completesWindow
    if (!drainChainDue({ more, progress: processed.length > 0, depth, maxChains: LOCAL_IMPORT_DRAIN_MAX_CHAINS })) {
      assert.equal(more, false, 'the chain stops because the window completed, not the cap')
      break
    }
    depth++
    assert.ok(invocations < 10, 'the drain terminates')
  }
  assert.equal(invocations, 3, '62 drafts = 3 chained invocations in one burst, not 3 bursts over 6 days')
  assert.equal(resumeKey, keys[keys.length - 1], 'the cursor resume key ends at the window\'s last draft')
})

test('drain chain due: progress and cap bound both jobs; depth parsing is fail-safe', () => {
  const local = { more: true, progress: true, maxChains: LOCAL_IMPORT_DRAIN_MAX_CHAINS }
  assert.equal(drainChainDue({ ...local, depth: 0 }), true)
  assert.equal(drainChainDue({ ...local, depth: LOCAL_IMPORT_DRAIN_MAX_CHAINS - 1 }), true)
  assert.equal(drainChainDue({ ...local, depth: LOCAL_IMPORT_DRAIN_MAX_CHAINS }), false, 'the cap terminates a pathological chain')
  assert.equal(drainChainDue({ ...local, depth: 0, progress: false }), false, 'a no-progress run never hot-loops')
  assert.equal(drainChainDue({ ...local, depth: 0, more: false }), false, 'a completed window does not chain')
  assert.equal(drainChainDue({ more: true, progress: true, depth: PRICE_ENRICH_DRAIN_MAX_CHAINS, maxChains: PRICE_ENRICH_DRAIN_MAX_CHAINS }), false, 'price-enrich chain is capped too')
  assert.equal(drainDepth(null), 0)
  assert.equal(drainDepth('3'), 3)
  assert.equal(drainDepth('junk'), 0)
  assert.equal(drainDepth('-2'), 0)
  assert.equal(drainDepth('1.5'), 0)
})

/**
 * Failed-burst surfacing (red M3): a mostly-failed burst is a
 * failed cycle (54-hour refresh-stale keys on the last
 * completed cycle) and hard-failed chunks withhold their
 * success heartbeat (54-hour watchdog).
 */
test('mostly-failed burst fails the cycle; minority failure still completes', () => {
  const names = ['Ticketmaster', 'Frontier Touring', 'Humanitix', 'Moshtix', 'Oztix', 'Eventbrite', 'Brisbane City Council', 'City of Sydney', 'Popular regulars', 'Ticketek']
  const row = (name: string, errors: string | null): CycleLog => ({
    status: sourceLogStatus(name), endedAt: new Date(), errors, eventsAdded: errors ? 0 : 5, startedAt: new Date(),
  })
  const mostly = assessRefreshCycle(names.map((n, i) => row(n, i < 9 ? `${n}: API 500` : null)), names)
  assert.equal(mostly.ok, false, '9 of 10 hard-failed is a failed cycle, not a completed one')
  assert.equal(mostly.failed.length, 9)
  const half = assessRefreshCycle(names.map((n, i) => row(n, i < 5 ? `${n}: API 500` : null)), names)
  assert.equal(half.ok, true, 'half down is not a majority; volume/pause alerts own it')
  const minority = assessRefreshCycle(names.map((n, i) => row(n, i < 2 ? `${n}: API 500` : null)), names)
  assert.equal(minority.ok, true, 'one or two sources down still completes')
})

test('chunk heartbeat: hard failures withhold, partial/paused/ok stamp', () => {
  assert.equal(chunkHeartbeatDue({ errors: [] }), true)
  assert.equal(chunkHeartbeatDue({ errors: ['Ticketmaster: API 500'] }), false, 'a hard-failed chunk must not stamp success')
  assert.equal(chunkHeartbeatDue({ errors: ['Local import: watermark read failed'] }), false)
  assert.equal(chunkHeartbeatDue({ errors: ['Moshtix: time budget reached after saving 3 events'] }), true, 'a budget stop saved what it had')
  assert.equal(chunkHeartbeatDue({ errors: ['Frontier Touring: paused; next try is in a few hours'] }), true, 'a deliberate pause is the recorded outcome')
  assert.equal(chunkHeartbeatDue({ errors: ['Ticketmaster: API 500'], cycleOk: true }), true, 'finalize is judged by its cycle, not source errors it carries')
  assert.equal(chunkHeartbeatDue({ errors: [], cycleOk: false }), false, 'a failed cycle withholds the finalize heartbeat')
})
