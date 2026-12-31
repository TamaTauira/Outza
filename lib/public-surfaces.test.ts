import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8')

/**
 * Public-surface census (RED #786, structural since RED #787 M5,
 * strengthened RED #788 M3): every surface that can put an
 * event's title, address, pin, description or picture in front
 * of the public carries the shared public judgement. Pins are
 * AST call-expression / value-position uses, never substring
 * and never a bare identifier mention: a name in a comment, an
 * unused import, a type position or a dead re-export does not
 * pass, and dropping the call fails. Discovery: every file
 * that touches the Event table (prisma/tx/db .event.) must be
 * classified below as a public surface or with a recorded
 * non-public rationale — a new surface file fails until
 * classified.
 */
const SURFACES: Array<[string, string[]]> = [
  ['app/api/nl/img/route.ts', ['publicImageAllowed', 'redactCommunityPublic']],
  ['lib/seo-server.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'heldBackTitle', 'stripCommunityGateFields', 'localSchoolTreatment']],
  ['app/venues/[id]/page.tsx', ['PUBLIC_DISCOVERY_AND', 'publicSpanEligibility', 'redactCommunityPublic', 'heldBackTitle']],
  ['app/organisers/[id]/page.tsx', ['PUBLIC_DISCOVERY_AND', 'publicSpanEligibility', 'redactCommunityPublic', 'heldBackTitle', 'safeWebsiteUrl']],
  ['lib/newsletter/rank.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic', 'isPublicEventRow']],
  ['lib/newsletter/taste.ts', ['heldBackTitle']],
  ['lib/watch-mail.ts', ['PUBLIC_DISCOVERY_AND', 'redactCommunityPublic']],
  ['lib/watch-shared.ts', ['heldBackTitle']],
  ['app/api/local/route.ts', ['heldBackTitle', 'redactCommunityPublic', 'hasStoredImage', 'localSchoolTreatment', 'filterPublicEventRows']],
  ['app/local/listing-load.ts', ['heldBackTitle', 'chooseFeedPin', 'localSchoolTreatment']],
  ['app/local/poster/[id]/page.tsx', ['redactCommunityPublic', 'titleHeldBack', 'isHiddenFromPublic']],
  ['lib/board-feed.ts', ['PUBLIC_EVENT_AND', 'heldBackTitle', 'redactCommunityPublic', 'stripCommunityGateFields', 'publicAddressMatch']],
  ['lib/event-detail.ts', ['PUBLIC_DISCOVERY_AND', 'redactCommunityPublic', 'stripCommunityGateFields', 'filterPublicEventRows', 'isPublicEventRow', 'titleHeldBack']],
  ['app/api/featured/route.ts', ['PUBLIC_DISCOVERY_AND', 'heldBackTitle', 'redactCommunityPublic']],
  ['lib/sponsorship-store.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows']],
  ['app/api/ai-search/route.ts', ['redactCommunityPublic', 'heldBackTitle', 'hasStoredImage', 'publicAddressMatch']],
  ['lib/ai-search-query.ts', ['publicAddressMatch']],
  ['app/api/itinerary/locate/route.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic', 'chooseFeedPin', 'localSchoolTreatment']],
  ['app/api/events/stats/route.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'publicSpanEligibility']],
  ['lib/sitemap-data.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'heldBackTitle']],
  ['app/api/me/home/route.ts', ['PUBLIC_DISCOVERY_AND', 'heldBackTitle', 'redactCommunityPublic', 'stripCommunityGateFields']],
  ['app/api/me/saved/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage', 'isPublicEventRow']],
  ['app/api/app/v1/me/saved/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage', 'isPublicEventRow']],
  ['app/api/me/calendar/route.ts', ['savedRowTombstoned', 'redactCommunityPublic']],
  ['app/api/me/export/route.ts', ['savedRowTombstoned', 'redactCommunityPublic']],
  ['app/api/me/collections/route.ts', ['savedRowTombstoned', 'safeHttpUrl']],
  ['app/api/app/v1/me/following/route.ts', ['PUBLIC_EVENT_AND', 'compareNextEventCandidates']],
  ['lib/app-follows.ts', ['heldBackTitle', 'redactCommunityPublic', 'publicSpanEligibility']],
  ['lib/outings-data.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic']],
  ['lib/together-server.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'isPublicEventRow', 'titleHeldBack']],
  ['lib/reminder-due.ts', ['PUBLIC_EVENT_AND', 'heldBackTitle', 'redactCommunityPublic']],
  ['lib/community.ts', ['filterPublicEventRows']],
  ['app/promoters/supply.ts', ['PUBLIC_DISCOVERY_AND', 'isPublicEventRow', 'redactCommunityPublic']],
]
/** Event-touching files that are not public surfaces, with why. */
const NON_PUBLIC = new Map<string, string>([
  ['app/admin/sources/page.tsx', 'admin/ops surface, authenticated, not public payload'],
  ['app/api/admin/images/route.ts', 'admin/ops surface, authenticated, not public payload'],
  ['app/api/admin/trust/route.ts', 'admin/ops surface, authenticated, not public payload'],
  ['app/api/app/v1/promoter/events/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/contact/route.ts', 'write/beacon door, no event payload returned'],
  ['app/api/cron/synthetic/route.ts', 'ingest/pipeline internal, no public payload'],
  ['app/api/events/[id]/click/route.ts', 'write/beacon door, no event payload returned'],
  ['app/api/events/[id]/report/route.ts', 'write/beacon door, no event payload returned'],
  ['app/api/events/[id]/signal/route.ts', 'write/beacon door, no event payload returned'],
  ['app/api/local-ads/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/local/image/route.ts', 'write/beacon door, no event payload returned'],
  ['app/api/me/follows/route.ts', 'write/beacon door, no event payload returned'],
  ['app/api/nl/c/route.ts', 'write/beacon door, no event payload returned'],
  ['app/api/promoter/events/[id]/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/promoter/events/export/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/promoter/events/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/promoter/intel/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/promoter/share-links/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/promotions/checkout/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/sponsorships/checkout/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/api/venues/[id]/corrections/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['lib/account-close.ts', 'internal/account-scoped, no public event payload'],
  ['lib/audience-insights.ts', 'internal/account-scoped, no public event payload'],
  ['lib/claims.ts', 'owner/partner-scoped surface, own rows only'],
  ['lib/data-health.ts', 'internal/account-scoped, no public event payload'],
  ['lib/description-backfill.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/event-image-orphans.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/event-overrides.ts', 'internal/account-scoped, no public event payload'],
  ['lib/event-performance.ts', 'internal/account-scoped, no public event payload'],
  ['lib/event-redirect-server.ts', 'internal/account-scoped, no public event payload'],
  ['lib/event-store.ts', 'internal/account-scoped, no public event payload'],
  ['lib/images/discover.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/images/display-backfill-run.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/images/display-store.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/images/pipeline.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/images/runner.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/intel/analytics.ts', 'internal/account-scoped, no public event payload'],
  ['lib/link-health.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/linked-fill-run.ts', 'internal/account-scoped, no public event payload'],
  ['lib/listing-change-mail.ts', 'internal/account-scoped, no public event payload'],
  ['lib/local-ads.ts', 'owner/partner-scoped surface, own rows only'],
  ['lib/local-import.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/local.ts', 'internal/account-scoped, no public event payload'],
  ['lib/ops/apply.ts', 'admin/ops surface, authenticated, not public payload'],
  ['lib/ops/auto-resolve.ts', 'admin/ops surface, authenticated, not public payload'],
  ['lib/ops/bot-summary.ts', 'admin/ops surface, authenticated, not public payload'],
  ['lib/ops/describe.ts', 'admin/ops surface, authenticated, not public payload'],
  ['lib/ops/past-items.ts', 'admin/ops surface, authenticated, not public payload'],
  ['lib/ops/summary.ts', 'admin/ops surface, authenticated, not public payload'],
  ['lib/organiser-reach-load.ts', 'internal/account-scoped, no public event payload'],
  ['lib/partner-data.ts', 'owner/partner-scoped surface, own rows only'],
  ['lib/price-enrich.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/promoter-report.ts', 'owner/partner-scoped surface, own rows only'],
  ['lib/quality-pass.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/reactions-store.ts', 'write/beacon door, no event payload returned'],
  ['lib/retirement.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/seo-report.ts', 'write/beacon door, no event payload returned'],
  ['lib/trust-review.ts', 'admin/ops surface, authenticated, not public payload'],
  ['lib/trust.ts', 'admin/ops surface, authenticated, not public payload'],
  ['lib/venue-access.ts', 'owner/partner-scoped surface, own rows only'],
  ['lib/venue-activity-load.ts', 'owner/partner-scoped surface, own rows only'],
  ['lib/venue-coords.ts', 'ingest/pipeline internal, no public payload'],
  ['lib/verification-pass.ts', 'ingest/pipeline internal, no public payload'],
])

function parse(src: string, path: string): ts.SourceFile {
  return ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

/**
 * Imported names used in call position (callee), spread position,
 * or as a value inside an array/object literal (judgement
 * constants in where clauses). Bare mentions, property names,
 * declaration names and type references do not count.
 */
function importedAndUsed(src: string, path: string): Set<string> {
  const sf = parse(src, path)
  const imported = new Set<string>()
  const used = new Set<string>()
  const collectImports = (node: ts.Node) => {
    if (ts.isImportSpecifier(node)) imported.add(node.name.text)
    node.forEachChild(collectImports)
  }
  collectImports(sf)
  const walk = (node: ts.Node, inImport: boolean) => {
    const nowInImport = inImport || ts.isImportDeclaration(node)
    if (!nowInImport) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) used.add(node.expression.text)
      if (ts.isSpreadElement(node) && ts.isIdentifier(node.expression)) used.add(node.expression.text)
      if (ts.isSpreadAssignment(node) && ts.isIdentifier(node.expression)) used.add(node.expression.text)
      if (ts.isArrayLiteralExpression(node)) {
        for (const el of node.elements) if (ts.isIdentifier(el)) used.add(el.text)
      }
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.initializer)) used.add(node.initializer.text)
    }
    node.forEachChild((child) => walk(child, nowInImport))
  }
  walk(sf, false)
  return new Set([...imported].filter((name) => used.has(name)))
}

