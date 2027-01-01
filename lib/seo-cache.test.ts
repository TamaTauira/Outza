import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { GUIDE_CACHE_BYTES, LANDING_CACHE_BYTES, guideModelForCache, reviveLandingData, serializeLandingData } from './seo-server'
import type { LandingData, LandingEvent, LandingLocal } from './seo-server'
import type { GuideDecision } from './local-seo'
import type { SeasonDecision } from './seasons'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

function decision(i: number, index: boolean): GuideDecision {
  const slug = `suburb-${i}`
  return {
    spec: { activity: 'markets', when: 'saturday', suburb: slug, suburbSlug: slug },
    path: `/sydney/${slug}/markets/saturday`,
    kind: 'suburb-activity-when',
    total: 4,
    fresh: 4,
    index,
    reason: index ? 'index' : 'thin',
    canonicalPath: `/sydney/${slug}/markets/saturday`,
  }
}

test('guide inventory is cached as the model, under the 2MB data-cache limit', () => {
  const src = read('./seo-server.ts')
  assert.match(src, /guide-model-v20/)
  const guideCache = src.slice(src.indexOf('const cachedGuideModel'), src.indexOf('export interface CityGuideModel'))
  assert.equal(guideCache.includes('PUBLIC_EVENT_TAG'), false)
  assert.match(guideCache, /isDbSaturation/)
  assert.equal(src.includes('guide-rows-v2'), false)
  assert.match(src, /loadCityGuideModels/)
  assert.equal(src.includes('Promise.all(CITIES.map'), false)
  const small = guideModelForCache({
    decisions: [decision(1, true)],
    suburbs: [{ name: 'Newtown', slug: 'newtown', count: 3 }],
    seasons: [] as SeasonDecision[],
  })
  assert.equal(small.decisions.length, 1)
  const bulky = guideModelForCache({
    decisions: Array.from({ length: 8000 }, (_, i) => decision(i, i % 40 === 0)),
    suburbs: [],
    seasons: [],
  })
  assert.ok(JSON.stringify(bulky).length <= GUIDE_CACHE_BYTES)
  assert.ok(bulky.decisions.length < 8000)
  assert.ok(bulky.decisions.every((d) => d.index))
})

function landingEvent(i: number): LandingEvent {
  return {
    id: `ev-${i}`,
    title: `Event ${i}`,
    date: new Date('2026-12-20T00:00:00.000Z'),
    endDate: i % 2 ? new Date('2026-12-20T03:00:00.000Z') : null,
    endsAt: i % 2 ? null : new Date('2026-12-20T05:00:00.000Z'),
    lastVerifiedAt: i % 2 ? new Date('2026-12-19T01:02:03.000Z') : null,
    imageAsset: null,
  } as unknown as LandingEvent
}

function landingLocalRow(): LandingLocal {
  return {
    id: 'loc-1', title: 'Local thing', category: 'markets', description: 'A local listing', suburb: 'Newtown',
    address: '1 King St', startTime: '09:00', endTime: '14:00', priceNote: null, date: '2026-12-20',
    schedule: 'Weekly', recurring: true, organiserName: 'Someone',
  }
}

test('landing data survives the data-cache round trip with real Dates', () => {
  const data: LandingData = {
    events: [landingEvent(1), landingEvent(2)],
    local: [landingLocalRow()],
    total: 3,
    from: '2026-12-19',
    to: '2027-02-17',
    degraded: false,
  }
  const payload = serializeLandingData(data)
  // The stored payload is plain JSON: a JSON round trip changes nothing.
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), payload)
  const revived = reviveLandingData(JSON.parse(JSON.stringify(payload)) as typeof payload)
  assert.deepEqual(revived, data)
  assert.ok(revived.events[0].date instanceof Date)
  assert.equal(revived.events[0].date.toISOString(), '2026-12-20T00:00:00.000Z')
  assert.ok(revived.events[0].endDate instanceof Date)
  assert.equal(revived.events[1].endDate, null)
  assert.ok(revived.events[1].endsAt instanceof Date)
  assert.equal(revived.events[0].lastVerifiedAt?.toISOString(), '2026-12-19T01:02:03.000Z')
  assert.equal(revived.events[1].lastVerifiedAt, null)
})

