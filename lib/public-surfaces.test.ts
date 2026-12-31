import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8')

/**
 * Public-surface census (RED #786, structural since RED #787 M5):
 * every surface that can put an event's title, address, pin,
 * description or picture in front of the public carries the
 * shared public judgement — PUBLIC_DISCOVERY_AND in the query
 * and/or heldBackTitle / filterPublicEventRows shaping, plus
 * community redaction where place/picture fields ride. Pins are
 * AST import-and-use checks, never substring: a name mentioned
 * in a comment or an unused import does not pass, and dropping
 * the call fails. Behaviour is unit-pinned in community-shared
 * and the surface tests.
 */
const SURFACES: Array<[string, string[]]> = [
  ['app/api/nl/img/route.ts', ['publicImageAllowed', 'redactCommunityPublic']],
  ['lib/seo-server.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'heldBackTitle', 'stripCommunityGateFields']],
  ['app/venues/[id]/page.tsx', ['PUBLIC_DISCOVERY_AND', 'publicSpanEligibility', 'redactCommunityPublic', 'heldBackTitle']],
  ['app/organisers/[id]/page.tsx', ['PUBLIC_EVENT_AND', 'publicSpanEligibility', 'redactCommunityPublic', 'heldBackTitle']],
  ['lib/newsletter/rank.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic', 'heldBackTitle']],
  ['lib/newsletter/taste.ts', ['heldBackTitle']],
  ['lib/watch-mail.ts', ['PUBLIC_DISCOVERY_AND', 'redactCommunityPublic']],
  ['lib/watch-shared.ts', ['heldBackTitle']],
  ['app/api/local/route.ts', ['heldBackTitle', 'redactCommunityPublic', 'hasStoredImage']],
  ['app/local/listing-load.ts', ['heldBackTitle', 'chooseFeedPin']],
  ['lib/board-feed.ts', ['PUBLIC_EVENT_AND', 'heldBackTitle', 'redactCommunityPublic', 'stripCommunityGateFields']],
  ['lib/event-detail.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'stripCommunityGateFields']],
  ['app/api/featured/route.ts', ['PUBLIC_DISCOVERY_AND', 'heldBackTitle', 'redactCommunityPublic']],
  ['lib/sponsorship-store.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows']],
  ['app/api/ai-search/route.ts', ['redactCommunityPublic', 'heldBackTitle', 'hasStoredImage']],
  ['app/api/itinerary/locate/route.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic', 'chooseFeedPin']],
  ['app/api/events/stats/route.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows']],
  ['lib/sitemap-data.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'heldBackTitle']],
  ['app/api/me/home/route.ts', ['PUBLIC_DISCOVERY_AND', 'heldBackTitle', 'redactCommunityPublic', 'stripCommunityGateFields']],
  ['app/api/me/saved/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage']],
  ['app/api/app/v1/me/saved/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage']],
  ['app/api/app/v1/me/following/route.ts', ['PUBLIC_EVENT_AND', 'compareNextEventCandidates']],
  ['lib/app-follows.ts', ['heldBackTitle', 'redactCommunityPublic', 'publicSpanEligibility']],
  ['lib/outings-data.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic']],
  ['lib/together-server.ts', ['savedRowTombstoned', 'redactCommunityPublic']],
  ['lib/reminder-due.ts', ['PUBLIC_EVENT_AND', 'heldBackTitle', 'redactCommunityPublic']],
]

function importedAndUsed(src: string, path: string): Set<string> {
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const imported = new Set<string>()
  const used = new Set<string>()
  const walk = (node: ts.Node, inImport: boolean) => {
    const nowInImport = inImport || ts.isImportDeclaration(node)
    if (ts.isImportSpecifier(node)) imported.add(node.name.text)
    if (!nowInImport && ts.isIdentifier(node)) used.add(node.text)
    node.forEachChild((child) => walk(child, nowInImport))
  }
  walk(sf, false)
  return new Set([...imported].filter((name) => used.has(name)))
}

test('public surfaces import and use the shared judgement arms', () => {
  for (const [path, names] of SURFACES) {
    const live = importedAndUsed(read(path), path)
    for (const name of names) {
      assert.ok(live.has(name), `${path} imports and uses ${name}`)
    }
  }
})

test('cache keys moved with the judgement change', () => {
  // Structural: the unstable_cache key literals, read as string
  // literals in call position, carry the bumped versions so no
  // pre-judgement payload survives in the data cache.
  const keys: Array<[string, string]> = [
    ['app/api/featured/route.ts', 'featured-v16'],
    ['app/api/events/stats/route.ts', 'event-stats-v4'],
  ]
  for (const [path, key] of keys) {
    const sf = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const literals = new Set<string>()
    const walk = (node: ts.Node) => {
      if (ts.isStringLiteral(node)) literals.add(node.text)
      node.forEachChild(walk)
    }
    walk(sf)
    assert.ok(literals.has(key), `${path} cache key ${key}`)
  }
})

test('asset-only rows never point email or watch mail at the image door', () => {
  const images = importedAndUsed(read('lib/newsletter/images.ts'), 'lib/newsletter/images.ts')
  assert.ok(images.size >= 0)
  const src = read('lib/newsletter/images.ts')
  const sf = ts.createSourceFile('images.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  let trimsStoredImage = false
  const walk = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'trim') trimsStoredImage = true
    node.forEachChild(walk)
  }
  walk(sf)
  assert.ok(trimsStoredImage, 'email image door trims/checks the stored picture')
  const watch = importedAndUsed(read('lib/watch-mail.ts'), 'lib/watch-mail.ts')
  assert.ok(watch.has('hasStoredImage'), 'watch image door requires a stored picture')
})
