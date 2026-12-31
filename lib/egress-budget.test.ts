import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { latestIso } from './board'
import { duplicateGroupKeys, duplicatePeerClauses } from './duplicate-peers'
import { boardArgsFromSearch, BOARD_SELECT } from './board-feed'
import { estimateEgress, jsonBytes, routePayloadBytes, sampleListEvent } from './egress-budget'
import { PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS, publicCacheHeaders } from './http-cache'
import { updateIsVerificationOnly } from './listing-touch'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('public list cache stays inside 5 to 15 minutes', () => {
  assert.ok(PUBLIC_S_MAXAGE_SECONDS >= 300 && PUBLIC_S_MAXAGE_SECONDS <= 900)
  assert.ok(PUBLIC_SWR_SECONDS > 0)
  assert.ok(PUBLIC_S_MAXAGE_SECONDS + PUBLIC_SWR_SECONDS <= 900)
  const headers = publicCacheHeaders()
  assert.match(headers['Cache-Control'], new RegExp(`s-maxage=${PUBLIC_S_MAXAGE_SECONDS}`))
  assert.match(headers['Cache-Control'], new RegExp(`stale-while-revalidate=${PUBLIC_SWR_SECONDS}`))
  assert.match(headers['Vercel-CDN-Cache-Control'], /s-maxage=600/)
})

test('list and map payloads omit descriptions and raw ingest blobs', () => {
  const keys = Object.keys(BOARD_SELECT)
  // Description/organiser are selected for server-side school
  // judgement only and stripped in shapeBoard (RED #790 H1);
  // the payload sample below stays description-free.
  assert.equal(keys.includes('description'), true)
  assert.equal(keys.includes('raw'), false)
  const light = sampleListEvent(false)
  assert.equal('description' in light, false)
  assert.equal('raw' in light, false)
  const oneHeavy = jsonBytes(sampleListEvent(true))
  const oneLight = jsonBytes(sampleListEvent(false))
  assert.ok(oneLight < oneHeavy / 2)
  const mapHeavy = routePayloadBytes(300, true)
  const mapLight = routePayloadBytes(300, false)
  assert.ok(mapLight < mapHeavy / 2)
  const landing = read('./seo-server.ts')
  const select = landing.slice(landing.indexOf('const landingSelect = {'), landing.indexOf('} satisfies'))
  // Exception, owner-approved 2026-11-28: the landing (guide) fetch DOES
  // select description — for server-side use only. The guide JSON-LD,
  // category refinement (presentListing), topic matching (matchesTopic)
  // and collapse scoring (listingScore) all run on the full rows on the
  // server, and GuideLanding omits description from the rows it hands
  // to the client components (pinned below), so guide pages do not ship
  // full descriptions in their client payload. The board and map
  // payloads above stay description-free, as does the guide model's
  // own fetch below.
  assert.equal(select.includes('description: true'), true)
  const guideLanding = read('../components/guide-landing.tsx')
  // The strip: rows cross into EventCard/GuideEventList only through
  // clientEvent, which destructures description off the row; the raw
  // rows are never spread into those components.
  assert.match(guideLanding, /const \{ description: _description, locationVisibility: _lv, childrenInImage: _ci, imageKidSafe: _ks, communityFlags: _cf, \.\.\.rest \} = e/)
  assert.equal(guideLanding.includes('...e, date:'), false)
  const guideStart = landing.indexOf('async function queryGuideRows')
  const guide = landing.slice(guideStart, landing.indexOf('localListing.findMany', guideStart))
  // Guide inventory selects description for server-side shaping
  // only (presentListing category refinement, topic matching,
  // community redaction); inventory rows never reach a client.
  // Picture and pin fields are not selected at all — the gather
  // reads neither (RED #787 guide minimise).
  assert.equal(guide.includes('description: true'), true)
  assert.equal(guide.includes('imageUrl: true'), false)
  assert.equal(guide.includes('latitude: true'), false)
  assert.equal(guide.includes('longitude: true'), false)
})

test('page size for the board and map stays capped', () => {
  const args = boardArgsFromSearch(new URLSearchParams({ limit: '5000' }))
  assert.equal(args.limit, 300)
  const map = read('../components/map-view.tsx')
  assert.match(map, /params\.set\('limit', '300'\)/)
})

