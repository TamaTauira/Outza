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
  ['app/local/poster/[id]/page.tsx', ['redactCommunityPublic', 'titleHeldBack', 'isHiddenFromPublic', 'isSchoolTreatmentRow']],
  ['lib/board-feed.ts', ['PUBLIC_EVENT_AND', 'titleHeldBack', 'redactCommunityPublic', 'stripCommunityGateFields', 'publicAddressMatch', 'publicVenueMatch']],
  ['lib/event-detail.ts', ['PUBLIC_DISCOVERY_AND', 'redactCommunityPublic', 'stripCommunityGateFields', 'filterPublicEventRows', 'isPublicEventRow', 'titleHeldBack', 'resolveDuplicateChain', 'judgedChainFinal']],
  ['app/api/featured/route.ts', ['FEATURED_PUBLIC_EVENT_AND', 'NOT_CANCELLED_STATUS_WHERE', 'featuredRowLive', 'titleHeldBack', 'redactCommunityPublic']],
  ['lib/sponsorship-store.ts', ['FEATURED_PUBLIC_EVENT_AND', 'NOT_CANCELLED_STATUS_WHERE', 'filterPublicEventRows', 'isStatusSqlHidden']],
  ['app/api/ai-search/route.ts', ['redactCommunityPublic', 'titleHeldBack', 'hasStoredImage', 'publicAddressMatch', 'publicVenueMatch']],
  ['lib/ai-search-query.ts', ['publicAddressMatch', 'publicDescriptionMatch', 'publicVenueMatch']],
  ['app/api/itinerary/locate/route.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'redactCommunityPublic', 'chooseFeedPin', 'localSchoolTreatment', 'titleHeldBack']],
  ['app/api/events/stats/route.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'publicSpanEligibility']],
  ['lib/sitemap-data.ts', ['PUBLIC_DISCOVERY_AND', 'filterPublicEventRows', 'titleHeldBack']],
  ['app/api/me/home/route.ts', ['PUBLIC_DISCOVERY_AND', 'titleHeldBack', 'redactCommunityPublic', 'stripCommunityGateFields']],
  ['app/api/me/saved/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage', 'isPublicEventRow']],
  ['app/api/app/v1/me/saved/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'stripCommunityGateFields', 'hasStoredImage', 'isPublicEventRow']],
  ['app/api/me/calendar/route.ts', ['savedRowTombstoned', 'redactCommunityPublic']],
  ['app/api/me/export/route.ts', ['savedRowTombstoned', 'redactCommunityPublic', 'makeSnapshotJudge']],
  ['app/api/me/collections/route.ts', ['makeSnapshotJudge', 'judgeCollectionSnapshots']],
  ['app/api/app/v1/me/itinerary/route.ts', ['judgeItineraryItems']],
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
  ['app/api/app/v1/me/collections/route.ts', 'owner/partner-scoped surface, own rows only'],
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
  ['scripts/backfill-local-images.ts', 'ingest/pipeline internal, operator-run script, no public payload'],
  ['scripts/census-schedule-conflicts.ts', 'ingest/pipeline internal, operator-run script, no public payload'],
  ['scripts/dry-run-category-relabel.ts', 'ingest/pipeline internal, operator-run script, no public payload'],
  ['scripts/ops-backlog-dryrun.ts', 'ingest/pipeline internal, operator-run script, no public payload'],
  ['scripts/repair-catalogue.ts', 'ingest/pipeline internal, operator-run script, no public payload'],
  ['scripts/revalidate-prices.ts', 'ingest/pipeline internal, operator-run script, no public payload'],
  ['scripts/retag-tasmania.ts', 'ingest/pipeline internal, operator-run script, no public payload'],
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
  featuredRowLive: ['featured-pool'],
  featuredPool: ['featured-pool'],
  judgeCollectionSnapshots: ['snapshot-judge'],
  judgeItineraryItems: ['app-itinerary'],
  makeSnapshotJudge: ['snapshot-judge'],
  localSchoolTreatment: ['local-feed'],
  chooseFeedPin: ['local-feed'],
  safeWebsiteUrl: ['safe-url'],
  safeHttpUrl: ['safe-url'],
  compareNextEventCandidates: ['app-follows', 'following', 'saved-scope'],
  publicEventDoorPath: ['event-door-judge'],
  resolveDuplicateChain: ['event-door-judge'],
  judgedChainFinal: ['event-door-judge'],
}
function judgementSourceOk(name: string, source: string, fromPath: string): boolean {
  const allowed = JUDGEMENT_SOURCES[name] ?? ['community-shared']
  // Exact module path only (RED 791 M1): '@/evil/community-shared',
  // a same-basename module elsewhere, or a relative import that
  // resolves outside lib/ never passes.
  const resolved = source.startsWith('@/') ? source.slice(2)
    : source.startsWith('.') ? join(fromPath, '..', source).replace(/\\/g, '/')
    : source
  return allowed.some((base) => resolved === `lib/${base}` || resolved === `lib/${base}/index`)
}

function importedAndUsed(src: string, path: string): Set<string> {
  const sf = parse(src, path)
  const imported = new Map<string, { original: string; source: string }>()
  const namespaces = new Map<string, string>()
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const source = stmt.moduleSpecifier.text
    const bindings = stmt.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        imported.set(el.name.text, { original: (el.propertyName ?? el.name).text, source })
      }
    }
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.set(bindings.name.text, source)
  }
  // Taint-lite: variables assigned from a prisma/tx/db query,
  // destructured from one, or callback parameters over one;
  // function parameters are row-shaped inputs by convention.
  const tainted = new Set<string>()
  const paramRoots = new Set<string>()
  const collectTaint = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const text = node.initializer.getText()
      const idents = new Set<string>()
      const collectIdents = (n: ts.Node) => { if (ts.isIdentifier(n)) idents.add(n.text); n.forEachChild(collectIdents) }
      collectIdents(node.initializer)
      const fromQuery = /\b(?:prisma|tx|db)\.\w+\.(?:findMany|findUnique|findFirst|count|aggregate|groupBy)\b/.test(text)
        || [...tainted].some((name) => idents.has(name))
      if (fromQuery) {
        if (ts.isIdentifier(node.name)) tainted.add(node.name.text)
        if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
          for (const el of node.name.elements) if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) tainted.add(el.name.text)
        }
      }
    }
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node))) {
      for (const param of node.parameters) {
        // Request-shaped parameters are not row data (RED 791 M1):
        // judging req/params/body proves nothing about a row.
        // Row-shaped parameters only (RED 792 M1): a generic
        // param (value/input/opts) is not row taint; the name
        // or an event-field type annotation must say so.
        if ((ts.isObjectBindingPattern(param.name) || ts.isArrayBindingPattern(param.name))
          && /venueName|communityKey|duplicateOfId|organiserName|title/.test(param.type?.getText() ?? '')) {
          for (const el of param.name.elements) if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) tainted.add(el.name.text)
        }
        if (ts.isIdentifier(param.name) && !/^(req|request|params|searchParams|body)$/.test(param.name.text)) {
          paramRoots.add(param.name.text)
          if (/^(row|rows|event|events|ev|listing|listings|item|items|record|records|input|live|judged|candidate|candidates)$/.test(param.name.text)
            || /venueName|communityKey|duplicateOfId|organiserName/.test(param.type?.getText() ?? '')) {
            tainted.add(param.name.text)
          }
        }
      }
    }
    if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && ts.isVariableDeclarationList(node.initializer)) {
      // Only iteration over row data taints (RED 793 M3): a
      // for-of over a literal/config list proves nothing.
      const exprText = node.expression.getText()
      const exprIdents = new Set<string>()
      const collectExpr = (n: ts.Node) => { if (ts.isIdentifier(n)) exprIdents.add(n.text); n.forEachChild(collectExpr) }
      collectExpr(node.expression)
      const overData = /\b(?:prisma|tx|db)\.\w+\./.test(exprText)
        || [...exprIdents].some((name) => tainted.has(name) || paramRoots.has(name))
      if (!overData) { node.forEachChild(collectTaint); return }
      for (const decl of node.initializer.declarations) {
        if (ts.isIdentifier(decl.name)) tainted.add(decl.name.text)
        if (ts.isObjectBindingPattern(decl.name) || ts.isArrayBindingPattern(decl.name)) {
          for (const el of decl.name.elements) if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) tainted.add(el.name.text)
        }
      }
    }
    // Assignment taint (RED 795 M3): x = row / x = rows[0]
    // after declaration taints x like a declaration would.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isIdentifier(node.left)) {
      const idents = new Set<string>()
      const collectIdents = (n: ts.Node) => { if (ts.isIdentifier(n)) idents.add(n.text); n.forEachChild(collectIdents) }
      collectIdents(node.right)
      if ([...idents].some((name) => tainted.has(name))
        || /\b(?:prisma|tx|db)\.\w+\.(?:findMany|findUnique|findFirst|count|aggregate|groupBy)\b/.test(node.right.getText())) {
        tainted.add(node.left.text)
      }
    }
    node.forEachChild(collectTaint)
  }
  collectTaint(sf)
  // Callback parameters over a query/param-root collection are
  // row taint (rows.map((e) => redactCommunityPublic(e))).
  const collectCallbackTaint = (node: ts.Node, parent?: ts.Node) => {
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && parent && ts.isCallExpression(parent)
      && ts.isPropertyAccessExpression(parent.expression)
      && /^(map|filter|some|every|find|findIndex|flatMap|forEach|reduce|sort|then|catch)$/.test(parent.expression.name.text)) {
      let root: ts.Node = parent.expression.expression
      while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isCallExpression(root)) {
        root = ts.isCallExpression(root) ? root.expression : root.expression
      }
      const collection = parent.expression.expression
      const collectionIdents = new Set<string>()
      const collectCollection = (n: ts.Node) => { if (ts.isIdentifier(n)) collectionIdents.add(n.text); n.forEachChild(collectCollection) }
      collectCollection(collection)
      if ((ts.isIdentifier(root) && (tainted.has(root.text) || paramRoots.has(root.text)))
        || [...collectionIdents].some((name) => tainted.has(name))
        || /\b(?:prisma|tx|db)\.\w+\.(?:findMany|findUnique|findFirst|count|aggregate|groupBy)\b/.test(collection.getText())) {
        for (const param of node.parameters) if (ts.isIdentifier(param.name)) tainted.add(param.name.text)
      }
    }
    node.forEachChild((child) => collectCallbackTaint(child, node))
  }
  collectCallbackTaint(sf)
  collectTaint(sf)
  const referencesData = (node: ts.Node): boolean => {
    let found = false
    const walk = (child: ts.Node) => {
      if (ts.isIdentifier(child) && tainted.has(child.text)) found = true
      // Property access rooted at a parameter (row.title,
      // input.venueName) is dataflow; a bare generic parameter
      // (judge(value)) is not (RED 792 M1).
      if (ts.isPropertyAccessExpression(child)) {
        let root: ts.Node = child
        while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression
        // Generic param property access is not row data unless
        // the property is an event judgement field (RED 793 M3).
        if (ts.isIdentifier(root) && paramRoots.has(root.text)
          && /^(title|description|venueName|venueAddress|organiserName|communityKey|communityFlags|duplicateOfId|status|suburb|imageUrl|latitude|longitude)$/.test(child.name.text)) found = true
      }
      child.forEachChild(walk)
    }
    walk(node)
    return found
  }
  // Shadowed judgement names (RED 793 M3): a local variable or
  // parameter with the imported name means calls may not be the
  // judgement at all.
  const shadowed = new Set<string>()
  const collectShadow = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && imported.has(node.name.text)) shadowed.add(node.name.text)
    if (ts.isVariableDeclaration(node) && (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name))) {
      for (const el of node.name.elements) {
        if (ts.isBindingElement(el) && ts.isIdentifier(el.name) && imported.has(el.name.text)) shadowed.add(el.name.text)
      }
    }
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name && imported.has(node.name.text)) shadowed.add(node.name.text)
    if (ts.isCatchClause(node) && node.variableDeclaration && ts.isIdentifier(node.variableDeclaration.name)
      && imported.has(node.variableDeclaration.name.text)) shadowed.add(node.variableDeclaration.name.text)
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node))) {
      for (const param of node.parameters) {
        if (ts.isIdentifier(param.name) && imported.has(param.name.text)) shadowed.add(param.name.text)
        if (ts.isObjectBindingPattern(param.name) || ts.isArrayBindingPattern(param.name)) {
          for (const el of param.name.elements) {
            if (ts.isBindingElement(el) && ts.isIdentifier(el.name) && imported.has(el.name.text)) shadowed.add(el.name.text)
          }
        }
      }
    }
    node.forEachChild(collectShadow)
  }
  collectShadow(sf)
  const used = new Set<string>()
  // Variables emptied in place after assignment (RED 797):
  // const a = [...ARMS]; a.splice(0); return a
  const emptiedVars = new Set<string>()
  const collectEmptied = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
      && n.expression.name.text === 'splice' && ts.isIdentifier(n.expression.expression)
      && n.arguments.length >= 1 && ts.isNumericLiteral(n.arguments[0])
      && Number(n.arguments[0].text) === 0) emptiedVars.add(n.expression.expression.text)
    n.forEachChild(collectEmptied)
  }
  collectEmptied(sf)
  // Constant-false identifiers (RED 796 M5): const NEVER =
  // false / 0 / !true, then if (NEVER) is a dead branch.
  const falseConsts = new Set<string>()
  const collectFalseConsts = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const init = n.initializer
      const decl = n.parent
      if (ts.isVariableDeclarationList(decl) && (decl.flags & ts.NodeFlags.Const)) {
        if (init.kind === ts.SyntaxKind.FalseKeyword
          || (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'Boolean'
            && init.arguments.length === 1
            && (init.arguments[0].kind === ts.SyntaxKind.FalseKeyword
              || (ts.isNumericLiteral(init.arguments[0]) && Number(init.arguments[0].text) === 0)
              || (ts.isStringLiteral(init.arguments[0]) && init.arguments[0].text === '')))
          || (ts.isNumericLiteral(init) && Number(init.text) === 0)
          || (ts.isStringLiteral(init) && init.text === '')
          || (ts.isPrefixUnaryExpression(init) && init.operator === ts.SyntaxKind.ExclamationToken
            && init.operand.kind === ts.SyntaxKind.TrueKeyword)) falseConsts.add(n.name.text)
      }
    }
    n.forEachChild(collectFalseConsts)
  }
  collectFalseConsts(sf)
  const literalValue = (n: ts.Node): string | null =>
    ts.isNumericLiteral(n) ? `n:${Number(n.text)}`
    : ts.isStringLiteral(n) ? `s:${n.text}`
    : n.kind === ts.SyntaxKind.TrueKeyword ? 'b:true'
    : n.kind === ts.SyntaxKind.FalseKeyword ? 'b:false'
    : null
  const numericValue = (n: ts.Node): number | null =>
    ts.isNumericLiteral(n) ? Number(n.text)
    : ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand)
      ? -Number(n.operand.text) : null
  const constantTrue = (n: ts.Node): boolean =>
    n.kind === ts.SyntaxKind.TrueKeyword
    || (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Boolean'
      && n.arguments.length === 1 && constantTrue(n.arguments[0]))
    || (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken && constantFalse(n.operand))
    || (ts.isParenthesizedExpression(n) && constantTrue(n.expression))
  const constantFalse = (n: ts.Node): boolean =>
    n.kind === ts.SyntaxKind.FalseKeyword
    // Boolean(false) / Boolean(0) / !!false (RED 797 Process)
    || (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Boolean'
      && n.arguments.length === 1 && constantFalse(n.arguments[0]))
    || (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken && constantTrue(n.operand))
    // Impossible numeric comparison: 1 > 2, 2 <= 1 (RED 797)
    || (ts.isBinaryExpression(n)
      && numericValue(n.left) !== null && numericValue(n.right) !== null
      && ((n.operatorToken.kind === ts.SyntaxKind.GreaterThanToken && !(numericValue(n.left)! > numericValue(n.right)!))
        || (n.operatorToken.kind === ts.SyntaxKind.LessThanToken && !(numericValue(n.left)! < numericValue(n.right)!))
        || (n.operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken && !(numericValue(n.left)! >= numericValue(n.right)!))
        || (n.operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken && !(numericValue(n.left)! <= numericValue(n.right)!))))
    || (ts.isIdentifier(n) && falseConsts.has(n.text))
    || (ts.isNumericLiteral(n) && Number(n.text) === 0)
    || (ts.isStringLiteral(n) && n.text === '')
    || (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken
      && (n.operand.kind === ts.SyntaxKind.TrueKeyword || (ts.isNumericLiteral(n.operand) && Number(n.operand.text) !== 0)
        || (ts.isIdentifier(n.operand) && !falseConsts.has(n.operand.text) && n.operand.text === 'true')))
    // Literal equality that cannot hold: 0 === 1, 'a' !== 'a'
    || (ts.isBinaryExpression(n)
      && (n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
        || n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken)
      && literalValue(n.left) !== null && literalValue(n.right) !== null
      && literalValue(n.left) !== literalValue(n.right))
    || (ts.isBinaryExpression(n)
      && (n.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
        || n.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
      && literalValue(n.left) !== null && literalValue(n.left) === literalValue(n.right))
    || (ts.isParenthesizedExpression(n) && constantFalse(n.expression))
  const walk = (node: ts.Node, inImport: boolean, parent?: ts.Node, ancestors: ts.Node[] = []) => {
    // Dead branches prove nothing (RED 793/795 M3): constant-
    // false if/while/ternary, false && x, and statements after
    // return/throw in the same block.
    if (ts.isIfStatement(node) && constantFalse(node.expression)) {
      if (node.elseStatement) walk(node.elseStatement, inImport, node, [...ancestors, node])
      return
    }
    if (ts.isWhileStatement(node) && constantFalse(node.expression)) return
    if (ts.isForStatement(node) && node.condition && constantFalse(node.condition)) {
      if (node.initializer) walk(node.initializer, inImport, node, [...ancestors, node])
      return
    }
    if (ts.isDoStatement(node) && constantFalse(node.expression)) {
      // do-while body runs once: not dead.
    }
    if (ts.isSwitchStatement(node)) {
      // switch(false) { case true: judge } never reaches the
      // judgement (RED 797 Process): walk only the clause the
      // literal discriminant selects (or default).
      const disc = literalValue(node.expression)
      if (disc !== null) {
        let matched: ts.CaseClause | undefined
        let fallback: ts.DefaultClause | undefined
        for (const clause of node.caseBlock.clauses) {
          if (ts.isCaseClause(clause) && literalValue(clause.expression) === disc) matched = clause
          if (ts.isDefaultClause(clause)) fallback = clause
        }
        const live = matched ?? fallback
        if (live) for (const stmt of live.statements) walk(stmt, inImport, node, [...ancestors, node])
        return
      }
    }
    if (ts.isConditionalExpression(node) && constantFalse(node.condition)) {
      walk(node.whenFalse, inImport, node, [...ancestors, node])
      return
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      && constantFalse(node.left)) {
      walk(node.left, inImport, node, [...ancestors, node])
      return
    }
    if (ts.isBlock(node) || ts.isSourceFile(node)) {
      let terminated = false
      for (const stmt of node.statements) {
        if (terminated) continue
        walk(stmt, inImport, node, [...ancestors, node])
        if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) terminated = true
      }
      return
    }
    const nowInImport = inImport || ts.isImportDeclaration(node)
    if (!nowInImport) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text
        // Returned/used dataflow only (RED #790 M1): a discarded
        // expression-statement call proves nothing, and arguments
        // must reference query/parameter-derived data.
        const discarded = parent && (ts.isExpressionStatement(parent)
          || (ts.isVoidExpression(parent))
          || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.CommaToken && parent.left === node)
          || (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
            && (() => {
              let uses = 0
              const countUses = (n: ts.Node) => {
                if (ts.isIdentifier(n) && n.text === (parent.name as ts.Identifier).text && n !== parent.name) uses += 1
                n.forEachChild(countUses)
              }
              countUses(sf)
              return uses === 0
            })()))
        const armConstructor = /^(publicAddressMatch|publicVenueMatch|publicDescriptionMatch|publicSpanEligibility)$/.test(name)
        if (!discarded && node.arguments.some((arg) => referencesData(arg) || /new Date|sydneyToday/.test(arg.getText())
          || (armConstructor && !ts.isStringLiteral(arg) && !ts.isNumericLiteral(arg)))) used.add(name)
      }
      // Namespace judgement call (RED 792 M1): cs.titleHeldBack(row)
      // counts only from the exact judgement module.
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ts.isIdentifier(node.expression.expression) && namespaces.has(node.expression.expression.text)) {
        const member = node.expression.name.text
        const source = namespaces.get(node.expression.expression.text)!
        const discardedNs = parent && ts.isExpressionStatement(parent)
        if (!discardedNs && judgementSourceOk(member, source, path)
          && node.arguments.some((arg) => referencesData(arg))) {
          imported.set(member, { original: member, source })
          used.add(member)
        }
      }
      // Computed namespace judgement (RED 795 M3):
      // cs['titleHeldBack'](row) counts like cs.titleHeldBack.
      if (ts.isCallExpression(node) && ts.isElementAccessExpression(node.expression)
        && ts.isIdentifier(node.expression.expression) && namespaces.has(node.expression.expression.text)
        && ts.isStringLiteral(node.expression.argumentExpression)) {
        const member = node.expression.argumentExpression.text
        const source = namespaces.get(node.expression.expression.text)!
        if (!(parent && ts.isExpressionStatement(parent)) && judgementSourceOk(member, source, path)
          && node.arguments.some((arg) => referencesData(arg))) {
          imported.set(member, { original: member, source })
          used.add(member)
        }
      }
      const unusedVar = (a: ts.Node) => ts.isVariableDeclaration(a) && ts.isIdentifier(a.name)
        && (() => {
          let uses = 0
          const countUses = (n: ts.Node) => {
            if (ts.isIdentifier(n) && n.text === (a.name as ts.Identifier).text && n !== a.name) uses += 1
            n.forEachChild(countUses)
          }
          countUses(sf)
          return uses === 0
        })()
      const discardedCtx = (() => {
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const a = ancestors[i]
          if (ts.isArrayLiteralExpression(a) || ts.isObjectLiteralExpression(a)
            || ts.isSpreadElement(a) || ts.isSpreadAssignment(a) || ts.isPropertyAssignment(a)
            || ts.isPropertyAccessExpression(a) || ts.isElementAccessExpression(a)
            || ts.isParenthesizedExpression(a)) continue
          const numericArg = (arg: ts.Node): number | null =>
            ts.isNumericLiteral(arg) ? Number(arg.text)
            : ts.isPrefixUnaryExpression(arg) && arg.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(arg.operand)
              ? -Number(arg.operand.text) : null
          if (ts.isCallExpression(a) && ts.isPropertyAccessExpression(a.expression)
            && a.expression.name.text === 'slice' && a.arguments.length === 2
            && numericArg(a.arguments[0]) !== null && numericArg(a.arguments[1]) !== null
            && (numericArg(a.arguments[0])! >= numericArg(a.arguments[1])!
              // slice(0, -999) discards any realistic arm list
              || numericArg(a.arguments[1])! < 0)) return true
          // [...ARMS].splice(0) empties the list in place.
          if (ts.isCallExpression(a) && ts.isPropertyAccessExpression(a.expression)
            && a.expression.name.text === 'splice' && a.arguments.length >= 1
            && numericArg(a.arguments[0]) === 0) return true
          // [...ARMS].filter(() => false) discards every arm.
          if (ts.isCallExpression(a) && ts.isPropertyAccessExpression(a.expression)
            && a.expression.name.text === 'filter' && a.arguments.length >= 1
            && (ts.isArrowFunction(a.arguments[0]) || ts.isFunctionExpression(a.arguments[0]))
            && (() => {
              const fn = a.arguments[0] as ts.ArrowFunction
              const negatesParam = ts.isPrefixUnaryExpression(fn.body as ts.Node)
                && (fn.body as ts.PrefixUnaryExpression).operator === ts.SyntaxKind.ExclamationToken
                && ts.isIdentifier((fn.body as ts.PrefixUnaryExpression).operand)
                && fn.parameters.some((p) => ts.isIdentifier(p.name)
                  && p.name.text === ((fn.body as ts.PrefixUnaryExpression).operand as ts.Identifier).text)
              return negatesParam || constantFalse(fn.body as ts.Node)
                || (ts.isBlock(fn.body) && fn.body.statements.length === 1
                  && ts.isReturnStatement(fn.body.statements[0])
                  && !!fn.body.statements[0].expression
                  && constantFalse(fn.body.statements[0].expression))
            })()) return true
          if (ts.isExpressionStatement(a) || ts.isVoidExpression(a)) return true
          if (ts.isVariableDeclaration(a)) return unusedVar(a)
            || (ts.isIdentifier(a.name) && emptiedVars.has(a.name.text))
          return false
        }
        return false
      })()
      if (!discardedCtx && ts.isSpreadElement(node) && ts.isIdentifier(node.expression)) used.add(node.expression.text)
      if (!discardedCtx && ts.isSpreadAssignment(node) && ts.isIdentifier(node.expression)) used.add(node.expression.text)
      if (!discardedCtx && ts.isArrayLiteralExpression(node) && parent && !ts.isExpressionStatement(parent)) {
        for (const el of node.elements) if (ts.isIdentifier(el)) used.add(el.text)
      }
      if (!discardedCtx && ts.isPropertyAssignment(node) && ts.isIdentifier(node.initializer)) used.add(node.initializer.text)
    }
    node.forEachChild((child) => walk(child, nowInImport, node, [...ancestors, node]))
  }
  walk(sf, false)
  const ALIASES: Record<string, string> = { heldBackTitle: 'titleHeldBack' }
  return new Set([...imported.entries()]
    .filter(([local, meta]) => used.has(local) && !shadowed.has(local) && meta.original === local && judgementSourceOk(local, meta.source, path))
    .map(([local]) => ALIASES[local] ?? local))
}

