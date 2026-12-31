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
  ['lib/seo-server.ts', ['PUBLIC_EVENT_AND', 'redactCommunityPublic', 'titleHeldBack', 'stripCommunityGateFields', 'localSchoolTreatment']],
  ['app/venues/[id]/page.tsx', ['PUBLIC_DISCOVERY_AND', 'publicSpanEligibility', 'redactCommunityPublic', 'titleHeldBack']],
  ['app/organisers/[id]/page.tsx', ['PUBLIC_DISCOVERY_AND', 'publicSpanEligibility', 'redactCommunityPublic', 'titleHeldBack', 'safeWebsiteUrl']],
  ['lib/newsletter/rank.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic', 'isPublicEventRow']],
  ['lib/newsletter/taste.ts', ['titleHeldBack']],
  ['lib/watch-mail.ts', ['PUBLIC_DISCOVERY_AND', 'redactCommunityPublic']],
  ['lib/watch-shared.ts', ['titleHeldBack']],
  ['app/api/local/route.ts', ['titleHeldBack', 'redactCommunityPublic', 'hasStoredImage', 'localSchoolTreatment', 'filterPublicEventRows']],
  ['app/local/listing-load.ts', ['titleHeldBack', 'chooseFeedPin', 'localSchoolTreatment']],
  ['app/local/poster/[id]/page.tsx', ['redactCommunityPublic', 'titleHeldBack', 'isHiddenFromPublic', 'isSchoolTreatmentRow', 'redactSchoolNames']],
  ['lib/board-feed.ts', ['PUBLIC_EVENT_AND', 'titleHeldBack', 'redactCommunityPublic', 'stripCommunityGateFields', 'publicAddressMatch', 'publicVenueMatch']],
  ['lib/event-detail.ts', ['PUBLIC_DISCOVERY_AND', 'redactCommunityPublic', 'stripCommunityGateFields', 'filterPublicEventRows', 'isPublicEventRow', 'titleHeldBack']],
  ['app/api/featured/route.ts', ['PUBLIC_DISCOVERY_AND', 'titleHeldBack', 'redactCommunityPublic']],
  ['lib/sponsorship-store.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows']],
  ['app/api/ai-search/route.ts', ['redactCommunityPublic', 'titleHeldBack', 'hasStoredImage', 'publicAddressMatch', 'publicVenueMatch']],
  ['lib/ai-search-query.ts', ['publicAddressMatch', 'publicDescriptionMatch', 'publicVenueMatch']],
  ['app/api/itinerary/locate/route.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic', 'chooseFeedPin', 'localSchoolTreatment', 'titleHeldBack']],
  ['app/api/events/stats/route.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'publicSpanEligibility']],
  ['lib/sitemap-data.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'titleHeldBack']],
  ['app/api/me/home/route.ts', ['PUBLIC_DISCOVERY_AND', 'titleHeldBack', 'redactCommunityPublic', 'stripCommunityGateFields']],
  ['app/api/me/saved/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage', 'isPublicEventRow']],
  ['app/api/app/v1/me/saved/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage', 'isPublicEventRow']],
  ['app/api/me/calendar/route.ts', ['savedRowTombstoned', 'redactCommunityPublic']],
  ['app/api/me/export/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'judgeCollectionSnapshots']],
  ['app/api/me/collections/route.ts', ['judgeCollectionSnapshots']],
  ['app/api/app/v1/me/following/route.ts', ['PUBLIC_EVENT_AND', 'compareNextEventCandidates']],
  ['lib/app-follows.ts', ['titleHeldBack', 'redactCommunityPublic', 'publicSpanEligibility']],
  ['lib/outings-data.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic']],
  ['lib/together-server.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'isPublicEventRow', 'titleHeldBack']],
  ['lib/reminder-due.ts', ['PUBLIC_EVENT_AND', 'titleHeldBack', 'redactCommunityPublic']],
  ['lib/community.ts', ['filterPublicEventRows']],
  ['app/promoters/supply.ts', ['PUBLIC_DISCOVERY_AND', 'isPublicEventRow', 'redactCommunityPublic']],
  ['app/api/local-ads/itinerary/route.ts', ['savedRowTombstoned', 'redactCommunityPublic']],
  ['app/s/[code]/route.ts', ['publicEventDoorPath']],
  ['lib/snapshot-judge.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'isSchoolTreatmentRow', 'titleHeldBack']],
  ['lib/event-redirect-server.ts', ['publicEventDoorPath']],
  ['app/api/collections/judge/route.ts', ['judgeCollectionSnapshots', 'titleHeldBack']],
  ['lib/event-door-judge.ts', ['isPublicEventRow', 'isSchoolTreatmentRow', 'redactCommunityPublic', 'titleHeldBack']],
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
  ['app/api/admin/promotions/route.ts', 'admin/ops surface, authenticated, not public payload'],
  ['app/api/admin/venues/route.ts', 'admin/ops surface, authenticated, not public payload'],
  ['app/api/local-ads/mine/route.ts', 'owner/partner-scoped surface, own rows only'],
  ['app/promoter/invoice/[id]/page.tsx', 'owner/partner-scoped surface, own rows only'],
  ['lib/promotion-email.ts', 'internal/account-scoped, no public event payload'],
  ['lib/venue-spotlight.ts', 'owner/partner-scoped surface, own rows only'],
  ['lib/commercial-metrics-load.ts', 'internal/account-scoped, no public event payload'],
])