test('landingData reads through the shared data cache on the totals pattern', () => {
  const src = read('./seo-server.ts')
  const fill = src.slice(src.indexOf('async function fillLandingData'), src.indexOf('async function topicTotalRead'))
  // The city/topic entry keeps the key renders already hold
  // entries under (no bump: a bump would cold-miss every
  // city/topic list at deploy with no render able to refill
  // it) and rides the cadence window and warm-only tag; the
  // variant entry keeps the hourly window and public tag.
  assert.match(fill, /\['landing-data-v19'\]/)
  assert.match(fill, /revalidate: CADENCE_READ_REVALIDATE_SECONDS, tags: \[SUBURB_EVENT_TAG\]/, 'the warm-only city/topic entry rides the cadence window and the tag only the warm invalidates')
  assert.match(fill, /\['landing-variant-v1'\]/)
  assert.match(fill, /revalidate: WARMED_READ_REVALIDATE_SECONDS, tags: \[PUBLIC_EVENT_TAG\]/, 'the render-filled variant entry keeps the hourly window and public tag')
  assert.match(fill, /if \(covered && !inTotalsWarmContext\(\)\) throw new RenderFillRefusedError\(cityName, 'landing data fill'\)/, 'the city/topic fill refuses outside the warm, before any statement')
  assert.match(fill, /if \(gathered\.data\.degraded \|\| gathered\.partial\) throw new DegradedLandingData\(gathered\.data\)/, 'a degraded or partial gather throws out of the fill, so it is never the value the cache stores')
  assert.match(fill, /const serialized = serializeLandingData\(gathered\.data, Date\.now\(\)\)/, 'the fill stamps its computation time for the age judgement')
  assert.match(fill, /return serialized/)
  const wrapper = src.slice(src.indexOf('async function landingDataRead'), src.indexOf('export type SerializedLandingEvent'))
  assert.match(wrapper, /covered \? cachedLandingData : cachedLandingVariant/, 'the wrapper routes city/topic reads to the warm-only entry and variants to the render-filled one')
  assert.match(wrapper, /reviveLandingData\(filled\)/)
  assert.match(wrapper, /data: err\.data/)
})

test('the landing variant shares the public tag and its one invalidation chain; warm-only families ride their own', () => {
  const httpCache = read('./http-cache.ts')
  assert.match(httpCache, /PUBLIC_EVENT_TAG = 'events-public'/)
  // The warm-only suburb list/total families split onto their
  // own tag (PR #807 fix round): renders cannot refill them,
  // so an off-day public invalidation must not wipe them with
  // no refill until the next 48-hour burst. Only the totals
  // warm invalidates the suburb tag, before refilling.
  assert.match(httpCache, /SUBURB_EVENT_TAG = 'events-suburbs'/)
  const pub = read('./public-cache.ts')
  assert.match(pub, /import \{ MODERATION_EVENT_TAG, PUBLIC_EVENT_TAG, SUBURB_EVENT_TAG \} from '@\/lib\/http-cache'/)
  assert.match(pub, /revalidateTag\(PUBLIC_EVENT_TAG, 'max'\)/)
  assert.match(pub, /revalidateTag\(SUBURB_EVENT_TAG, 'max'\)/)
  const refresh = read('./refresh.ts')
  assert.match(refresh, /async function invalidatePublicListings\(\)/)
  assert.ok((refresh.match(/await invalidatePublicListings\(\)/g) ?? []).length >= 3, 'finalize, the totals warm and the full cycle all invalidate through the one helper')
  const src = read('./seo-server.ts')
  const fill = src.slice(src.indexOf('async function fillLandingData'), src.indexOf('async function topicTotalRead'))
  assert.match(fill, /tags: \[PUBLIC_EVENT_TAG\]/, 'the variant gather tags with the same constant the invalidation chain drops')
  assert.match(fill, /tags: \[SUBURB_EVENT_TAG\]/, 'the warm-only city/topic gather rides the tag only the warm invalidates, so an off-day public invalidation cannot mark it stale with no render able to refill')
  assert.match(httpCache, /city\/topic\n \* landing data/, 'the tag comment names the landing data among the warm-only families')
})