test('a shared source URL and start is one group in any city, and another night is not', () => {
  const page = 'https://www.frontiertouring.com/bensonboone'
  const sydney = duplicateGroupKeys({ city: 'Sydney', date: '2026-11-07', urls: [page] })
  const melbourne = duplicateGroupKeys({ city: 'Melbourne', date: '2026-11-07', urls: [`${page}/`] })
  const nextNight = duplicateGroupKeys({ city: 'Melbourne', date: '2026-11-08', urls: [page] })
  const sydneyUrl = sydney.find((key) => key.startsWith('url:'))
  const melbourneUrl = melbourne.find((key) => key.startsWith('url:'))
  assert.ok(sydneyUrl)
  assert.equal(sydneyUrl, melbourneUrl)
  assert.equal(sydneyUrl!.includes('Sydney'), false)
  assert.equal(sydneyUrl!.includes('2026-11-07'), true)
  assert.notEqual(sydneyUrl, nextNight.find((key) => key.startsWith('url:')))
  const clauses = duplicatePeerClauses([
    { city: 'Melbourne', date: new Date('2026-11-07T00:00:00.000Z'), sourceUrl: 'https://frontiertouringcom.coredna.site/bensonboone', ticketUrl: null, organiserUrl: null },
    { city: 'Melbourne', date: new Date('2026-11-07T00:00:00.000Z'), sourceUrl: 'https://frontiertouringcom.coredna.site/bensonboone', ticketUrl: null, organiserUrl: null },
  ])
  assert.equal(clauses.filter((clause) => clause.city === 'Melbourne').length, 1)
  const urlClause = clauses.find((clause) => !clause.city)
  assert.equal((urlClause?.date as Date).toISOString(), '2026-11-07T00:00:00.000Z')
  const quality = read('./quality-pass.ts')
  assert.match(quality, /duplicatePeerClauses/)
  assert.match(quality, /duplicateGroupKeys/)
  assert.equal(quality.includes('sourceUrl: { in:'), false)
})

test('jobs no longer scan the old wide sets', () => {
  const audience = read('./audience-insights.ts')
  assert.equal(audience.includes('take: 20000'), false)
  assert.match(audience, /UNION/)
  const discover = read('./images/discover.ts')
  assert.equal(discover.includes('take: 3000'), false)
  assert.match(discover, /updatedAt: \{ gt: since \}/)
  const local = read('./local-import.ts')
  const firstSelect = local.slice(local.indexOf('const narrow = {'), local.indexOf('const loaded'))
  assert.equal(firstSelect.includes('description'), false)
  assert.match(local, /readJobMark\('localImport'\)/)
  const quality = read('./quality-pass.ts')
  assert.match(quality, /readJobMark\('quality'\)/)
  assert.match(quality, /duplicateCandidates/)
})

test('signed-in routes stay dynamic', () => {
  for (const path of ['../app/api/me/saved/route.ts', '../app/api/itinerary/locate/route.ts', '../app/api/auth/login/route.ts']) {
    assert.match(read(path), /force-dynamic/)
  }
  assert.doesNotMatch(read('../app/api/events/route.ts'), /force-dynamic/)
  assert.doesNotMatch(read('../app/api/featured/route.ts'), /force-dynamic/)
  assert.doesNotMatch(read('../app/api/events/stats/route.ts'), /force-dynamic/)
})

test('a verification-only refresh does not count as a content change', () => {
  const existing = { title: 'Market', price: 'Free', lastVerifiedAt: new Date('2026-11-01T00:00:00.000Z'), sources: ['eventbrite'] }
  assert.equal(updateIsVerificationOnly(existing, { title: 'Market', price: 'Free', lastVerifiedAt: new Date(), sources: ['eventbrite'] }), true)
  assert.equal(updateIsVerificationOnly(existing, { title: 'Market', price: '$10', lastVerifiedAt: new Date() }), false)
  assert.equal(updateIsVerificationOnly(existing, { secret: 'x' }), false)
})

test('the checked time follows whichever stamp is newer', () => {
  assert.equal(latestIso('2026-11-04T02:00:00.000Z', '2026-11-04T01:00:00.000Z'), '2026-11-04T02:00:00.000Z')
  assert.equal(latestIso(null, '2026-11-04T01:00:00.000Z'), '2026-11-04T01:00:00.000Z')
})

test('modeled daily egress and compute drop (model arithmetic, not a measurement)', () => {
  // Honest scope: estimateEgress is arithmetic over EGRESS_MODEL
  // constants tuned to an observed total. This pins the model's
  // internal drop, never a measured production egress figure.
  const estimate = estimateEgress()
  assert.ok(estimate.bytesBefore > 1.1e9 && estimate.bytesBefore < 1.4e9)
  assert.ok(estimate.bytesAfter < estimate.bytesBefore * 0.25)
  assert.ok(estimate.awakeHoursAfter < estimate.awakeHoursBefore)
  assert.ok(estimate.awakeHoursAfter <= 12)
  for (const route of estimate.routes) assert.ok(route.bytesAfter < route.bytesBefore)
  for (const job of estimate.jobs) assert.ok(job.rowsAfter < job.rowsBefore)
})