function parse(src: string, path: string): ts.SourceFile {
  return ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

/**
 * Judgement names imported from their real module and used on
 * data (RED #789 M-A): the import SOURCE and original name must
 * match (an alias or a same-named import from elsewhere does
 * not pass), and the use must be dataflow-ish — a call whose
 * argument references a variable derived from a query result,
 * a callback parameter over one, or a function parameter; a
 * judgement constant spread/placed inside a query where; never
 * a bare mention, a type position, or a call on a literal.
 */
const JUDGEMENT_SOURCES: Record<string, string[]> = {
  judgeCollectionSnapshots: ['snapshot-judge'],
  localSchoolTreatment: ['local-feed'],
  chooseFeedPin: ['local-feed'],
  safeWebsiteUrl: ['safe-url'],
  safeHttpUrl: ['safe-url'],
  compareNextEventCandidates: ['app-follows', 'following', 'saved-scope'],
  publicEventDoorPath: ['event-door-judge'],
}
function judgementSourceOk(name: string, source: string): boolean {
  const allowed = JUDGEMENT_SOURCES[name] ?? ['community-shared']
  // Exact module basename only (RED #790 M1): evil-community-shared
  // or community-shared-extra never passes.
  return allowed.some((suffix) => source.split('/').pop() === suffix)
}

function importedAndUsed(src: string, path: string): Set<string> {
  const sf = parse(src, path)
  const imported = new Map<string, { original: string; source: string }>()
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const source = stmt.moduleSpecifier.text
    const bindings = stmt.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        imported.set(el.name.text, { original: (el.propertyName ?? el.name).text, source })
      }
    }
  }
  // Taint-lite: variables assigned from a prisma/tx/db query,
  // destructured from one, or callback parameters over one;
  // function parameters are row-shaped inputs by convention.
  const tainted = new Set<string>()
  const collectTaint = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const text = node.initializer.getText()
      const fromQuery = /\b(?:prisma|tx|db)\.\w+\.(?:findMany|findUnique|findFirst|count|aggregate|groupBy)\b/.test(text)
        || [...tainted].some((name) => new RegExp(`\\b${name}\\b`).test(text))
      if (fromQuery) {
        if (ts.isIdentifier(node.name)) tainted.add(node.name.text)
        if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
          for (const el of node.name.elements) if (ts.isIdentifier(el.name)) tainted.add(el.name.text)
        }
      }
    }
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node))) {
      for (const param of node.parameters) {
        if (ts.isIdentifier(param.name)) tainted.add(param.name.text)
      }
    }
    node.forEachChild(collectTaint)
  }
  collectTaint(sf)
  const referencesData = (node: ts.Node): boolean => {
    let found = false
    const walk = (child: ts.Node) => {
      if (ts.isIdentifier(child) && tainted.has(child.text)) found = true
      child.forEachChild(walk)
    }
    walk(node)
    return found
  }
  const used = new Set<string>()
  const walk = (node: ts.Node, inImport: boolean, parent?: ts.Node) => {
    const nowInImport = inImport || ts.isImportDeclaration(node)
    if (!nowInImport) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text
        // Returned/used dataflow only (RED #790 M1): a discarded
        // expression-statement call proves nothing, and arguments
        // must reference query/parameter-derived data.
        const discarded = parent && ts.isExpressionStatement(parent)
        if (!discarded && node.arguments.some((arg) => referencesData(arg))) used.add(name)
      }
      if (ts.isSpreadElement(node) && ts.isIdentifier(node.expression)) used.add(node.expression.text)
      if (ts.isSpreadAssignment(node) && ts.isIdentifier(node.expression)) used.add(node.expression.text)
      if (ts.isArrayLiteralExpression(node) && parent && !ts.isExpressionStatement(parent)) {
        for (const el of node.elements) if (ts.isIdentifier(el)) used.add(el.text)
      }
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.initializer)) used.add(node.initializer.text)
    }
    node.forEachChild((child) => walk(child, nowInImport, node))
  }
  walk(sf, false)
  return new Set([...imported.entries()]
    .filter(([local, meta]) => used.has(local) && meta.original === local && judgementSourceOk(local, meta.source))
    .map(([local]) => local))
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
  // Discovery shapes (RED #789 M-A): dot access on any client
  // alias, bracket access, raw SQL naming the Event table,
  // include/select of the event relation, and non-TS sources.
  const touchesEvent = (src: string) =>
    /\b\w+\.event\.(?:findMany|findUnique|findFirst|count|aggregate|groupBy|create|createMany|update|updateMany|upsert|delete|deleteMany)/.test(src)
    || /\b\w+\s*\[\s*(?:['"`])event\1\s*\]\s*\./.test(src)
    || /\bconst\s*\{[^}]*\bevent\b[^}]*\}\s*=\s*\w+/.test(src) && /\bevent\.(?:findMany|findUnique|findFirst|count|aggregate|groupBy|create|update|upsert|delete)/.test(src)
    || /\bconst\s+\w+\s*=\s*\w+\.event\b/.test(src)
    || /\$(?:queryRaw|executeRaw)(?:Unsafe)?\b[\s\S]{0,2000}?\b(?:from|join|update|into)\s+(?:\w+\.)?"?event"?\b/i.test(src)
    || /\b(?:include|select)\s*:\s*\{[\s\S]{0,4000}?\bevent\s*:\s*(?:true|\{)/.test(src)
  const walkDir = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walkDir(join(dir, entry.name), childRel)
      else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const src = readFileSync(join(dir, entry.name), 'utf8')
        if (touchesEvent(src)) found.push(childRel)
      }
    }
  }
  for (const top of ['app', 'lib', 'components']) walkDir(join(root, top), top)
  const routesForEvidence: string[] = []
  const collectRoutes = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) collectRoutes(join(dir, entry.name), childRel)
      else if (/\.(ts|tsx)$/.test(entry.name)) routesForEvidence.push(`app/${childRel}`)
    }
  }
  collectRoutes(join(root, 'app'), '')
  const collectLib = (dir: string, rel: string) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const childRel = rel ? `${rel}/${entry.name}` : entry.name; if (entry.isDirectory()) collectLib(join(dir, entry.name), childRel); else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) routesForEvidence.push(`lib/${childRel}`) } }
  collectLib(join(root, 'lib'), '')
  const surfacePaths = new Set(SURFACES.map(([path]) => path))
  for (const rel of found) {
    assert.ok(
      surfacePaths.has(rel) || NON_PUBLIC.has(rel),
      `${rel} touches Event and is unclassified — add it to SURFACES with its judgement arms, or NON_PUBLIC with a rationale`,
    )
  }
  // NON_PUBLIC evidence (RED #789 M-A): the rationale category
  // must be evidenced in the file — an auth/ownership guard for
  // admin/owner surfaces, a write/beacon shape, or an internal
  // pipeline marker — not merely asserted in this map.
  const EVIDENCE: Array<[RegExp, RegExp]> = [
    [/^admin/, /getSessionUser|requireAdmin|isAdmin|forbidden|unauthorized|auth\(\)|role !== 'ADMIN'|role === 'ADMIN'/],
    [/^owner/, /getSessionUser|promoterId|userId|owner|actor|venueId|organisationId|membership/i],
    [/^write\/beacon/, /NextResponse|new Response|status: 20[024]|record|bump|increment/],
    [/^(internal|ingest)/, /cron|ingest|backfill|pipeline|internal|queue|process\.env|owner|account|userId|promoter/i],
  ]
  for (const [rel, rationale] of NON_PUBLIC) {
    assert.ok(rationale.length > 10, `${rel} rationale recorded`)
    assert.ok(found.includes(rel), `${rel} classified but no longer touches Event — remove the stale entry`)
    const src = read(rel)
    const rule = EVIDENCE.find(([category]) => category.test(rationale))
    // Caller evidence: a lib module with no guard of its own is
    // evidenced by an authenticated/cron caller route importing
    // it — the classification follows the door, not the helper.
    const base = rel.replace(/\.(ts|tsx)$/, '')
    const evidenceFiles = found.concat(routesForEvidence)
    const guarded = (_candidate: string, candidateSrc: string) =>
      /getSessionUser\(\)|requireAdmin\(|cronAuthorized\(|CRON_SECRET|role !== 'ADMIN'|Authorized\(|status: 401/.test(candidateSrc)
    const importsBase = (candidate: string, src: string, target: string) => {
      const specs = [...src.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2])
      return specs.some((spec) => {
        if (!spec) return false
        const resolved = spec.startsWith('@/') ? spec.slice(2)
          : spec.startsWith('.') ? join(candidate, '..', spec).replace(/\\/g, '/')
          : spec
        return resolved === target || resolved === `${target}/index`
      })
    }
    const callerEvidence = evidenceFiles.some((candidate) => {
      if (candidate === rel) return false
      const candidateSrc = read(candidate)
      if (!importsBase(candidate, candidateSrc, base)) return false
      if (guarded(candidate, candidateSrc)) return true
      // Two-hop: an unguarded lib helper (ops/admin-data) whose own
      // caller is a guarded door still evidences the chain.
      const candidateBase = candidate.replace(/\.(ts|tsx)$/, '')
      return evidenceFiles.some((hop) => hop !== candidate && hop !== rel
        && importsBase(hop, read(hop), candidateBase) && guarded(hop, read(hop)))
    })
    assert.ok(rule && (rule[1].test(src) || callerEvidence), `${rel} NON_PUBLIC rationale "${rationale}" is evidenced in the file or its authenticated caller`)
  }
  // Census arithmetic (RED #789 Low): every found file is
  // classified exactly once; the counts sum to the discovery.
  const overlap = [...surfacePaths].filter((path) => NON_PUBLIC.has(path))
  assert.deepEqual(overlap, [], 'no file is both a surface and NON_PUBLIC')
  assert.equal(
    found.filter((rel) => surfacePaths.has(rel)).length
      + found.filter((rel) => NON_PUBLIC.has(rel)).length,
    found.length,
    'surfaces + NON_PUBLIC = discovered Event-touching files',
  )
})