test('public surfaces call the shared judgement arms', () => {
  for (const [path, names] of SURFACES) {
    const live = importedAndUsed(read(path), path)
    for (const name of names) {
      assert.ok(live.has(name), `${path} imports and calls/uses ${name}`)
    }
  }
})

test('discovery: every Event-touching file is classified', () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const found: string[] = []
  const walkDir = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walkDir(join(dir, entry.name), childRel)
      else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        const src = readFileSync(join(dir, entry.name), 'utf8')
        if (/\b(?:prisma|tx|db)\.event\./.test(src)) found.push(childRel)
      }
    }
  }
  for (const top of ['app', 'lib', 'components']) walkDir(join(root, top), top)
  const surfacePaths = new Set(SURFACES.map(([path]) => path))
  for (const rel of found) {
    assert.ok(
      surfacePaths.has(rel) || NON_PUBLIC.has(rel),
      `${rel} touches Event and is unclassified — add it to SURFACES with its judgement arms, or NON_PUBLIC with a rationale`,
    )
  }
  for (const [rel, rationale] of NON_PUBLIC) {
    assert.ok(rationale.length > 10, `${rel} rationale recorded`)
    assert.ok(found.includes(rel), `${rel} classified but no longer touches Event — remove the stale entry`)
  }
})