test('a deadline- or saturation-truncated gather is marked partial, never stored as complete', () => {
  const src = read('./seo-server.ts')
  // The slice re-read's nulled fallback is tracked where it happens.
  const evRegion = src.slice(src.indexOf('export async function landingEvents'), src.indexOf('export type LandingLocal'))
  assert.match(evRegion, /let rereadNulled = slice\.length > 0/)
  assert.match(evRegion, /degraded: truncated, rereadNulled/)
  assert.match(evRegion, /if \(!missing\) rereadNulled = false/, 'only a complete re-read clears the flag')
  // The local arm's silent skip/saturation is caught in the
  // composition: the arm marks both itself in the read's tracking
  // context, and the composition reads exactly that mark.
  const gather = src.slice(src.indexOf('async function gatherLandingData'), src.indexOf('export const lastRefreshAt'))
  assert.match(gather, /partial: ev\.rereadNulled \|\| localArmPartial/)
  assert.match(gather, /localArmPartial = localArmRan && localArmWasCutShort\(\)/, 'the local leg is the arm reporting its own truncation, gated on the arm having run: a late-but-complete arm cannot set it, and neither can saturation in other reads')
  const localRegion = src.slice(src.indexOf('export async function landingLocal'), src.indexOf('async function landingDataRead'))
  assert.match(localRegion, /markLocalArmCutShort\(\)/, 'the local arm marks its own silent truncations (the deadline skip and the saturation catch) in the tracking context of the read')
  const wrapper = src.slice(src.indexOf('async function landingDataRead'), src.indexOf('export type SerializedLandingEvent'))
  assert.match(wrapper, /runWithLocalArmTracking/, 'landingData runs its cached read inside the tracking context the arm reports into')
})

test('a local-truncated topic total is marked partial, never stored as complete', () => {
  const src = read('./seo-server.ts')
  const gather = src.slice(src.indexOf('async function gatherTopicTotal'), src.indexOf('class DegradedLandingData'))
  assert.match(gather, /localArmWasCutShort\(\)/, 'the totals gather reads the local arm\'s own truncation report after the arm completes')
  assert.match(gather, /return \{ total: ev\.total, local, degraded: ev\.degraded, partial \}/, 'the gather returns the partial flag beside the total')
  const fill = src.slice(src.indexOf('async function fillTopicTotal'), src.indexOf('async function topicTotalRead'))
  assert.match(fill, /gathered\.degraded \|\| gathered\.partial/, 'a degraded or partial gather throws out of the totals fill, so it is never the value the cache stores')
  assert.match(fill, /throw new DegradedTopicTotal\(gathered\.total, gathered\.local\)/)
  const wrapper = src.slice(src.indexOf('async function topicTotalRead'), src.indexOf('export async function topicTotals'))
  assert.match(wrapper, /runWithLocalArmTracking/, 'topicTotal runs its cached read inside the tracking context the arm reports into')
})

