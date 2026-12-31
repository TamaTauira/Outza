import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8')

/**
 * Public-surface census pins (RED #786): every surface that can put
 * an event's address, pin, description or picture in front of the
 * public carries the public filter, community redaction and image
 * sanitisation at its shaping point. These source pins fail if a
 * future edit drops one arm; the behaviour itself is unit-pinned in
 * community-shared / seo-server / board-feed / newsletter tests.
 */
const SURFACES: Array<[string, string[]]> = [
  ['app/api/nl/img/route.ts', ['publicImageAllowed', "private, no-store", 'communityFlags: true']],
  ['lib/seo-server.ts', ['COMMUNITY_REDACTION_SELECT', 'redactCommunityPublic', 'stripCommunityGateFields', "'landing-data-v3'", "'guide-model-v5'"]],
  ['app/venues/[id]/page.tsx', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'sanitisePublicImage', 'heldBackTitle']],
  ['app/organisers/[id]/page.tsx', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'heldBackTitle']],
  ['lib/newsletter/rank.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'COMMUNITY_REDACTION_SELECT']],
  ['lib/watch-mail.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'COMMUNITY_REDACTION_SELECT']],
  ['app/api/local/route.ts', ['hasStoredImage', 'redactCommunityPublic']],
  ['lib/board-feed.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'stripCommunityGateFields', "'board-events-v19'"]],
  ['lib/event-detail.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'stripCommunityGateFields', "'event-core-v21'"]],
  ['app/api/featured/route.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', "'featured-v15'"]],
  ['app/api/ai-search/route.ts', ['redactCommunityPublic', 'COMMUNITY_REDACTION_SELECT', 'hasStoredImage']],
  ['app/api/itinerary/locate/route.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'heldBackTitle']],
  ['app/api/events/stats/route.ts', ['PUBLIC_EVENT_AND', "'event-stats-v3'"]],
  ['lib/sitemap-data.ts', ['PUBLIC_EVENT_AND']],
  ['app/api/me/home/route.ts', ['redactCommunityPublic', 'stripCommunityGateFields']],
  ['app/api/me/saved/route.ts', ['redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage']],
  ['app/api/app/v1/me/saved/route.ts', ['redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage']],
  ['app/api/app/v1/me/following/route.ts', ['PUBLIC_EVENT_AND', 'compareNextEventCandidates']],
]

test('public surfaces keep public filter, redaction and sanitisation arms', () => {
  for (const [path, needles] of SURFACES) {
    const src = read(path)
    for (const needle of needles) assert.ok(src.includes(needle), `${path} keeps ${needle}`)
  }
})

test('asset-only rows never point email or watch mail at the image door', () => {
  const images = read('lib/newsletter/images.ts')
  assert.ok(images.includes('ev.imageUrl?.trim()'), 'email image door requires a stored picture')
  const watch = read('lib/watch-mail.ts')
  assert.ok(watch.includes('hasStoredImage(ev.imageUrl)'), 'watch image door requires a stored picture')
})