test('cache keys moved with the judgement change, in unstable_cache call position', () => {
  const keys: Array<[string, string]> = [
    ['app/api/featured/route.ts', 'featured-v16'],
    ['app/api/events/stats/route.ts', 'event-stats-v5'],
    ['lib/event-detail.ts', 'event-core-v23'],
  ]
  for (const [path, key] of keys) {
    const sf = parse(read(path), path)
    let found = false
    const walk = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'unstable_cache') {
        const literals: string[] = []
        const inner = (n: ts.Node) => {
          if (ts.isStringLiteral(n)) literals.push(n.text)
          n.forEachChild(inner)
        }
        node.arguments.forEach(inner)
        if (literals.includes(key)) found = true
      }
      node.forEachChild(walk)
    }
    walk(sf)
    assert.ok(found, `${path} unstable_cache key ${key}`)
  }
})

test('asset-only rows never point email or watch mail at the image door', () => {
  const src = read('lib/newsletter/images.ts')
  const sf = parse(src, 'lib/newsletter/images.ts')
  let trimsStoredImage = false
  let boundAsset = false
  const walk = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'trim') trimsStoredImage = true
    if (ts.isIdentifier(node) && node.text === 'bound') boundAsset = true
    node.forEachChild(walk)
  }
  walk(sf)
  assert.ok(trimsStoredImage, 'email image door trims/checks the stored picture')
  assert.ok(boundAsset, 'email asset source is bound to the current imageUrl')
  const watch = importedAndUsed(read('lib/watch-mail.ts'), 'lib/watch-mail.ts')
  assert.ok(watch.has('hasStoredImage'), 'watch image door requires a stored picture')
})