test('a landing payload over the cache size guard is trimmed to store, never a permanent miss', () => {
  assert.equal(LANDING_CACHE_BYTES, 1_500_000)
  const src = read('./seo-server.ts')
  const fill = src.slice(src.indexOf('async function fillLandingData'), src.indexOf('async function topicTotalRead'))
  assert.match(fill, /JSON\.stringify\(serialized\)\.length/, 'the fill measures the serialized payload it would store')
  assert.match(fill, /> LANDING_CACHE_BYTES/)
  const oversize = fill.slice(fill.indexOf('if (bytes > LANDING_CACHE_BYTES)'))
  assert.match(oversize, /trimLandingPayloadForCache\(serialized\)/, 'the oversize branch trims the slice to fit and stores it')
  assert.match(oversize, /throw new DegradedLandingData\(gathered\.data\)/, 'only an untrimmable payload throws out of the fill, served but never stored')
})

test('topic totals ride the warm-only tag and stamp their computation time', () => {
  // The topic-total fill refuses outside the totals warm, so
  // its entries ride the suburb tag the warm invalidates
  // immediately before refilling: on the public tag any
  // off-day invalidation marked them stale with no render able
  // to refill. The keys do not bump for the computedAt field —
  // a bump would cold-miss every city × topic at deploy with
  // no render able to refill, vanishing the counts until the
  // next burst for a field legacy entries read safely without.
  const src = read('./seo-server.ts')
  const fill = src.slice(src.indexOf('async function fillTopicTotal'), src.indexOf('async function topicTotalRead'))
  assert.match(fill, /\['topic-total-v16'\]/, 'the shared topic-total key does not bump')
  assert.match(fill, /\['topic-total-tonight-v15'\]/, 'the tonight key does not bump')
  assert.equal((fill.match(/tags: \[SUBURB_EVENT_TAG\]/g) ?? []).length, 2, 'both topic-total entries ride the warm-only tag')
  assert.equal(fill.includes('PUBLIC_EVENT_TAG'), false, 'no topic-total entry rides the public tag renders cannot refill')
  assert.match(fill, /computedAt: Date\.now\(\)/, 'the fill stamps its computation time')
  const httpCache = read('./http-cache.ts')
  assert.match(httpCache, /topic\s*\n \* totals/, 'the tag comment names the topic totals among the warm-only families')
})

test('guide model packing preserves the computation time', () => {
  // The age judgement reads computedAt off the stored payload;
  // a packing that dropped it would make every trimmed model
  // indistinguishable from a fresh one and serve past the
  // cadence bound through a missed burst.
  const computedAt = 1_700_000_000_000
  const small = guideModelForCache({
    decisions: [decision(1, true)],
    suburbs: [],
    seasons: [] as SeasonDecision[],
    computedAt,
  })
  assert.equal(small.computedAt, computedAt)
  const bulky = guideModelForCache({
    decisions: Array.from({ length: 8000 }, (_, i) => decision(i, i % 40 === 0)),
    suburbs: [],
    seasons: [] as SeasonDecision[],
    computedAt,
  })
  assert.equal(bulky.computedAt, computedAt, 'the trimmed packing keeps the computation time')
})