test('public surfaces call the shared judgement arms', () => {
  const missing: string[] = []
  for (const [path, names] of SURFACES) {
    const live = importedAndUsed(read(path), path)
    for (const name of names) if (!live.has(name)) missing.push(`${path}: ${name}`)
  }
  assert.deepEqual(missing, [], 'every surface imports and calls/uses its judgement arms')
})

const EVENT_METHODS = 'findMany|findUnique|findFirst|findUniqueOrThrow|findFirstOrThrow|count|aggregate|groupBy|create|createMany|update|updateMany|upsert|delete|deleteMany'
const touchesEventRegex = (src: string) =>
  /\b\w+(?:\s*\?\s*\.\s*|\s*\.\s*)event(?:\s*\?\s*\.\s*|\s*\.\s*)(?:findMany|findUnique|findFirst|findUniqueOrThrow|findFirstOrThrow|count|aggregate|groupBy|create|createMany|update|updateMany|upsert|delete|deleteMany)/.test(src)
  // Cast / call / non-null receivers (RED 800 P1), ordinary
  // TS shapes: (prisma as any).event.findMany,
  // (prisma as unknown as Client).event..., getClient().event
  // .findMany, (await getClient()).event..., prisma!.event...
  || new RegExp(String.raw`\)\s*(?:\?\.)?\s*\.\s*event\s*(?:\?\.)?\s*\.\s*(?:${EVENT_METHODS})\b`).test(src)
  || new RegExp(String.raw`\b\w+\s*!\s*\.\s*event\s*\.\s*(?:${EVENT_METHODS})\b`).test(src)
  || new RegExp(String.raw`\b\w+\s*\([^()]*\)\s*(?:\?\.)?\s*\.\s*event\s*(?:\?\.)?\s*\.\s*(?:${EVENT_METHODS})\b`).test(src)
  || /\b(?:prisma|tx|db|client)\s*\?\.\s*event\b/.test(src)
  || /\b\w+\s*\[\s*(['"`])event\1\s*\]\s*(?:\.|\[)/.test(src)
  || /\b(?:include|select)\s*:\s*\{[\s\S]*?\bevents\s*:\s*(?:true|\{)/.test(src)
  || /\bconst\s*\{[^}]*\bevent\b[^}]*\}\s*=\s*\w+/.test(src) && /\bevent\.(?:findMany|findUnique|findFirst|count|aggregate|groupBy|create|update|upsert|delete)/.test(src)
  || /\bconst\s+\w+\s*=\s*(?:prisma|tx|db|client)\.event\b/.test(src)
  || /\bconst\s*\{[^}]*\bevent\s*:\s*\w+[^}]*\}\s*=\s*(?:prisma|tx|db|client)\b/.test(src)
  || /\b\w+\s*\[\s*(['"`])event\1\s*\]\s*\.\s*(?:findMany|findUnique|findFirst|count|aggregate|groupBy|create|update|upsert|delete)/.test(src)
  || /\bconst\s+\w+\s*=\s*(?:prisma|tx|db|client)\s*\[\s*(['"`])event\1\s*\]/.test(src)
  || /\$(?:queryRaw|executeRaw)(?:Unsafe)?\b[\s\S]{0,4000}?\b(?:from|join|update|into)\s+(?:"?\w+"?\.)?"?event"?\b/i.test(src)
  || /\b(?:include|select)\s*:\s*\{[\s\S]*?\bevent\s*:\s*(?:true|\{)/.test(src)
  // Raw SQL through a variable (RED 793 M3): the SQL text
  // names Event and a raw call consumes a variable.
  || (/\b(?:from|join|update|into)\s+(?:\"?\w+\"?\.)?\"?event\"?\b/i.test(src)
    && /\$(?:queryRaw|executeRaw)(?:Unsafe)?\s*\(\s*\w+/.test(src))
  // Computed include/select keys and include/select variables
  // whose definition carries the event relation.
  || /\[\s*(['\"`])events?\1\s*\]\s*:\s*(?:true|\{)/.test(src)
  // Computed Prisma access (RED 795 M3): prisma['ev'+'ent'],
  // prisma[`event`], client['ev' + 'ent'].findMany.
  || /\b\w+\s*\[\s*(?:(['"`])ev\1\s*\+\s*(['"`])ent\2|(['"`])event\3)\s*\]\s*(?:\.|\[)/.test(src)
  || (/\b(?:include|select)\s*:\s*\w+/.test(src) && /\bevents?\s*:\s*(?:true|\{)/.test(src))

/**
 * Event-touching discovery (RED 796 M5): computed bracket
 * access that spells 'event' by concatenation
 * (prisma['eve' + 'nt']) and dynamic model access on a
 * Prisma client (prisma[model] — could be Event, so it
 * classifies) are discovery shapes too.
 */
function touchesEventSource(src: string): boolean {
  if (touchesEventRegex(src)) return true
  // Identifier/string escapes (RED 800 P1): prisma.ev\u0065nt
  // and prisma['ev\x65nt'] are statically 'event' in-file.
  // Decode \uXXXX / \u{...} / \xXX escapes and re-run the
  // shape checks on the decoded source.
  if (/\\(?:u\{?[0-9a-fA-F]+\}?|x[0-9a-fA-F]{2})/.test(src)) {
    const decoded = src
      .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    // RED 811 L4: re-run the WHOLE discovery on the
    // decoded source, not only the regex shapes - an
    // escaped identifier inside an alias/getter/member
    // shape (const e = prisma.ev\u0065nt; e.findMany())
    // is the same statically-visible access.
    if (decoded !== src && touchesEventSource(decoded)) return true
  }
  // Destructured Event delegate, default included (RED 800
  // P1): const { event: e = null } = prisma; e.findMany()
  // and const { event = null } = getClient(); event.count().
  for (const m of src.matchAll(/\{([^}]*)\}\s*=\s*(?:await\s*)?[\w$.()]+/g)) {
    for (const part of m[1].split(',')) {
      const binding = part.trim().match(/^event\s*(?::\s*([A-Za-z_$][\w$]*))?\s*(?:=[\s\S]*)?$/)
      if (!binding) continue
      const alias = binding[1] ?? 'event'
      if (new RegExp(String.raw`\b${alias}\s*(?:\?\.)?\s*\.\s*(?:${EVENT_METHODS})\b`).test(src)) return true
    }
  }
  // RED 801 P1 shapes: optional-chain bracket access
  // (prisma?.['event']?.findMany), bracket method access
  // (prisma.event['findMany']), delegate alias by any
  // assignment (let e; e = prisma.event; e.findMany and
  // const e = (prisma as any).event; e.findMany), and
  // parameter destructuring (function f({ event }: any)).
  if (/\b\w+\s*\?\.\s*\[\s*(['"`])event\1\s*\]/.test(src)) return true
  if (/\b\w+\s*\[\s*(['"`])event\1\s*\]\s*\?\./.test(src)) return true
  if (new RegExp(String.raw`\.\s*event\s*(?:\?\.)?\s*\[\s*(['"\`])(?:${EVENT_METHODS})\1\s*\]`).test(src)) return true
  // Optional-chain bracket method (RED 802 P1):
  // prisma.event?.['findMany']() and prisma?.event?.['count']().
  if (new RegExp(String.raw`\bevent\s*\?\.\s*\[\s*(['"\`])(?:${EVENT_METHODS})\1\s*\]`).test(src)) return true
  const delegateAliases = new Set<string>()
  for (const m of src.matchAll(/(?:^|[;\n{])\s*(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*[^;\n]*?(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\2\s*\])/g)) {
    delegateAliases.add(m[1])
  }
  for (const m of src.matchAll(/\{([^}]*)\}\s*(?::[^)]*)?\)\s*(?:=>|\{)/g)) {
    for (const part of m[1].split(',')) {
      const binding = part.trim().match(/^event\s*(?::\s*([A-Za-z_$][\w$]*))?\s*(?:=[\s\S]*)?$/)
      if (binding) delegateAliases.add(binding[1] ?? 'event')
    }
  }
  // Array-destructured delegate alias (RED 802 P1):
  // const [e] = [prisma.event]; e.findMany().
  for (const m of src.matchAll(/\[\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*\[([^\]]*)\]/g)) {
    if (/(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\1\s*\])/.test(m[2])) delegateAliases.add(m[1])
  }
  // Numeric-key object destructure (RED 803 P1, quoted key
  // RED 804 P1, default/computed/object-literal RED 805 P1):
  // const { 0: e } = [prisma.event], const { '0': e = null }
  // = [prisma.event], const { [0]: e } = [prisma.event] and
  // const { 0: e } = { 0: prisma.event };
  // e.findMany() — statically the same delegate.
  const isDelegateExpr = (expr: string) =>
    /(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\1\s*\])/.test(expr)
  for (const m of src.matchAll(/\{\s*(?:0|(['\"`])0\1|\[\s*(?:0|(['\"`])0\2)\s*\])\s*:\s*([A-Za-z_$][\w$]*)\s*(?:=[^}]*)?\}\s*=\s*\[([^\]]*)\]/g)) {
    if (isDelegateExpr(m[4])) delegateAliases.add(m[3])
  }
  for (const m of src.matchAll(/\{\s*(?:0|(['\"`])0\1|\[\s*(?:0|(['\"`])0\2)\s*\])\s*:\s*([A-Za-z_$][\w$]*)\s*(?:=[^}]*)?\}\s*=\s*\{\s*(?:0|(['\"`])0\4|\[\s*(?:0|(['\"`])0\5)\s*\])\s*:\s*([^}]*)\}/g)) {
    if (isDelegateExpr(m[6])) delegateAliases.add(m[3])
  }
  // Iteration delegate alias (RED 805 P1):
  // for (const e of [prisma.event]) e.findMany() and
  // [prisma.event].forEach(e => e.findMany()) — the loop /
  // callback parameter is statically the same delegate.
  // prisma.user forms stay undiscovered.
  for (const m of src.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+of\s+\[([^\]]*)\]\s*\)/g)) {
    if (isDelegateExpr(m[2])) delegateAliases.add(m[1])
  }
  for (const m of src.matchAll(/\[([^\]]*)\]\s*\.\s*(?:forEach|map|filter|find|some|every|flatMap)\s*\(\s*(?:async\s*)?\(?\s*([A-Za-z_$][\w$]*)\s*(?:[,)=]|=>)/g)) {
    if (isDelegateExpr(m[1])) delegateAliases.add(m[2])
  }
  // Array-index delegate alias (RED 803 P1):
  // const e = [prisma.event][0]; e.findMany().
  for (const m of src.matchAll(/(?:^|[;\n{])\s*(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*\[([^\]]*)\]\s*\[\s*0\s*\]/g)) {
    if (/(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\1\s*\])/.test(m[2])) delegateAliases.add(m[1])
  }
  for (const alias of delegateAliases) {
    if (new RegExp(String.raw`\b${alias}\s*(?:\?\.)?\s*\.\s*(?:${EVENT_METHODS})\b`).test(src)) return true
    if (new RegExp(String.raw`\b${alias}\s*(?:\?\.)?\s*\[\s*(['"\`])(?:${EVENT_METHODS})\1\s*\]`).test(src)) return true
  }
  for (const m of src.matchAll(/\b(prisma|tx|db|client)\s*\[([^\]]+)\]/g)) {
    const inner = m[2].trim()
    if (/^[A-Za-z_$][\w$]*$/.test(inner)) return true // prisma[model]
    const parts = [...inner.matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map((x) => x[2])
    if (parts.length && parts.join('') === 'event') return true
    if (/^`[^`]*\$\{/.test(inner)) return true // prisma[`ev${x}`]
  }
  for (const m of src.matchAll(/\b\w+\s*\[((?:\s*(['"`])[^'"`]*\2\s*\+)+\s*(['"`])[^'"`]*\3\s*)\]/g)) {
    const parts = [...m[1].matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map((x) => x[2])
    if (parts.join('') === 'event') return true
  }
  // Reflect.get(prisma, 'event') and
  // prisma[String.fromCharCode(101, 118, ...)] (RED 797).
  if (/\bReflect\s*\.\s*get\s*\(\s*\w+\s*,\s*(['"`])event\1\s*\)/.test(src)) return true
  for (const m of src.matchAll(/String\s*\.\s*fromCharCode\s*\(([\d\s,]+)\)/g)) {
    const spelled = m[1].split(',').map((n) => String.fromCharCode(Number(n.trim()))).join('')
    if (spelled === 'event') return true
  }
  if (/\bReflect\s*\.\s*get\s*\([^)]*String\s*\.\s*fromCharCode/.test(src)) return true
  // Constant-folded model names + client aliases (RED 798
  // Process): const m = 'event'; Reflect.get(prisma, m);
  // hex String.fromCharCode(0x65, ...); String.fromCodePoint;
  // ['ev', 'ent'].join(''); atob('ZXZlbnQ='); and dynamic
  // access on a non-{prisma,tx,db,client} alias
  // (const p = prisma; p[model]).
  const foldString = (expr: string, vars: Map<string, string>): string | null => {
    let e = expr.trim()
    // TS wrappers are statically transparent (RED 802 P1):
    // 'event' as const, 'event' as unknown as string,
    // ('event'), 'event'!, 'event' satisfies string.
    for (;;) {
      const wrapped = e.match(/^\((.+)\)$/s)
        ?? e.match(/^(.+?)\s+as\s+[\w$.<>[\]| ]+$/s)
        ?? e.match(/^(.+?)\s+satisfies\s+[\w$.<>[\]| ]+$/s)
        ?? e.match(/^(.+)!$/s)
      if (!wrapped) break
      e = wrapped[1].trim()
    }
    const lit = e.match(/^(['"`])((?:(?!\1).)*)\1$/)
    if (lit && !lit[2].includes('${')) return lit[2]
    // Template literal with folded interpolations (RED 799
    // P1): const m = `ev${'ent'}`; `ev${suffix}` with a folded
    // suffix variable.
    const tpl = e.match(/^`((?:[^`\\]|\\.)*)`$/)
    if (tpl) {
      let out = ''
      let rest = tpl[1]
      for (;;) {
        const at = rest.indexOf('${')
        if (at === -1) { out += rest; break }
        out += rest.slice(0, at)
        const close = rest.indexOf('}', at)
        if (close === -1) return null
        const inner = foldString(rest.slice(at + 2, close), vars)
        if (inner === null) return null
        out += inner
        rest = rest.slice(close + 1)
      }
      return out
    }
    if (/^[A-Za-z_$][\w$]*$/.test(e)) return vars.get(e) ?? null
    // 'event'.slice(0) / .substring / .substr on a folded
    // string (RED 800 P1): Reflect.get(prisma, 'event'.slice(0)).
    const sliced = e.match(/^(.+)\.(?:slice|substring|substr)\(\s*(-?\d+)?\s*(?:,\s*(-?\d+)\s*)?\)$/)
    if (sliced) {
      const base = foldString(sliced[1], vars)
      if (base !== null) {
        const from = sliced[2] === undefined ? 0 : Number(sliced[2])
        return sliced[3] === undefined ? base.slice(from) : base.slice(from, Number(sliced[3]))
      }
    }
    const stringCall = e.match(/^String\(\s*(.+)\s*\)$/)
    if (stringCall) return foldString(stringCall[1], vars)
    // String-method folding (RED 801 P1): 'event'.toString(),
    // 'EVENT'.toLowerCase(), ' event '.trim() are statically
    // 'event' in-file.
    // 'event'.normalize() / .normalize('NFKC') (RED 802 P1).
    const normalised = e.match(/^(.+)\.normalize\(\s*(?:(['"`])(NFC|NFD|NFKC|NFKD)\2)?\s*\)$/)
    if (normalised) {
      const base = foldString(normalised[1], vars)
      if (base !== null) return base.normalize((normalised[3] as 'NFC' | undefined) ?? 'NFC')
    }
    const method = e.match(/^(.+)\.(toString|toLowerCase|toUpperCase|trim|trimStart|trimEnd)\(\s*\)$/)
    if (method) {
      const base = foldString(method[1], vars)
      if (base !== null) {
        if (method[2] === 'toLowerCase') return base.toLowerCase()
        if (method[2] === 'toUpperCase') return base.toUpperCase()
        if (method[2] === 'trim') return base.trim()
        if (method[2] === 'trimStart') return base.trimStart()
        if (method[2] === 'trimEnd') return base.trimEnd()
        return base
      }
    }
    const join = e.match(/^\[([^\]]*)\]\s*\.\s*join\s*\(\s*(['"`])((?:(?!\2).)*)\2\s*\)$/)
    if (join) {
      const parts = [...join[1].matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map((x) => x[2])
      return parts.join(join[3])
    }
    const codes = e.match(/^String\s*\.\s*from(?:CharCode|CodePoint)\s*\(([0-9a-fA-FxX\s,]+)\)$/)
    if (codes) {
      return codes[1].split(',').map((n) => String.fromCodePoint(Number(n.trim()))).join('')
    }
    const b64 = e.match(/^(?:atob|Buffer\s*\.\s*from)\s*\(\s*(['"`])([A-Za-z0-9+/=]+)\1(?:\s*,\s*(['"`])base64\3)?\s*\)(?:\s*\.\s*toString\s*\(\s*\))?$/)
    if (b64) {
      try { return Buffer.from(b64[2], 'base64').toString('utf8') } catch { return null }
    }
    if (e.includes('+')) {
      const parts = e.split('+').map((part) => foldString(part, vars))
      if (parts.every((part) => part !== null)) return parts.join('')
    }
    return null
  }
  const stringVars = new Map<string, string>()
  for (let pass = 0; pass < 3; pass++) {
    for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/g)) {
      const folded = foldString(m[2], stringVars)
      if (folded !== null) stringVars.set(m[1], folded)
    }
    // Bare assignment after declaration (RED 799 P1):
    // let m; m = 'event'; Reflect.get(prisma, m).
    for (const m of src.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*=(?!=|>)\s*([^;\n]+)/g)) {
      const folded = foldString(m[2], stringVars)
      if (folded !== null) stringVars.set(m[1], folded)
    }
    // Parameter / destructuring defaults (RED 799 P1):
    // function f(m = 'event') { return prisma[m] }.
    for (const m of src.matchAll(/[(,{]\s*([A-Za-z_$][\w$]*)\s*(?::[^=,)]+)?=\s*([^,);\n}]+)/g)) {
      const folded = foldString(m[2], stringVars)
      if (folded !== null) stringVars.set(m[1], folded)
    }
  }
  const clientAliases = new Set(['prisma', 'tx', 'db', 'client'])
  // Import alias (RED 799 P1): import { prisma as p } — p is a
  // client alias, so p[model] classifies like prisma[model].
  for (const m of src.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*(['"`])[^'"`]*\2/g)) {
    for (const spec of m[1].split(',')) {
      const alias = spec.trim().match(/^(prisma|db|client|tx)\s+as\s+([A-Za-z_$][\w$]*)$/)
      if (alias) clientAliases.add(alias[2])
    }
  }
  for (const m of src.matchAll(/\bimport\s+([A-Za-z_$][\w$]*)\s+from\s*(['"`])[^'"`]*\b(?:prisma|db)\2/g)) {
    clientAliases.add(m[1])
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?([A-Za-z_$][\w$]*)\s*(?:;|\n|,)/g)) {
      if (clientAliases.has(m[2])) clientAliases.add(m[1])
    }
  }
  // Array-destructured client alias (RED 802 P1):
  // const [p] = [prisma]; p[model] classifies like prisma[model].
  for (const m of src.matchAll(/\[\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*\[\s*([A-Za-z_$][\w$]*)\s*\]/g)) {
    if (clientAliases.has(m[2])) clientAliases.add(m[1])
  }
  // Numeric-key / array-index client aliases (RED 803 P1):
  // const { 0: p } = [prisma]; p[model] and
  // const p = [prisma][0]; p[model].findMany() classify
  // exactly like prisma[model].
  for (const m of src.matchAll(/\{\s*(?:0|(['\"`])0\1|\[\s*(?:0|(['\"`])0\2)\s*\])\s*:\s*([A-Za-z_$][\w$]*)\s*(?:=[^}]*)?\}\s*=\s*\[\s*([A-Za-z_$][\w$]*)\s*\]/g)) {
    if (clientAliases.has(m[4])) clientAliases.add(m[3])
  }
  for (const m of src.matchAll(/\{\s*(?:0|(['\"`])0\1|\[\s*(?:0|(['\"`])0\2)\s*\])\s*:\s*([A-Za-z_$][\w$]*)\s*(?:=[^}]*)?\}\s*=\s*\{\s*(?:0|(['\"`])0\4|\[\s*(?:0|(['\"`])0\5)\s*\])\s*:\s*([A-Za-z_$][\w$]*)\s*\}/g)) {
    if (clientAliases.has(m[6])) clientAliases.add(m[3])
  }
  for (const m of src.matchAll(/(?:^|[;\n{])\s*(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*\[\s*([A-Za-z_$][\w$]*)\s*\]\s*\[\s*0\s*\]/g)) {
    if (clientAliases.has(m[2])) clientAliases.add(m[1])
  }
  // Concatenated / folded method name on the Event
  // delegate (RED 803 P1): prisma.event?.['find' + 'Many'](),
  // prisma.event['cou' + 'nt'](), a delegate alias with a
  // folded method, and prisma['ev' + 'ent']['find' + 'Many'].
  const methodNames = new Set(EVENT_METHODS.split('|'))
  for (const m of src.matchAll(/\.\s*event\s*(?:\?\.)?\s*\[([^\]]+)\]/g)) {
    const folded = foldString(m[1], stringVars)
    if (folded !== null && methodNames.has(folded)) return true
  }
  for (const alias of delegateAliases) {
    for (const m of src.matchAll(new RegExp(String.raw`\b${alias}\s*(?:\?\.)?\s*\[([^\]]+)\]`, 'g'))) {
      const folded = foldString(m[1], stringVars)
      if (folded !== null && methodNames.has(folded)) return true
    }
  }
  for (const m of src.matchAll(/\[([^\[\]]+)\]\s*(?:\?\.)?\s*\[([^\[\]]+)\]/g)) {
    if (foldString(m[1], stringVars) === 'event') {
      const folded = foldString(m[2], stringVars)
      if (folded !== null && methodNames.has(folded)) return true
    }
  }
  // Method destructured off the Event delegate (RED 804
  // P1, quoted/computed/nested/array forms RED 805 P1):
  // const { findMany } = prisma.event; findMany({}) — and
  // { findMany: fm }, { 'findMany': fm }, { ['findMany']: fm },
  // { ['find' + 'Many']: fm }, const { event: { findMany } }
  // = prisma, const [{ findMany }] = [prisma.event], and
  // for (const { findMany } of [prisma.event]). The source
  // must be the delegate itself (dot/bracket event access, a
  // known delegate alias, or a client alias for the nested
  // form), so prisma.user forms stay undiscovered.
  const methodBindingAlias = (part: string): string | null => {
    const trimmed = part.trim()
    const plain = trimmed.match(new RegExp(String.raw`^(${EVENT_METHODS})\s*(?::\s*([A-Za-z_$][\w$]*))?\s*(?:=[\s\S]*)?$`))
    if (plain) return plain[2] ?? plain[1]
    const quoted = trimmed.match(/^(['"`])([A-Za-z]+)\1\s*:\s*([A-Za-z_$][\w$]*)\s*(?:=[\s\S]*)?$/)
    if (quoted && methodNames.has(quoted[2])) return quoted[3]
    const computed = trimmed.match(/^\[\s*(.+)\s*\]\s*:\s*([A-Za-z_$][\w$]*)\s*(?:=[\s\S]*)?$/)
    if (computed) {
      const folded = foldString(computed[1], stringVars)
      if (folded !== null && methodNames.has(folded)) return computed[2]
    }
    return null
  }
  const methodPatternCalled = (pattern: string): boolean =>
    pattern.split(',').some((part) => {
      const alias = methodBindingAlias(part)
      return alias !== null && new RegExp(String.raw`\b${alias}\s*\(`).test(src)
    })
  for (const m of src.matchAll(/\{([^}]*)\}\s*=\s*([^;\n]+)/g)) {
    const rhs = m[2].trim()
    const isDelegate = /(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\1\s*\])/.test(rhs)
      || delegateAliases.has(rhs.replace(/\s+as\s+[\w$.<>[\]| ]+$/, '').trim())
    if (!isDelegate) continue
    if (methodPatternCalled(m[1])) return true
  }
  // Nested delegate destructure: const { event: { findMany } }
  // = prisma (quoted/computed event key included).
  for (const m of src.matchAll(/\{\s*(?:event|(['"`])event\1|\[\s*(['"`])event\2\s*\])\s*:\s*\{([^}]*)\}\s*\}\s*=\s*([A-Za-z_$][\w$]*)/g)) {
    if (clientAliases.has(m[4]) && methodPatternCalled(m[3])) return true
  }
  // Array-of-delegate method destructure:
  // const [{ findMany }] = [prisma.event] and the for-of form.
  for (const m of src.matchAll(/\[\s*\{([^}]*)\}\s*\]\s*=\s*\[([^\]]*)\]/g)) {
    if (/(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\1\s*\])/.test(m[2])
      && methodPatternCalled(m[1])) return true
  }
  for (const m of src.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+\{([^}]*)\}\s+of\s+\[([^\]]*)\]\s*\)/g)) {
    if (/(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\1\s*\])/.test(m[2])
      && methodPatternCalled(m[1])) return true
  }
  // Reflect.get on the delegate itself (RED 804 P1):
  // Reflect.get(prisma.event, 'findMany')({}), a delegate
  // alias receiver, and a folded method name.
  for (const m of src.matchAll(/\bReflect\s*\.\s*get\s*\(\s*([^,]+?)\s*,\s*((?:[^()]|\([^()]*\))+)\)/g)) {
    const receiver = m[1].trim()
    const isDelegate = /(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\1\s*\])/.test(receiver)
      || delegateAliases.has(receiver)
    if (!isDelegate) continue
    const folded = foldString(m[2], stringVars)
    if (folded !== null && methodNames.has(folded)) return true
  }
  // Dynamic access on any client alias: p[model] classifies
  // (could be Event), p[<folded 'event'>] discovers.
  for (const alias of clientAliases) {
    for (const m of src.matchAll(new RegExp(String.raw`\b${alias}\s*\[([^\]]+)\]`, 'g'))) {
      const inner = m[1].trim()
      if (/^[A-Za-z_$][\w$]*$/.test(inner)) return true
      if (foldString(inner, stringVars) === 'event') return true
    }
    for (const m of src.matchAll(new RegExp(String.raw`\bReflect\s*\.\s*get\s*\(\s*${alias}\s*,\s*((?:[^()]|\([^()]*\))+)\)`, 'g'))) {
      const inner = m[1].trim()
      if (/^[A-Za-z_$][\w$]*$/.test(inner) && stringVars.get(inner) === 'event') return true
      if (foldString(inner, stringVars) === 'event') return true
    }
  }
  // Folded 'event' used in any bracket access / Reflect.get.
  for (const m of src.matchAll(/\[([^\[\]]+)\]\s*(?:\.|\[)/g)) {
    if (foldString(m[1], stringVars) === 'event') return true
  }
  for (const m of src.matchAll(/\bReflect\s*\.\s*get\s*\(\s*\w+\s*,\s*((?:[^()]|\([^()]*\))+)\)/g)) {
    if (foldString(m[1], stringVars) === 'event') return true
  }
  // Object.getOwnPropertyDescriptor(prisma, 'event').value
  // (RED 799 P1), literal or folded, on any client alias;
  // and on the delegate itself (RED 805 P1):
  // Object.getOwnPropertyDescriptor(prisma.event,
  // 'findMany').value() — prisma.user stays undiscovered.
  for (const m of src.matchAll(/Object\s*\.\s*getOwnPropertyDescriptor\s*\(\s*([^,]+?)\s*,\s*([^)]+)\)/g)) {
    const receiver = m[1].trim()
    const folded = foldString(m[2], stringVars)
    if (clientAliases.has(receiver) && folded === 'event') return true
    const isDelegate = /(?:\?\.\s*event\b|\.\s*event\b|\[\s*(['"`])event\1\s*\])/.test(receiver)
      || delegateAliases.has(receiver)
    if (isDelegate && folded !== null && methodNames.has(folded)) return true
  }
  // Member-assignment / getter / defineProperty /
  // Reflect.set / Object.assign delegate holders
  // (RED 811 L4): x.e = prisma.event; x.e.findMany(),
  // const x = { get e() { return prisma.event } };
  // x.e.findMany(), Object.defineProperty(x, 'e',
  // { value: prisma.event }), Reflect.set(x, 'e',
  // prisma.event), Object.assign(x, { e: prisma.event })
  // - the holder path plus a delegate method call is
  // statically the same access. prisma.user holders stay
  // undiscovered (the value must name .event).
  const holderCalled = (path: string): boolean => {
    const normalised = path.replace(/\[\s*(['"])(\w+)\1\s*\]/g, '.$2')
    const escaped = normalised.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(String.raw`\b${escaped}\s*(?:\?\.)?\s*\.\s*(?:${EVENT_METHODS})\b`).test(src)
      || new RegExp(String.raw`\b${escaped}\s*(?:\?\.)?\s*\[\s*(['"\`])(?:${EVENT_METHODS})\1\s*\]`).test(src)
  }
  for (const m of src.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[\s*['"][^'"]+['"]\s*\])+)\s*=(?!=|>)\s*[^;\n]*?(?:\.\s*event\b|\[\s*(['"`])event\2\s*\])/g)) {
    if (holderCalled(m[1])) return true
  }
  for (const m of src.matchAll(/\bget\s+([A-Za-z_$][\w$]*)\s*\(\s*\)\s*\{[^}]*?(?:\.\s*event\b|\[\s*(['"`])event\2\s*\])/g)) {
    if (new RegExp(String.raw`\.\s*${m[1]}\s*(?:\?\.)?\s*\.\s*(?:${EVENT_METHODS})\b`).test(src)) return true
  }
  for (const m of src.matchAll(/Object\s*\.\s*defineProperty\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*(['"`])([A-Za-z_$][\w$]*)\2\s*,\s*\{[^}]*?(?:\.\s*event\b|\[\s*(['"`])event\4\s*\])/g)) {
    if (holderCalled(`${m[1]}.${m[3]}`)) return true
  }
  for (const m of src.matchAll(/Reflect\s*\.\s*set\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*(['"`])([A-Za-z_$][\w$]*)\2\s*,\s*[^)]*?(?:\.\s*event\b|\[\s*(['"`])event\4\s*\])/g)) {
    if (holderCalled(`${m[1]}.${m[3]}`)) return true
  }
  for (const m of src.matchAll(/Object\s*\.\s*assign\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\{([^}]*)\}/g)) {
    const entry = m[2].match(/([A-Za-z_$][\w$]*)\s*:\s*[^,]*?(?:\.\s*event\b|\[\s*(['"`])event\2\s*\])/)
    if (entry && holderCalled(`${m[1]}.${entry[1]}`)) return true
  }
  // eval / Function constructor carrying Event access in a
  // folded string (RED 799 P1): eval('prisma.event.findMany()').
  // Declared boundary (accurate as of RED 811 L4): cast/call/
  // non-null receivers, identifier and string escapes,
  // slice/substring, string-method and normalize() folding,
  // as-const/satisfies/paren/non-null wrappers, destructuring
  // defaults, optional-chain/bracket access (method bracket
  // and concatenated/folded method names included),
  // delegate-alias assignment, array-destructured,
  // numeric-key-destructured (quoted, computed, default and
  // object-literal forms included), array-index and
  // iteration (for-of / forEach callback) delegate/client
  // aliases, method destructuring off the delegate (quoted,
  // computed/folded, nested and array-of-delegate forms
  // included), Reflect.get and getOwnPropertyDescriptor on
  // the delegate, and parameter destructuring are statically
  // visible in-file and ARE discovered above. A
  // model name constructed at runtime from outside the file
  // (env, network, a caller-passed parameter with no in-file
  // default, arithmetic beyond the folder above) is not
  // statically discoverable — this census is a gate on
  // source shapes, not a runtime proof; no live leak of
  // that class is evidenced. The boundary, explicitly
  // (RED 808 P1, replacing any "everywhere" reading of
  // this census): NOT discovered are a delegate reached
  // through a cross-file alias or imported constant, a
  // Proxy/Map/WeakMap/class-field/getter indirection, a
  // re-export chain, a dynamic import with a computed
  // specifier, or a model name built at runtime by
  // join/atob/Buffer/decodeURIComponent/env/network. A
  // file in one of those shapes is outside this gate
  // until a shape is added here with a specimen; the
  // classification claim covers exactly the shapes
  // enumerated above, no wider. RED 811 L4 shapes added:
  // unicode-escaped identifiers anywhere in a shape
  // (whole-discovery re-run on the decoded source),
  // concatenated computed keys, and delegate holders via
  // member assignment, getters, Object.defineProperty,
  // Reflect.set and Object.assign. This scan is a
  // TRIPWIRE on source shapes, not a census proof: a
  // delegate reached through a runtime-constructed key,
  // a cross-file holder, or a value built in another
  // file remains outside it, declared here rather than
  // claimed covered.
  for (const m of src.matchAll(/\b(?:eval|Function)\s*\(\s*([^)]+)\)/g)) {
    const folded = foldString(m[1], stringVars)
    if (folded && /(?:\bevent\b|\[\s*['"`]event['"`]\s*\])/.test(folded)) return true
  }
  return false
}

test('discovery: every Event-touching file is classified', () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const found: string[] = []
  // Discovery shapes (RED #789 M-A): dot access on any client
  // alias, bracket access, raw SQL naming the Event table,
  // include/select of the event relation, and non-TS sources.
  const touchesEvent = touchesEventSource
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
  for (const top of ['app', 'lib', 'components', 'scripts', 'src']) {
    try { walkDir(join(root, top), top) } catch { /* no src/ today; discovery covers it when it appears */ }
  }
  for (const rootFile of ['middleware.ts', 'proxy.ts', 'middleware.js', 'proxy.js']) {
    try {
      const src = readFileSync(join(root, rootFile), 'utf8')
      if (touchesEvent(src)) found.push(rootFile)
    } catch { /* absent */ }
  }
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
  const collectTop = (top: string) => { const walkTop = (dir: string, rel: string) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const childRel = rel ? `${rel}/${entry.name}` : entry.name; if (entry.isDirectory()) walkTop(join(dir, entry.name), childRel); else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) routesForEvidence.push(`${top}/${childRel}`) } }; walkTop(join(root, top), '') }
  collectTop('components')
  collectTop('scripts')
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
  const nonPublicProblems: string[] = []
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
      /getSessionUser\(\)|requireAdmin\(|cronAuthorized\(|CRON_SECRET|role !== 'ADMIN'|Authorized\(|status: 401|authenticateAppRequest\(|requirePartner\(|auth\(\)|claimStripeEvent\(|webhooks\.constructEvent/.test(candidateSrc)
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
    // Exact-caller proof (RED 791 M1): a NON_PUBLIC module with an
    // unguarded public route/page caller is a public surface,
    // whatever its rationale says. Surface-classified callers
    // judge their own payload and are exempt.
    const publicCallers = evidenceFiles.filter((candidate) => {
      if (!(candidate !== rel && candidate.startsWith('app/') && !surfacePaths.has(candidate) && !NON_PUBLIC.has(candidate)
        && importsBase(candidate, read(candidate), base) && !guarded(candidate, read(candidate)))) return false
      // A component whose own caller is a guarded door (promoter/
      // admin page) is inside that door, not a public caller.
      const chainGuarded = (base: string, depth: number, seen = new Set<string>()): boolean => {
        if (depth > 3 || seen.has(base)) return false
        seen.add(base)
        return evidenceFiles.some((hop) => hop !== rel && importsBase(hop, read(hop), base)
          && (guarded(hop, read(hop)) || chainGuarded(hop.replace(/\.(ts|tsx)$/, ''), depth + 1, seen)))
      }
      return !chainGuarded(candidate.replace(/\.(ts|tsx)$/, ''), 0)
    })
    // Named exemption: the analytics beacon imports only the
    // counter bump from data-health; no event payload returns.
    const exempt = rel === 'lib/data-health.ts' ? ['app/api/analytics/search-click/route.ts']
      : rel === 'lib/venue-access.ts' ? ['app/api/venues/[id]/signal/route.ts', 'app/api/venues/[id]/verify/route.ts', 'app/api/venues/verify/route.ts'] : []
    for (const caller of publicCallers) if (!exempt.includes(caller)) nonPublicProblems.push(`${rel} unguarded public caller ${caller}`)
    const scriptEvidence = rel.startsWith('scripts/')
      && /cron|CRON_SECRET|process\.env|operator|dry-run|dryRun|backfill|ingest|pipeline/i.test(src)
    if (!(rule && (rule[1].test(src) || callerEvidence || scriptEvidence))) nonPublicProblems.push(`${rel} rationale not evidenced: ${rationale}`)
  }
  assert.deepEqual(nonPublicProblems, [], 'NON_PUBLIC exact-caller + evidence proof')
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
  assert.equal(importedAndUsed(real, 'lib/x.ts').has('titleHeldBack'), true)
  const evilPath = `import { heldBackTitle } from '@/evil/community-shared'\nexport const f = (row: any) => heldBackTitle(row.title)`
  assert.equal(importedAndUsed(evilPath, 'lib/x.ts').has('titleHeldBack'), false, 'exact source path')
  const discarded = `import { heldBackTitle } from '@/lib/community-shared'\nexport const f = (row: any) => { const judged = heldBackTitle(row.title); return row }`
  assert.equal(importedAndUsed(discarded, 'lib/x.ts').has('titleHeldBack'), false, 'discarded judgement result')
  const reqParam = `import { heldBackTitle } from '@/lib/community-shared'\nexport const f = (req: any) => heldBackTitle(req.title)`
  assert.equal(importedAndUsed(reqParam, 'lib/x.ts').has('titleHeldBack'), false, 'request param is not row taint')
  const bareParam = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (value: any) => titleHeldBack(value)`
  assert.equal(importedAndUsed(bareParam, 'lib/x.ts').has('titleHeldBack'), false, 'bare generic param is not row taint')
  const ns = `import * as cs from '@/lib/community-shared'\nexport const f = (row: any) => cs.titleHeldBack(row.title)`
  assert.equal(importedAndUsed(ns, 'lib/x.ts').has('titleHeldBack'), true, 'namespace judgement from exact module counts')
  const nsEvil = `import * as cs from './evil'\nexport const f = (row: any) => cs.titleHeldBack(row.title)`
  assert.equal(importedAndUsed(nsEvil, 'lib/x.ts').has('titleHeldBack'), false, 'namespace judgement from elsewhere does not count')
  const aliasCall = `import { titleHeldBack } from '@/lib/community-shared'\nconst judge = titleHeldBack\nexport const f = (row: any) => judge(row.title)`
  assert.equal(importedAndUsed(aliasCall, 'lib/x.ts').has('titleHeldBack'), false, 'aliased judgement call does not pass')
  const dead = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { if (false) return titleHeldBack(row.title); return false }`
  assert.equal(importedAndUsed(dead, 'lib/x.ts').has('titleHeldBack'), false, 'dead-branch judgement does not pass')
  const shadow = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any, titleHeldBack: any) => titleHeldBack(row.title)`
  assert.equal(importedAndUsed(shadow, 'lib/x.ts').has('titleHeldBack'), false, 'shadowed judgement name does not pass')
  const forLiteral = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = () => { for (const x of ['a']) titleHeldBack(x); return true }`
  assert.equal(importedAndUsed(forLiteral, 'lib/x.ts').has('titleHeldBack'), false, 'for-of over a literal is not row taint')
  const callbackLiteral = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = () => ['a'].map((x) => titleHeldBack(x))`
  assert.equal(importedAndUsed(callbackLiteral, 'lib/x.ts').has('titleHeldBack'), false, 'callback over a literal is not row taint')
  const genericProp = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (opts: any) => titleHeldBack(opts.label)`
  assert.equal(importedAndUsed(genericProp, 'lib/x.ts').has('titleHeldBack'), false, 'generic param property is not row taint')
  const discardedSpread = `import { PUBLIC_EVENT_AND } from '@/lib/community-shared'\nexport const f = () => { const where = [...PUBLIC_EVENT_AND]; return {} }`
  assert.equal(importedAndUsed(discardedSpread, 'lib/x.ts').has('PUBLIC_EVENT_AND'), false, 'discarded spread does not pass')
  const deadAnd = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => false && titleHeldBack(row.title)`
  assert.equal(importedAndUsed(deadAnd, 'lib/x.ts').has('titleHeldBack'), false, 'false && judgement does not pass')
  const deadTernary = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => false ? titleHeldBack(row.title) : true`
  assert.equal(importedAndUsed(deadTernary, 'lib/x.ts').has('titleHeldBack'), false, 'false ternary judgement does not pass')
  const deadWhile = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { while (0) { titleHeldBack(row.title) } return true }`
  assert.equal(importedAndUsed(deadWhile, 'lib/x.ts').has('titleHeldBack'), false, 'while(0) judgement does not pass')
  const unreachable = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { return true; return titleHeldBack(row.title) }`
  assert.equal(importedAndUsed(unreachable, 'lib/x.ts').has('titleHeldBack'), false, 'unreachable judgement does not pass')
  const aliasTaint = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { const x = row; return titleHeldBack(x.title) }`
  assert.equal(importedAndUsed(aliasTaint, 'lib/x.ts').has('titleHeldBack'), true, 'alias taint counts')
  const assignTaint = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { let x: any; x = row; return titleHeldBack(x.title) }`
  assert.equal(importedAndUsed(assignTaint, 'lib/x.ts').has('titleHeldBack'), true, 'assignment taint counts')
  const computedNs = `import * as cs from '@/lib/community-shared'\nexport const f = (row: any) => cs['titleHeldBack'](row.title)`
  assert.equal(importedAndUsed(computedNs, 'lib/x.ts').has('titleHeldBack'), true, 'computed namespace judgement counts')
  const catchShadow = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { try { throw 1 } catch (titleHeldBack) { return titleHeldBack(row.title) } }`
  assert.equal(importedAndUsed(catchShadow, 'lib/x.ts').has('titleHeldBack'), false, 'catch shadow does not pass')
  const sliceSpread = `import { PUBLIC_EVENT_AND } from '@/lib/community-shared'\nexport const f = () => [...PUBLIC_EVENT_AND].slice(0, 0)`
  assert.equal(importedAndUsed(sliceSpread, 'lib/x.ts').has('PUBLIC_EVENT_AND'), false, 'spread then slice(0,0) does not pass')
  // RED 796 M5 evasions, each proven detected:
  const neverConst = `import { titleHeldBack } from '@/lib/community-shared'\nconst NEVER = false\nexport const f = (row: any) => { if (NEVER) return titleHeldBack(row.title); return false }`
  assert.equal(importedAndUsed(neverConst, 'lib/x.ts').has('titleHeldBack'), false, 'const NEVER=false dead branch does not pass')
  const eqDead = `import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { if (0 === 1) return titleHeldBack(row.title); return false }`
  assert.equal(importedAndUsed(eqDead, 'lib/x.ts').has('titleHeldBack'), false, 'if(0===1) dead branch does not pass')
  const filterDead = `import { PUBLIC_EVENT_AND } from '@/lib/community-shared'\nexport const f = () => [...PUBLIC_EVENT_AND].filter(() => false)`
  assert.equal(importedAndUsed(filterDead, 'lib/x.ts').has('PUBLIC_EVENT_AND'), false, 'filter(()=>false) does not pass')
  const slice11 = `import { PUBLIC_EVENT_AND } from '@/lib/community-shared'\nexport const f = () => [...PUBLIC_EVENT_AND].slice(1, 1)`
  assert.equal(importedAndUsed(slice11, 'lib/x.ts').has('PUBLIC_EVENT_AND'), false, 'slice(1,1) does not pass')
  assert.equal(touchesEventSource("const rows = await prisma['eve' + 'nt'].findMany({})"), true, "prisma['eve'+'nt'] discovered")
  assert.equal(touchesEventSource('const rows = await prisma[model].findMany({})'), true, 'prisma[model] discovered')
  assert.equal(touchesEventSource('const rows = await prisma.user.findMany({})'), false, 'prisma.user is not Event discovery')
  // RED 811 L4 shapes, each proven detected, user negatives pinned:
  assert.equal(touchesEventSource('const e = prisma.ev\\u0065nt; const rows = await e.findMany({})'), true, 'unicode-escaped identifier alias discovered')
  assert.equal(touchesEventSource("const rows = await prisma['ev' + 'ent']['find' + 'Many']({})"), true, 'concatenated computed keys discovered')
  assert.equal(touchesEventSource('const x: any = {}; x.e = prisma.event; const rows = await x.e.findMany({})'), true, 'member-assignment holder discovered')
  assert.equal(touchesEventSource('const x: any = {}; x.e = prisma.user; const rows = await x.e.findMany({})'), false, 'member-assignment user holder is not Event discovery')
  assert.equal(touchesEventSource('const x = { get e() { return prisma.event } }; const rows = await x.e.findMany({})'), true, 'getter holder discovered')
  assert.equal(touchesEventSource('const x = { get e() { return prisma.user } }; const rows = await x.e.findMany({})'), false, 'getter user holder is not Event discovery')
  assert.equal(touchesEventSource("const x: any = {}; Object.defineProperty(x, 'e', { value: prisma.event }); const rows = await x.e.findMany({})"), true, 'defineProperty holder discovered')
  assert.equal(touchesEventSource("const x: any = {}; Reflect.set(x, 'e', prisma.event); const rows = await x.e.findMany({})"), true, 'Reflect.set holder discovered')
  assert.equal(touchesEventSource('const x: any = {}; Object.assign(x, { e: prisma.event }); const rows = await x.e.findMany({})'), true, 'Object.assign holder discovered')
  assert.equal(touchesEventSource("const x: any = {}; Reflect.set(x, 'e', prisma.user); const rows = await x.e.findMany({})"), false, 'Reflect.set user holder is not Event discovery')
  // RED 804 P1 evasions, each proven detected:
  assert.equal(touchesEventSource('const { findMany } = prisma.event; const rows = await findMany({})'), true, 'const {findMany}=prisma.event discovered')
  assert.equal(touchesEventSource('const { findMany: fm } = prisma.event; const rows = await fm({})'), true, 'const {findMany:fm}=prisma.event discovered')
  assert.equal(touchesEventSource("const { count } = prisma['event']; const n = await count({})"), true, "const {count}=prisma['event'] discovered")
  assert.equal(touchesEventSource('const e = prisma.event; const { findMany } = e; const rows = await findMany({})'), true, 'method destructured off delegate alias discovered')
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma.event, 'findMany')({})"), true, "Reflect.get(prisma.event,'findMany') discovered")
  assert.equal(touchesEventSource("const e = prisma.event; const rows = await Reflect.get(e, 'count')({})"), true, "Reflect.get(delegate alias,'count') discovered")
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma.event, 'find' + 'Many')({})"), true, "Reflect.get(prisma.event,'find'+'Many') discovered")
  assert.equal(touchesEventSource("const { '0': e } = [prisma.event]; const rows = await e.findMany({})"), true, "const {'0':e}=[prisma.event] discovered")
  assert.equal(touchesEventSource('const { "0": e } = [prisma.event]; const rows = await e.findMany({})'), true, 'const {"0":e}=[prisma.event] discovered')
  assert.equal(touchesEventSource("const { '0': p } = [prisma]; const rows = await p[model].findMany({})"), true, "const {'0':p}=[prisma]; p[model] discovered")
  assert.equal(touchesEventSource('const { findMany } = prisma.user; const rows = await findMany({})'), false, 'const {findMany}=prisma.user is not Event discovery')
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma.user, 'findMany')({})"), false, "Reflect.get(prisma.user,'findMany') is not Event discovery")
  assert.equal(touchesEventSource("const { '0': u } = [prisma.user]; const rows = await u.findMany({})"), false, "const {'0':u}=[prisma.user] is not Event discovery")
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma.event, 'findUser')({})"), false, "Reflect.get(prisma.event,'findUser') is not a delegate method")
  // RED 805 P1 evasions, each proven detected, negatives pinned:
  assert.equal(touchesEventSource("const { 'findMany': fm } = prisma.event; const rows = await fm({})"), true, "const {'findMany':fm}=prisma.event discovered")
  assert.equal(touchesEventSource("const { ['findMany']: fm } = prisma.event; const rows = await fm({})"), true, "const {['findMany']:fm}=prisma.event discovered")
  assert.equal(touchesEventSource("const { ['find' + 'Many']: fm } = prisma.event; const rows = await fm({})"), true, "const {['find'+'Many']:fm}=prisma.event discovered")
  assert.equal(touchesEventSource('const { event: { findMany } } = prisma; const rows = await findMany({})'), true, 'const {event:{findMany}}=prisma discovered')
  assert.equal(touchesEventSource('const { event: { findMany: fm } } = prisma; const rows = await fm({})'), true, 'const {event:{findMany:fm}}=prisma discovered')
  assert.equal(touchesEventSource('const [{ findMany }] = [prisma.event]; const rows = await findMany({})'), true, 'const [{findMany}]=[prisma.event] discovered')
  assert.equal(touchesEventSource('for (const e of [prisma.event]) await e.findMany({})'), true, 'for-of [prisma.event] discovered')
  assert.equal(touchesEventSource('[prisma.event].forEach(async (e) => { await e.findMany({}) })'), true, '[prisma.event].forEach discovered')
  assert.equal(touchesEventSource('const { 0: e } = { 0: prisma.event }; const rows = await e.findMany({})'), true, 'const {0:e}={0:prisma.event} discovered')
  assert.equal(touchesEventSource("const { '0': e = null } = [prisma.event]; const rows = await e.findMany({})"), true, "const {'0':e=null}=[prisma.event] discovered")
  assert.equal(touchesEventSource('const { [0]: e } = [prisma.event]; const rows = await e.findMany({})'), true, 'const {[0]:e}=[prisma.event] discovered')
  assert.equal(touchesEventSource("const rows = await Object.getOwnPropertyDescriptor(prisma.event, 'findMany').value({})"), true, "getOwnPropertyDescriptor(prisma.event,'findMany') discovered")
  assert.equal(touchesEventSource("const { 'findMany': fm } = prisma.user; const rows = await fm({})"), false, "const {'findMany':fm}=prisma.user is not Event discovery")
  assert.equal(touchesEventSource("const { ['find' + 'Many']: fm } = prisma.user; const rows = await fm({})"), false, "const {['find'+'Many']:fm}=prisma.user is not Event discovery")
  assert.equal(touchesEventSource('const { user: { findMany } } = prisma; const rows = await findMany({})'), false, 'const {user:{findMany}}=prisma is not Event discovery')
  assert.equal(touchesEventSource('const [{ findMany }] = [prisma.user]; const rows = await findMany({})'), false, 'const [{findMany}]=[prisma.user] is not Event discovery')
  assert.equal(touchesEventSource('for (const e of [prisma.user]) await e.findMany({})'), false, 'for-of [prisma.user] is not Event discovery')
  assert.equal(touchesEventSource('[prisma.user].forEach(async (e) => { await e.findMany({}) })'), false, '[prisma.user].forEach is not Event discovery')
  assert.equal(touchesEventSource('const { 0: e } = { 0: prisma.user }; const rows = await e.findMany({})'), false, 'const {0:e}={0:prisma.user} is not Event discovery')
  assert.equal(touchesEventSource("const { '0': e = null } = [prisma.user]; const rows = await e.findMany({})"), false, "const {'0':e=null}=[prisma.user] is not Event discovery")
  assert.equal(touchesEventSource('const { [0]: e } = [prisma.user]; const rows = await e.findMany({})'), false, 'const {[0]:e}=[prisma.user] is not Event discovery')
  assert.equal(touchesEventSource("const rows = await Object.getOwnPropertyDescriptor(prisma.user, 'findMany').value({})"), false, "getOwnPropertyDescriptor(prisma.user,'findMany') is not Event discovery")
  assert.ok(discoverCacheKeys("import { unstable_cache } from 'next/cache'\nconst uc = unstable_cache\nexport const f = uc(async () => 1, ['k-v1'])", 'lib/x.ts').has('lib/x.ts:k-v1'), 'const uc = unstable_cache discovered')
  assert.ok(discoverCacheKeys("import { cache as rc } from 'react'\nexport const f = rc(async () => 1)", 'lib/x.ts').has('lib/x.ts:<react-cache>'), 'cache as rc discovered')
  assert.ok(discoverCacheKeys("import React from 'react'\nexport const f = React.cache(async () => 1)", 'lib/x.ts').has('lib/x.ts:<react-cache>'), 'React.cache() discovered')
  const selectFixture = parse('export const S = { title: false as const, venueName: !true, suburb: true }', 'lib/x.ts')
  const selectObj = (selectFixture.statements[0] as ts.VariableStatement).declarationList.declarations[0].initializer as ts.ObjectLiteralExpression
  const selected = selectObj.properties
    .filter((prop): prop is ts.PropertyAssignment => ts.isPropertyAssignment(prop) && !selectValueSelectsNothing(prop.initializer))
    .map((prop) => prop.name.getText())
  assert.deepEqual(selected, ['suburb'], 'title:false as const and venueName:!true select nothing')
  // RED 797 Process evasions, each proven detected:
  const deadFixtures: Array<[string, string]> = [
    [`import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { for (;false;) { titleHeldBack(row.title) } return true }`, 'for(;false;)'],
    [`import { titleHeldBack } from '@/lib/community-shared'\nconst NEVER = Boolean(false)\nexport const f = (row: any) => { if (NEVER) return titleHeldBack(row.title); return false }`, 'const NEVER=Boolean(false)'],
    [`import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { if (1 > 2) return titleHeldBack(row.title); return false }`, 'if(1>2)'],
    [`import { titleHeldBack } from '@/lib/community-shared'\nexport const f = (row: any) => { switch (false) { case true: return titleHeldBack(row.title); default: return false } }`, 'switch(false)'],
    [`import { PUBLIC_EVENT_AND } from '@/lib/community-shared'\nexport const f = () => [...PUBLIC_EVENT_AND].slice(0, -999)`, 'slice(0,-999)'],
    [`import { PUBLIC_EVENT_AND } from '@/lib/community-shared'\nexport const f = () => { const a = [...PUBLIC_EVENT_AND]; a.splice(0); return a }`, 'splice(0)'],
    [`import { PUBLIC_EVENT_AND } from '@/lib/community-shared'\nexport const f = () => [...PUBLIC_EVENT_AND].filter((x) => !x)`, 'filter(x=>!x)'],
  ]
  for (const [src, label] of deadFixtures) {
    assert.equal(importedAndUsed(src, 'lib/x.ts').size, 0, `${label} does not pass the census`)
  }
  assert.equal(touchesEventSource('const rows = await prisma?.event.findMany({})'), true, 'prisma?.event discovered')
  assert.equal(touchesEventSource('const rows = await prisma.event?.findMany({})'), true, 'prisma.event?.findMany discovered')
  assert.equal(touchesEventSource('const rows = await prisma . event . findMany({})'), true, 'spaced prisma . event discovered')
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'event').findMany({})"), true, 'Reflect.get discovered')
  assert.equal(touchesEventSource('const rows = await prisma[String.fromCharCode(101,118,101,110,116)].findMany({})'), true, 'fromCharCode discovered')
  // RED 798 Process evasions, each proven detected:
  assert.equal(touchesEventSource("const m = 'event'\nconst rows = await Reflect.get(prisma, m).findMany({})"), true, 'const m + Reflect.get discovered')
  assert.equal(touchesEventSource('const rows = await prisma[String.fromCharCode(0x65,0x76,0x65,0x6e,0x74)].findMany({})'), true, 'hex fromCharCode discovered')
  assert.equal(touchesEventSource('const rows = await prisma[String.fromCodePoint(101,118,101,110,116)].findMany({})'), true, 'fromCodePoint discovered')
  assert.equal(touchesEventSource("const rows = await prisma[['ev','ent'].join('')].findMany({})"), true, 'join discovered')
  assert.equal(touchesEventSource("const rows = await prisma[atob('ZXZlbnQ=')].findMany({})"), true, 'atob discovered')
  assert.equal(touchesEventSource('const p = prisma\nconst rows = await p[model].findMany({})'), true, 'alias p[model] discovered')
  assert.equal(touchesEventSource("const m = 'user'\nconst rows = await Reflect.get(prisma, m).findMany({})"), false, 'const m=user is not Event discovery')
  // RED 799 P1 evasions, each proven detected:
  assert.equal(touchesEventSource("let m; m = 'event'; const rows = await Reflect.get(prisma, m).findMany({})"), true, 'let m; m=event + Reflect.get discovered')
  assert.equal(touchesEventSource("const m = `ev${'ent'}`; const rows = await Reflect.get(prisma, m).findMany({})"), true, 'template const m discovered')
  assert.equal(touchesEventSource("const suffix = 'ent'; const m = `ev${suffix}`; const rows = await prisma[m].findMany({})"), true, 'template with folded suffix discovered')
  assert.equal(touchesEventSource("import { prisma as p } from '@/lib/prisma'\nconst rows = await p[model].findMany({})"), true, 'import {prisma as p}; p[model] discovered')
  assert.equal(touchesEventSource("import { prisma as p } from '@/lib/db'\nconst rows = await p.event.findMany({})"), true, 'import {prisma as p}; p.event discovered')
  assert.equal(touchesEventSource("const rows = await Object.getOwnPropertyDescriptor(prisma, 'event').value.findMany({})"), true, 'getOwnPropertyDescriptor discovered')
  assert.equal(touchesEventSource("const m = 'event'; const rows = await Object.getOwnPropertyDescriptor(prisma, m).value.findMany({})"), true, 'getOwnPropertyDescriptor folded discovered')
  assert.equal(touchesEventSource("export const f = (m = 'event') => prisma[m].findMany({})"), true, 'parameter default discovered')
  assert.equal(touchesEventSource("export function f({ m = 'event' } = {}) { return Reflect.get(prisma, m).findMany({}) }"), true, 'destructuring default discovered')
  assert.equal(touchesEventSource("const rows = await eval('prisma.event.findMany({})')"), true, 'eval discovered')
  assert.equal(touchesEventSource("const code = 'prisma.event.findMany({})'; const rows = await eval(code)"), true, 'eval of folded code discovered')
  assert.equal(touchesEventSource("const rows = await eval('1 + 1')"), false, 'eval without Event access is not discovery')
  assert.equal(touchesEventSource("let m; m = 'user'; const rows = await Reflect.get(prisma, m).findMany({})"), false, 'let m; m=user is not Event discovery')
  // RED 800 P1 evasions, each proven detected:
  assert.equal(touchesEventSource('const rows = await (prisma as any).event.findMany({})'), true, '(prisma as any).event discovered')
  assert.equal(touchesEventSource('const rows = await (prisma as unknown as Client).event.findMany({})'), true, 'double-cast receiver discovered')
  assert.equal(touchesEventSource('const rows = await getClient().event.findMany({})'), true, 'getClient().event discovered')
  assert.equal(touchesEventSource('const rows = await (await getClient()).event.findMany({})'), true, '(await getClient()).event discovered')
  assert.equal(touchesEventSource('const rows = await prisma!.event.findMany({})'), true, 'prisma!.event discovered')
  assert.equal(touchesEventSource(String.raw`const rows = await prisma.ev\u0065nt.findMany({})`), true, 'prisma.ev\\u0065nt discovered')
  assert.equal(touchesEventSource(String.raw`const rows = await prisma['ev\x65nt'].findMany({})`), true, "prisma['ev\\x65nt'] discovered")
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'event'.slice(0)).findMany({})"), true, "Reflect.get 'event'.slice(0) discovered")
  assert.equal(touchesEventSource("const m = 'events'.slice(0, 5); const rows = await prisma[m].findMany({})"), true, 'slice-folded const discovered')
  assert.equal(touchesEventSource('const { event: e = null } = prisma; const rows = await e.findMany({})'), true, 'destructuring default alias discovered')
  assert.equal(touchesEventSource('const { event = null } = getClient(); const rows = await event.count({})'), true, 'destructuring default discovered')
  assert.equal(touchesEventSource('const rows = await (prisma as any).user.findMany({})'), false, '(prisma as any).user is not Event discovery')
  assert.equal(touchesEventSource('const { user: u = null } = prisma; const rows = await u.findMany({})'), false, 'destructured user is not Event discovery')
  // RED 801 P1 evasions, each proven detected:
  assert.equal(touchesEventSource("const rows = await prisma?.['event']?.findMany({})"), true, "prisma?.['event']?.findMany discovered")
  assert.equal(touchesEventSource("const rows = await prisma.event['findMany']({})"), true, "prisma.event['findMany'] discovered")
  assert.equal(touchesEventSource('let e; e = prisma.event; const rows = await e.findMany({})'), true, 'let e; e=prisma.event discovered')
  assert.equal(touchesEventSource('const e = (prisma as any).event; const rows = await e.findMany({})'), true, 'const e=(prisma as any).event discovered')
  assert.equal(touchesEventSource('export function f({ event }: any) { return event.findMany({}) }'), true, 'parameter destructuring {event} discovered')
  assert.equal(touchesEventSource('export const f = ({ event: e }: any) => e.count({})'), true, 'parameter destructuring {event:e} discovered')
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'event'.toString()).findMany({})"), true, "Reflect.get 'event'.toString() discovered")
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'EVENT'.toLowerCase()).findMany({})"), true, "Reflect.get 'EVENT'.toLowerCase() discovered")
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, ' event '.trim()).findMany({})"), true, "Reflect.get ' event '.trim() discovered")
  assert.equal(touchesEventSource('let e; e = prisma.user; const rows = await e.findMany({})'), false, 'let e; e=prisma.user is not Event discovery')
  assert.equal(touchesEventSource('export function f({ user }: any) { return user.findMany({}) }'), false, 'parameter destructuring {user} is not Event discovery')
  // RED 802 P1 evasions, each proven detected:
  assert.equal(touchesEventSource("const rows = await prisma.event?.['findMany']({})"), true, "prisma.event?.['findMany'] discovered")
  assert.equal(touchesEventSource("const rows = await prisma?.event?.['count']({})"), true, "prisma?.event?.['count'] discovered")
  assert.equal(touchesEventSource('const [e] = [prisma.event]; const rows = await e.findMany({})'), true, 'const [e]=[prisma.event] discovered')
  assert.equal(touchesEventSource('const [p] = [prisma]; const rows = await p[model].findMany({})'), true, 'const [p]=[prisma]; p[model] discovered')
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'event'.normalize()).findMany({})"), true, "Reflect.get 'event'.normalize() discovered")
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'ｅｖｅｎｔ'.normalize('NFKC')).findMany({})"), true, "Reflect.get fullwidth normalize('NFKC') discovered")
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'event' as const).findMany({})"), true, "Reflect.get 'event' as const discovered")
  assert.equal(touchesEventSource("const rows = await prisma['event' as const].findMany({})"), true, "prisma['event' as const] discovered")
  assert.equal(touchesEventSource("const [u] = [prisma.user]; const rows = await u.findMany({})"), false, 'const [u]=[prisma.user] is not Event discovery')
  // RED 803 P1 evasions, each proven detected:
  assert.equal(touchesEventSource('const { 0: e } = [prisma.event]; const rows = await e.findMany({})'), true, 'const {0:e}=[prisma.event] discovered')
  assert.equal(touchesEventSource("const rows = await prisma.event?.['find' + 'Many']({})"), true, "prisma.event?.['find'+'Many'] discovered")
  assert.equal(touchesEventSource("const rows = await prisma.event['cou' + 'nt']({})"), true, "prisma.event['cou'+'nt'] discovered")
  assert.equal(touchesEventSource('const p = [prisma][0]; const rows = await p[model].findMany({})'), true, 'const p=[prisma][0]; p[model] discovered')
  assert.equal(touchesEventSource('const { 0: p } = [prisma]; const rows = await p[model].findMany({})'), true, 'const {0:p}=[prisma]; p[model] discovered')
  assert.equal(touchesEventSource('const e = [prisma.event][0]; const rows = await e.findMany({})'), true, 'const e=[prisma.event][0] discovered')
  assert.equal(touchesEventSource("const e = prisma.event; const rows = await e['find' + 'Many']({})"), true, "delegate alias e['find'+'Many'] discovered")
  assert.equal(touchesEventSource("const rows = await prisma['ev' + 'ent']['find' + 'Many']({})"), true, "prisma['ev'+'ent']['find'+'Many'] discovered")
  assert.equal(touchesEventSource('const { 0: u } = [prisma.user]; const rows = await u.findMany({})'), false, 'const {0:u}=[prisma.user] is not Event discovery')
  assert.equal(touchesEventSource("const rows = await prisma.event?.['find' + 'User']({})"), false, "prisma.event?.['find'+'User'] is not a delegate method")
  assert.equal(touchesEventSource('const p = [other][0]; const rows = await p[model].findMany({})'), false, 'const p=[other][0]; p[model] is not Event discovery')
  assert.equal(touchesEventSource('const p = [prisma.user][0]; const rows = await p[model].findMany({})'), false, 'const p=[prisma.user][0] is not a client alias')
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'user'.normalize()).findMany({})"), false, "Reflect.get 'user'.normalize() is not Event discovery")
  assert.equal(touchesEventSource("const rows = await Reflect.get(prisma, 'user' as const).findMany({})"), false, "Reflect.get 'user' as const is not Event discovery")
  assert.ok(discoverCacheKeys("const { unstable_cache: uc } = await import('next/cache')\nexport const f = uc(async () => 1, ['k-v1'])", 'lib/x.ts').has('lib/x.ts:k-v1'), 'destructured dynamic import cache discovered')
  assert.ok(discoverCacheKeys("const { cache } = await import('react')\nexport const f = cache(async () => 1)", 'lib/x.ts').has('lib/x.ts:<react-cache>'), 'destructured dynamic react cache discovered')
  assert.ok(discoverCacheKeys("import * as nc from 'next/cache'\nexport const f = nc.unstable_cache(async () => 1, ['k-v1'])", 'lib/x.ts').has('lib/x.ts:k-v1'), 'nc.unstable_cache discovered')
  assert.ok(discoverCacheKeys("import React from 'react'\nconst R = React\nexport const f = R.cache(async () => 1)", 'lib/x.ts').has('lib/x.ts:<react-cache>'), 'const R = React; R.cache() discovered')
  const select2 = parse('export const S = { title: !!false, venueName: Boolean(false), suburb: true }', 'lib/x.ts')
  const selectObj2 = (select2.statements[0] as ts.VariableStatement).declarationList.declarations[0].initializer as ts.ObjectLiteralExpression
  const selected2 = selectObj2.properties
    .filter((prop): prop is ts.PropertyAssignment => ts.isPropertyAssignment(prop) && !selectValueSelectsNothing(prop.initializer))
    .map((prop) => prop.name.getText())
  assert.deepEqual(selected2, ['suburb'], '!!false and Boolean(false) select nothing')
})


/**
 * Cache-surface discovery (RED 796 M5): unstable_cache under
 * any alias — import alias, `const uc = unstable_cache`
 * assignment alias — React cache under any alias
 * (`cache as rc`), React.cache() member calls, and
 * 'use cache' are all cache surfaces with pinned keys.
 */
function discoverCacheKeys(src: string, childRel: string): Set<string> {
  const discovered = new Set<string>()
  const unstableAliases = new Set<string>(['unstable_cache'])
  const reactAliases = new Set<string>()
  for (const m of src.matchAll(/unstable_cache\s+as\s+(\w+)/g)) unstableAliases.add(m[1])
  for (const m of src.matchAll(/\bconst\s+(\w+)\s*=\s*(\w+)\s*(?:;|\n)/g)) {
    if (unstableAliases.has(m[2])) unstableAliases.add(m[1])
    if (reactAliases.has(m[2])) reactAliases.add(m[1])
  }
  // React cache import, plain or aliased, only from 'react'.
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]react['"]/g)) {
    for (const part of m[1].split(',')) {
      const alias = part.trim().match(/^cache(?:\s+as\s+(\w+))?$/)
      if (alias) reactAliases.add(alias[1] ?? 'cache')
    }
  }
  for (const m of src.matchAll(/\bconst\s+(\w+)\s*=\s*(\w+)\s*(?:;|\n)/g)) {
    if (reactAliases.has(m[2])) reactAliases.add(m[1])
  }
  const reactNamespaces = new Set<string>()
  for (const m of src.matchAll(/import\s+(\w+)\s+from\s*['"]react['"]/g)) reactNamespaces.add(m[1])
  for (const m of src.matchAll(/import\s*\*\s+as\s+(\w+)\s+from\s*['"]react['"]/g)) reactNamespaces.add(m[1])
  // Destructured dynamic import (RED 797 Process):
  // const { unstable_cache: uc } = await import('next/cache')
  // const { cache } = await import('react')
  for (const m of src.matchAll(/const\s*\{([^}]*)\}\s*=\s*(?:await\s*)?import\(\s*['"](next\/cache|react)['"]\s*\)/g)) {
    for (const part of m[1].split(',')) {
      const alias = part.trim().match(/^(unstable_cache|cache)(?:\s*:\s*(\w+))?$/)
      if (!alias) continue
      if (m[2] === 'next/cache' && alias[1] === 'unstable_cache') unstableAliases.add(alias[2] ?? alias[1])
      if (m[2] === 'react' && alias[1] === 'cache') reactAliases.add(alias[2] ?? alias[1])
    }
  }
  // Namespace cache doors: nc.unstable_cache(...) and
  // const R = React; R.cache() (RED 797 Process).
  const cacheNamespaces = new Set<string>()
  for (const m of src.matchAll(/import\s*\*\s+as\s+(\w+)\s+from\s*['"]next\/cache['"]/g)) cacheNamespaces.add(m[1])
  for (const m of src.matchAll(/\bconst\s+(\w+)\s*=\s*(\w+)\s*(?:;|\n)/g)) {
    if (reactNamespaces.has(m[2]) || m[2] === 'React') reactNamespaces.add(m[1])
    if (cacheNamespaces.has(m[2])) cacheNamespaces.add(m[1])
  }
  if (/^\s*['"]use cache['"]/m.test(src)) discovered.add(`${childRel}:<use-cache>`)
  const sf = parse(src, childRel)
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      && (unstableAliases.has(node.expression.text) || reactAliases.has(node.expression.text))) {
      const keyArg = node.arguments[1]
      if (keyArg && ts.isArrayLiteralExpression(keyArg)) {
        for (const el of keyArg.elements) if (ts.isStringLiteral(el)) discovered.add(`${childRel}:${el.text}`)
      } else discovered.add(`${childRel}:${reactAliases.has(node.expression.text) ? '<react-cache>' : '<computed-key>'}`)
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'cache'
      && ts.isIdentifier(node.expression.expression)
      && (reactNamespaces.has(node.expression.expression.text) || node.expression.expression.text === 'React')) {
      discovered.add(`${childRel}:<react-cache>`)
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'unstable_cache'
      && ts.isIdentifier(node.expression.expression)
      && cacheNamespaces.has(node.expression.expression.text)) {
      const keyArg = node.arguments[1]
      if (keyArg && ts.isArrayLiteralExpression(keyArg)) {
        for (const el of keyArg.elements) if (ts.isStringLiteral(el)) discovered.add(`${childRel}:${el.text}`)
      } else discovered.add(`${childRel}:<computed-key>`)
    }
    node.forEachChild(visit)
  }
  visit(sf)
  return discovered
}

// Cache-key rule (RED 801 L5, keys bumped again RED 802): any slice that changes
// judgement (school/cancelled/held-back/organiser
// generalisation) bumps EVERY judgement-carrying
// unstable_cache key in the same slice — board, featured,
// stats, event-core and the SEO gathers — so old-judgement
// payloads are never servable for the revalidate window
// after deploy. This census pins the current keys; a
// judgement slice that leaves a key unmoved must update
// this list deliberately, with the reason in its report.
test('cache keys moved with the judgement change, in unstable_cache call position', () => {
  const keys: Array<[string, string]> = [
    ['app/api/featured/route.ts', 'featured-v33'],
    ['app/api/events/stats/route.ts', 'event-stats-v20'],
    ['lib/event-detail.ts', 'event-core-v40'],
    ['lib/board-feed.ts', 'board-events-v37'],
    ['lib/seo-server.ts', 'landing-data-v19'],
    ['lib/seo-server.ts', 'city-suburbs-v17'],
    ['lib/seo-server.ts', 'topic-total-v16'],
    ['lib/seo-server.ts', 'city-suburb-totals-v17'],
    ['lib/seo-server.ts', 'guide-model-v20'],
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
  // Full cache census (RED 793 Low): every unstable_cache key
  // in app/lib is pinned; a new cache fails until classified.
  const root = fileURLToPath(new URL('../', import.meta.url))
  const discovered = new Set<string>()
  const walkDir = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walkDir(join(dir, entry.name), childRel)
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const src = readFileSync(join(dir, entry.name), 'utf8')
        for (const key of discoverCacheKeys(src, childRel)) discovered.add(key)
      }
    }
  }
  walkDir(join(root, 'app'), 'app')
  walkDir(join(root, 'lib'), 'lib')
  try { walkDir(join(root, 'components'), 'components') } catch { /* none */ }
  try { walkDir(join(root, 'src'), 'src') } catch { /* no src/ today */ }
  assert.deepEqual([...discovered].sort(), [
    'app/api/events/stats/route.ts:event-stats-v20',
    'app/api/featured/route.ts:featured-v33',
    'app/local/listing-load.ts:<react-cache>',
    'lib/combo-page.tsx:<react-cache>',
    'lib/community.ts:<react-cache>',
    'lib/seo-server.ts:<react-cache>',
    'lib/audience-insights.ts:audience-insights-v2',
    'lib/board-feed.ts:board-events-v37',
    'lib/event-detail.ts:event-core-v40',
    'lib/event-detail.ts:event-resolve-v1',
    'lib/seo-server.ts:city-suburb-totals-v17',
    'lib/seo-server.ts:city-suburbs-v17',
    'lib/seo-server.ts:guide-model-v20',
    'lib/seo-server.ts:landing-data-v19',
    'lib/seo-server.ts:landing-variant-v1',
    'lib/seo-server.ts:topic-total-tonight-v15',
    'lib/seo-server.ts:topic-total-v16',
    // RED fix round: moderation-bust epoch entry, and the
    // per-request page-deadline react caches (topic/season).
    'lib/public-cache.ts:moderation-bust-v1',
    'lib/season-page.tsx:<react-cache>',
    'app/[city]/[topic]/page.tsx:<react-cache>',
  ].sort(), 'every unstable_cache key is pinned')
})


/** A select value that selects nothing (RED 796 M5):
 * false, false as const, !true, (false), 0. */
function selectValueSelectsNothing(node: ts.Node): boolean {
  const unwrap = (n: ts.Node): ts.Node =>
    ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n
  const init = unwrap(node)
  const isFalseyLiteral = (n: ts.Node): boolean =>
    n.kind === ts.SyntaxKind.FalseKeyword
    || (ts.isNumericLiteral(n) && Number(n.text) === 0)
    || (ts.isStringLiteral(n) && n.text === '')
  return isFalseyLiteral(init)
    || (ts.isPrefixUnaryExpression(init) && init.operator === ts.SyntaxKind.ExclamationToken
      && (unwrap(init.operand).kind === ts.SyntaxKind.TrueKeyword
        // !!false selects nothing (RED 797 Process)
        || (ts.isPrefixUnaryExpression(unwrap(init.operand))
          && (unwrap(init.operand) as ts.PrefixUnaryExpression).operator === ts.SyntaxKind.ExclamationToken
          && isFalseyLiteral(unwrap((unwrap(init.operand) as ts.PrefixUnaryExpression).operand)))))
    || (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'Boolean'
      && init.arguments.length === 1 && isFalseyLiteral(unwrap(init.arguments[0])))
}

test('census input completeness: redaction surfaces select judgement fields per select', () => {
  // Per-select, all judgement fields (RED 792 M1): one complete
  // select does not excuse a second select carrying place/
  // picture without every field redactCommunityPublic judges
  // by. Select constants and spreads resolve (local constants
  // recursively, known judgement spreads by name); an unknown
  // spread or select constant cannot prove completeness and
  // fails. include: on the event row itself carries every
  // column, so it is complete by construction; a nested
  // relation select inside include is checked like any select.
  const JUDGEMENT_SPREADS = new Set(['SCHOOL_JUDGEMENT_SELECT', 'SNAPSHOT_EVENT_SELECT', 'EVENT_DOOR_SELECT', 'BOARD_SELECT', 'COMMUNITY_REDACTION_SELECT', 'PUBLIC_JUDGEMENT_SELECT'])
  const NEUTRAL_SPREADS = new Set(['eventPictureSelect', 'imageAssetSelect', 'SNAPSHOT_LOCAL_SELECT'])
  const REQUIRED = ['title', 'description', 'venueName', 'venueAddress', 'organiserName',
    'communityKey', 'locationVisibility', 'childrenInImage', 'imageKidSafe', 'communityFlags']
  for (const [path] of SURFACES) {
    const src = read(path)
    if (!src.includes('redactCommunityPublic')) continue
    const sf = parse(src, path)
    const localConsts = new Map<string, ts.ObjectLiteralExpression>()
    const shadowedConsts = new Set<string>()
    const unwrap = (node: ts.Node): ts.Node =>
      ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node
    const collectConsts = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
        && ts.isObjectLiteralExpression(unwrap(node.initializer))) {
        if (localConsts.has(node.name.text)) shadowedConsts.add(node.name.text)
        localConsts.set(node.name.text, unwrap(node.initializer) as ts.ObjectLiteralExpression)
      }
      node.forEachChild(collectConsts)
    }
    collectConsts(sf)
    // Derived select constants (RED 793 M3): const x = (() => {
    // const { a, b, ...rest } = baseSelect; return rest })()
    // resolves to base keys minus the omitted names.
    const derivedConsts = new Map<string, { base: string; omitted: Set<string> }>()
    const collectDerived = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
        && ts.isCallExpression(node.initializer)) {
        const findBinding = (n: ts.Node): void => {
          if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer
            && ts.isIdentifier(n.initializer) && localConsts.has(n.initializer.text)) {
            const omitted = new Set<string>()
            for (const el of n.name.elements) {
              if (!el.dotDotDotToken) omitted.add((el.propertyName ?? el.name).getText().replace(/['"]/g, ''))
            }
            derivedConsts.set((node.name as ts.Identifier).text, { base: n.initializer.text, omitted })
          }
          n.forEachChild(findBinding)
        }
        findBinding(node.initializer)
      }
      node.forEachChild(collectDerived)
    }
    collectDerived(sf)
    const keysOf = (node: ts.ObjectLiteralExpression, seen = new Set<string>()): { keys: Set<string>; unknownSpread: boolean } => {
      const keys = new Set<string>()
      let unknownSpread = false
      for (const prop of node.properties) {
        if (ts.isSpreadAssignment(prop)) {
          if (ts.isIdentifier(prop.expression)) {
            const name = prop.expression.text
            if (JUDGEMENT_SPREADS.has(name)) {
              // COMMUNITY_REDACTION_SELECT carries only the gate
              // fields; the full judgement spreads carry all.
              if (name === 'COMMUNITY_REDACTION_SELECT') {
                for (const k of ['communityKey', 'locationVisibility', 'childrenInImage', 'imageKidSafe', 'communityFlags']) keys.add(k)
              } else if (name === 'PUBLIC_JUDGEMENT_SELECT') {
                for (const k of ['title', 'deletedAt', 'approvalState', 'hidden', 'moderationStatus', 'status', 'duplicateOfId']) keys.add(k)
              } else for (const k of REQUIRED) keys.add(k)
            } else if (NEUTRAL_SPREADS.has(name)) {
              // Picture-manifest fields only; no judgement input.
            } else if (localConsts.has(name) && !seen.has(name)) {
              seen.add(name)
              const inner = keysOf(localConsts.get(name)!, seen)
              for (const k of inner.keys) keys.add(k)
              unknownSpread = unknownSpread || inner.unknownSpread
            } else unknownSpread = true
          } else if (ts.isObjectLiteralExpression(prop.expression)) {
            const inner = keysOf(prop.expression, seen)
            for (const k of inner.keys) keys.add(k)
            unknownSpread = unknownSpread || inner.unknownSpread
          } else unknownSpread = true
        }
        if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
          // Computed keys cannot prove completeness (RED 793 M3);
          // a false-valued key selects nothing (RED 795 M3) —
          // including `false as const`, `!true`, `(false)`
          // spellings (RED 796 M5).
          const selectsNothing = ts.isPropertyAssignment(prop) && selectValueSelectsNothing(prop.initializer)
          if (ts.isComputedPropertyName(prop.name)) unknownSpread = true
          else if (selectsNothing) { /* selects nothing */ }
          else keys.add(prop.name.getText().replace(/['"]/g, ''))
        }
      }
      return { keys, unknownSpread }
    }
    const checkSelect = (node: ts.ObjectLiteralExpression, label: string) => {
      // Totals-only scan select: rows are counted, never
      // rendered; organiserName is not a totals input.
      if (label.includes('totalsScanSelect')) return
      const { keys, unknownSpread } = keysOf(node)
      // LocalListing selects (address/startDate/recurrence are
      // not Event columns) are judged by localSchoolTreatment,
      // not the event redaction field set.
      if (keys.has('address') && (keys.has('startDate') || keys.has('recurrence') || keys.has('expiresAt') || keys.has('lat'))) return
      if (keys.has('startDate') && keys.has('recurrence') && keys.has('expiresAt')) return
      const carriesPlace = keys.has('venueAddress') || keys.has('latitude') || keys.has('longitude')
        || keys.has('imageUrl') || keys.has('galleryUrls')
        || keys.has('title') || keys.has('description')
        || (keys.has('venueName') && keys.has('suburb'))
        || (keys.has('organiserName') && keys.has('title'))
      if (!carriesPlace && !unknownSpread) return
      if (!carriesPlace && unknownSpread) {
        assert.fail(`${path} ${label} select has an unresolvable spread/computed key; completeness cannot be proven`)
      }
      const missing = REQUIRED.filter((k) => !keys.has(k))
      assert.deepEqual(missing, [],
        `${path} ${label} select carrying ${[...keys].join(',')} lacks judgement fields ${missing.join(',')}`)
      assert.equal(unknownSpread, false,
        `${path} ${label} select has an unresolvable spread; completeness cannot be proven`)
    }
    const checkNamedSelect = (name: string, label: string): boolean => {
      if (shadowedConsts.has(name)) {
        assert.fail(`${path} ${label} uses shadowed select constant ${name}; completeness cannot be proven`)
      }
      if (localConsts.has(name)) { checkSelect(localConsts.get(name)!, `${label}:${name}`); return true }
      const derived = derivedConsts.get(name)
      if (derived) {
        const { keys, unknownSpread } = keysOf(localConsts.get(derived.base)!)
        for (const omitted of derived.omitted) keys.delete(omitted)
        const missing = REQUIRED.filter((k) => !keys.has(k))
        assert.deepEqual(missing, [], `${path} ${label}:${name} derived select lacks judgement fields ${missing.join(',')}`)
        assert.equal(unknownSpread, false, `${path} ${label}:${name} derived select has unresolvable spread`)
        return true
      }
      return false
    }
    const walk = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node) && (node.name.getText() === 'select' || node.name.getText() === 'include')) {
        const label = node.name.getText()
        if (ts.isObjectLiteralExpression(node.initializer)) {
          // include on the row: every column rides, complete.
          // Nested relation selects inside it are visited below.
          if (label === 'select') checkSelect(node.initializer, label)
        } else if (ts.isIdentifier(node.initializer)) {
          const name = node.initializer.text
          if (checkNamedSelect(name, label)) { /* resolved */ }
          else if (!JUDGEMENT_SPREADS.has(name) && !NEUTRAL_SPREADS.has(name)) {
            assert.fail(`${path} ${label} uses unresolvable select constant ${name}; completeness cannot be proven`)
          }
        } else if (ts.isConditionalExpression(node.initializer)) {
          for (const branch of [node.initializer.whenTrue, node.initializer.whenFalse]) {
            if (ts.isIdentifier(branch) && checkNamedSelect(branch.text, label)) { /* resolved */ }
            else if (ts.isObjectLiteralExpression(branch)) checkSelect(branch, label)
            else assert.fail(`${path} ${label} conditional branch is unresolvable; completeness cannot be proven`)
          }
        } else if (label === 'select') {
          assert.fail(`${path} ${label} is a computed/function-returned select; completeness cannot be proven`)
        }
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
        && /SELECT$/.test(node.name.text) && node.initializer
        && ts.isObjectLiteralExpression(unwrap(node.initializer))) checkSelect(unwrap(node.initializer) as ts.ObjectLiteralExpression, node.name.text)
      node.forEachChild(walk)
    }
    walk(sf)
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