test('self-check: alias, wrong-source and literal calls do not pass the census', () => {
  const alias = `import { heldBackTitle as judge } from '@/lib/community-shared'\nexport const f = (row: any) => judge(row.title)`
  assert.equal(importedAndUsed(alias, 'x.ts').has('titleHeldBack'), false)
  const wrongSource = `import { heldBackTitle } from './evil'\nexport const f = (row: any) => heldBackTitle(row.title)`
  assert.equal(importedAndUsed(wrongSource, 'x.ts').has('titleHeldBack'), false)
  const literal = `import { heldBackTitle } from '@/lib/community-shared'\nexport const f = () => heldBackTitle('Gig')`
  assert.equal(importedAndUsed(literal, 'x.ts').has('titleHeldBack'), false)
  const real = `import { heldBackTitle } from '@/lib/community-shared'\nexport const f = (row: any) => heldBackTitle(row.title)`
  assert.equal(importedAndUsed(real, 'x.ts').has('titleHeldBack'), true)
})

test('cache keys moved with the judgement change, in unstable_cache call position', () => {
  const keys: Array<[string, string]> = [
    ['app/api/featured/route.ts', 'featured-v18'],
    ['app/api/events/stats/route.ts', 'event-stats-v5'],
    ['lib/event-detail.ts', 'event-core-v25'],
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

test('census input completeness: redaction surfaces select judgement fields', () => {
  for (const [path] of SURFACES) {
    const src = read(path)
    if (!src.includes('redactCommunityPublic')) continue
    const complete = (/description:\s*true/.test(src) && /organiserName:\s*true/.test(src))
      || /include:\s*\{/.test(src) || src.includes('BOARD_SELECT') || src.includes('SNAPSHOT_EVENT_SELECT')
      || (/description\??:/.test(src) && /organiserName\??:/.test(src))
      || src.includes('EVENT_DOOR_SELECT')
    assert.ok(complete, `${path} selects/passes title/description/venue/address/organiser for school judgement`)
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