test('a moderation bust reaches the guide families and refuses pre-bust serves', async () => {
  // Behavioural core: payloads/memos computed at or before the
  // bust may not serve (the held listing rides in them); a
  // post-bust computation serves; with no bust everything
  // serves as before. Legacy payloads cannot prove they
  // postdate a bust, so they refuse once one exists.
  const { payloadUsableAfterBust } = await import('./public-cache')
  const bustAt = 1_700_000_000_000
  assert.equal(payloadUsableAfterBust(bustAt - 1, bustAt), false, 'a pre-bust computation may not serve')
  assert.equal(payloadUsableAfterBust(bustAt, bustAt), false, 'a computation at the bust instant may not serve')
  assert.equal(payloadUsableAfterBust(bustAt + 1, bustAt), true, 'a post-bust computation serves')
  assert.equal(payloadUsableAfterBust(undefined, bustAt), false, 'a legacy payload cannot prove it postdates the bust')
  assert.equal(payloadUsableAfterBust(bustAt - 1, 0), true, 'with no bust recorded, serves are unchanged')
  // Wiring: the moderation bust expires the warm-only tag
  // immediately and records the epoch; the moderation paths
  // call it, while the ingest bust stays public-only so it
  // cannot wipe families renders cannot refill.
  const pub = read('./public-cache.ts')
  const moderation = pub.slice(pub.indexOf('export async function invalidateModerationEvents'))
  assert.match(moderation, /revalidateTag\(SUBURB_EVENT_TAG, \{ expire: 0 \}\)/, 'the warm-only tag expires immediately, not stale-while-revalidate')
  assert.match(moderation, /revalidateTag\(MODERATION_EVENT_TAG, \{ expire: 0 \}\)/, 'the bust epoch expires for refill with the bust instant')
  assert.match(moderation, /revalidateTag\(PUBLIC_EVENT_TAG, 'max'\)/, 'the public tag busts as before')
  const ingest = pub.slice(pub.indexOf('export async function invalidatePublicEvents'), pub.indexOf('export async function invalidateSuburbEvents'))
  assert.equal(ingest.includes('revalidateTag(SUBURB_EVENT_TAG'), false, 'the ingest/public bust does not wipe the warm-only families')
  const community = read('./community.ts')
  assert.ok((community.match(/invalidateModerationEvents/g) ?? []).length >= 4, 'poster removal, edit-hold, report-hold and reject/remove all take the moderation bust')
  const trust = read('./trust-review.ts')
  assert.match(trust, /invalidateModerationEvents/, 'trust-queue cancellations/merges take the moderation bust')
  const seo = read('./seo-server.ts')
  assert.match(seo, /payloadUsableAfterBust\(computedAt, bustAt\)/, 'guide serves judge computations against the bust epoch')
  assert.match(seo, /payloadUsableAfterBust\(hit\.at, bustAt\)/, 'in-process memos judge against the bust epoch too')
})

test('a second moderation bust reaches a process that bust once itself', async () => {
  // BLUE Medium: moderationBustAt returned this process's own
  // bust instant forever once it had bust once, so a later
  // bust recorded by another process never reached it and
  // payloads computed between the two busts kept serving
  // here. After the 15-second memo window the shared epoch
  // is re-read and the later instant wins.
  const { readModerationBustAt } = await import('./public-cache')
  const firstBust = 1_700_000_000_000
  const secondBust = firstBust + 60_000
  // This process recorded the first bust itself; the shared
  // epoch now holds the second bust from another process.
  const state = { lastModerationBustAt: firstBust, epochMemo: { at: firstBust, readAt: firstBust } }
  let reads = 0
  const readStored = async () => { reads++; return secondBust }
  // Inside the memo window the memo serves, no cache lookup.
  assert.equal(await readModerationBustAt(state, readStored, firstBust + 14_999), firstBust)
  assert.equal(reads, 0, 'the memo window pays no shared-epoch lookup')
  // Once the window lapses the shared epoch is re-read and
  // the second bust is visible to the prior busting process.
  assert.equal(await readModerationBustAt(state, readStored, firstBust + 15_000), secondBust,
    'a later bust from another process reaches a process that bust once itself')
  assert.equal(reads, 1)
  // A racing refill that stored 0 (or an older instant) never
  // moves the epoch backwards past this process's own bust.
  const regressed = { lastModerationBustAt: secondBust, epochMemo: null }
  assert.equal(await readModerationBustAt(regressed, async () => 0, secondBust + 20_000), secondBust)
  const stale = { lastModerationBustAt: secondBust, epochMemo: null }
  assert.equal(await readModerationBustAt(stale, async () => firstBust, secondBust + 20_000), secondBust)
  // A process that never bust still learns the shared epoch,
  // and no bust anywhere still reads as 0.
  const fresh = { lastModerationBustAt: 0, epochMemo: null }
  assert.equal(await readModerationBustAt(fresh, async () => secondBust, secondBust), secondBust)
  const none = { lastModerationBustAt: 0, epochMemo: null }
  assert.equal(await readModerationBustAt(none, async () => 0, secondBust), 0)
})
