import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * OPTIONS census (RED #786 Low, structural since RED #787 M5):
 * the framework's default OPTIONS answer carries a public cache
 * header. Every account, sensitive, write or side-effect door
 * therefore exports an explicit OPTIONS whose constructed
 * response is 405, whose Allow names exactly the exported
 * real methods (405 stub exports excluded; HEAD included
 * wherever GET is exported — the
 * framework serves HEAD from GET), and whose cache-control is
 * no-store. The only doors left to the framework default are the
 * declared public reads below: GET-only, no account state, no
 * side effect in the handler, with the rationale recorded.
 * A GET that writes (click/visit/impression counters) is not a
 * public read however public its payload is.
 */
const DECLARED_PUBLIC_READ = new Map<string, string>([
  ['app/api/edge-city/route.ts', 'city name from edge headers; no state, no write'],
  ['app/api/events/stats/route.ts', 'public aggregate counts; cached read only'],
  ['app/api/health/route.ts', 'status word from a SELECT 1 probe; no write'],
  ['app/api/nl/img/route.ts', 'public email/share image bytes; render only, no row write'],
  ['app/api/search/route.ts', 'public search slice; read-only loader'],
  ['app/sitemap.xml/route.ts', 'public sitemap index; read only'],
  ['app/sitemaps/events/[page]/route.ts', 'public event sitemap; read only'],
  ['app/sitemaps/guides.xml/route.ts', 'public guide sitemap; read only'],
])

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']

/**
 * Route registry (RED #788 M3): every route file is listed, so a
 * new door fails this census until it is classified here and
 * given its OPTIONS treatment — discovery, not a count pin.
 */
const ROUTE_REGISTRY = new Set<string>([
  'app/admin/digest/preview/route.ts',
  'app/api/[[...slug]]/route.ts',
  'app/api/admin/community/route.ts',
  'app/api/admin/digest/route.ts',
  'app/api/admin/emails/preview/route.ts',
  'app/api/admin/emails/test/route.ts',
  'app/api/admin/images/route.ts',
  'app/api/admin/intel/route.ts',
  'app/api/admin/local/route.ts',
  'app/api/admin/metrics/spend/route.ts',
  'app/api/admin/newsletter/route.ts',
  'app/api/admin/ops/route.ts',
  'app/api/admin/partners/route.ts',
  'app/api/admin/promotions/route.ts',
  'app/api/admin/ticketmaster-event/route.ts',
  'app/api/admin/trust/route.ts',
  'app/api/admin/venues/route.ts',
  'app/api/ai-search/route.ts',
  'app/api/alerts/client-error/route.ts',
  'app/api/analytics/discovery-click/route.ts',
  'app/api/analytics/search-click/route.ts',
  'app/api/analytics/search/route.ts',
  'app/api/analytics/visit/route.ts',
  'app/api/app/v1/auth/apple/route.ts',
  'app/api/app/v1/auth/forgot-password/route.ts',
  'app/api/app/v1/auth/google/route.ts',
  'app/api/app/v1/auth/login/route.ts',
  'app/api/app/v1/auth/logout/route.ts',
  'app/api/app/v1/auth/refresh/route.ts',
  'app/api/app/v1/auth/register/route.ts',
  'app/api/app/v1/auth/reset-password/route.ts',
  'app/api/app/v1/auth/verify-email/route.ts',
  'app/api/app/v1/events/[id]/reactions/route.ts',
  'app/api/app/v1/me/birth-year/route.ts',
  'app/api/app/v1/me/close/route.ts',
  'app/api/app/v1/me/collections/route.ts',
  'app/api/app/v1/me/following/route.ts',
  'app/api/app/v1/me/itinerary/route.ts',
  'app/api/app/v1/me/password/route.ts',
  'app/api/app/v1/me/profile/route.ts',
  'app/api/app/v1/me/route.ts',
  'app/api/app/v1/me/saved/route.ts',
  'app/api/app/v1/me/verify-email/route.ts',
  'app/api/app/v1/promoter/events/route.ts',
  'app/api/app/v1/promoters/[id]/follow/route.ts',
  'app/api/app/v1/promoters/[id]/route.ts',
  'app/api/app/v1/venues/[id]/follow/route.ts',
  'app/api/app/v1/venues/[id]/route.ts',
  'app/api/auth/[...nextauth]/route.ts',
  'app/api/auth/forgot-password/route.ts',
  'app/api/auth/login/route.ts',
  'app/api/auth/reset-password/route.ts',
  'app/api/auth/verify-email/route.ts',
  'app/api/community/claim/route.ts',
  'app/api/community/manage/route.ts',
  'app/api/community/manage/session/route.ts',
  'app/api/community/route.ts',
  'app/api/community/templates/route.ts',
  'app/api/community/verify/route.ts',
  'app/api/contact/route.ts',
  'app/api/collections/judge/route.ts',
  'app/api/cron/backfill-display/apply/route.ts',
  'app/api/cron/backfill-display/route.ts',
  'app/api/cron/digest/route.ts',
  'app/api/cron/intel/route.ts',
  'app/api/cron/linked-fill/route.ts',
  'app/api/cron/ops-digest/route.ts',
  'app/api/cron/ops-resolve/route.ts',
  'app/api/cron/owner-alerts/route.ts',
  'app/api/cron/price-enrich/route.ts',
  'app/api/cron/promoter-reports/route.ts',
  'app/api/cron/quality/route.ts',
  'app/api/cron/refresh/[chunk]/route.ts',
  'app/api/cron/refresh/route.ts',
  'app/api/cron/sponsorships/route.ts',
  'app/api/cron/synthetic/route.ts',
  'app/api/cron/trial-reminders/route.ts',
  'app/api/cron/venue-monthly/route.ts',
  'app/api/cron/watchlist/route.ts',
  'app/api/digest/confirm/route.ts',
  'app/api/digest/subscribe/route.ts',
  'app/api/edge-city/route.ts',
  'app/api/events/[id]/attend/route.ts',
  'app/api/events/[id]/claim/route.ts',
  'app/api/events/[id]/click/route.ts',
  'app/api/events/[id]/overrides/route.ts',
  'app/api/events/[id]/performance/route.ts',
  'app/api/events/[id]/reactions/route.ts',
  'app/api/events/[id]/report/route.ts',
  'app/api/events/[id]/route.ts',
  'app/api/events/[id]/signal/route.ts',
  'app/api/events/route.ts',
  'app/api/events/stats/route.ts',
  'app/api/featured/route.ts',
  'app/api/friends/route.ts',
  'app/api/health/route.ts',
  'app/api/itinerary/locate/route.ts',
  'app/api/landing/hit/route.ts',
  'app/api/legal/accept/route.ts',
  'app/api/legal/status/route.ts',
  'app/api/local-ads/[id]/go/route.ts',
  'app/api/local-ads/[id]/route.ts',
  'app/api/local-ads/checkout/route.ts',
  'app/api/local-ads/itinerary/route.ts',
  'app/api/local-ads/mine/route.ts',
  'app/api/local-ads/route.ts',
  'app/api/local/[id]/report/route.ts',
  'app/api/local/[id]/route.ts',
  'app/api/local/extract/route.ts',
  'app/api/local/image/route.ts',
  'app/api/local/route.ts',
  'app/api/me/calendar/route.ts',
  'app/api/me/close/route.ts',
  'app/api/me/collections/route.ts',
  'app/api/me/digest-preview/route.ts',
  'app/api/me/export/route.ts',
  'app/api/me/follows/route.ts',
  'app/api/me/google/clear/route.ts',
  'app/api/me/google/route.ts',
  'app/api/me/home/route.ts',
  'app/api/me/itinerary/route.ts',
  'app/api/me/password/route.ts',
  'app/api/me/profile-gate/route.ts',
  'app/api/me/route.ts',
  'app/api/me/saved/route.ts',
  'app/api/me/verify-banner/route.ts',
  'app/api/me/watchlist-preview/route.ts',
  'app/api/nl/c/route.ts',
  'app/api/nl/img/route.ts',
  'app/api/nl/o/route.ts',
  'app/api/nl/unsubscribe/route.ts',
  'app/api/ops/digest/route.ts',
  'app/api/ops/summary/route.ts',
  'app/api/outings/route.ts',
  'app/api/owner/ideas/approve/route.ts',
  'app/api/partners/events/route.ts',
  'app/api/partners/export/route.ts',
  'app/api/partners/overview/route.ts',
  'app/api/promoter/campaigns/export/route.ts',
  'app/api/promoter/campaigns/route.ts',
  'app/api/promoter/claim/route.ts',
  'app/api/promoter/events/[id]/route.ts',
  'app/api/promoter/events/export/route.ts',
  'app/api/promoter/events/image/route.ts',
  'app/api/promoter/events/route.ts',
  'app/api/promoter/insights/route.ts',
  'app/api/promoter/intel/route.ts',
  'app/api/promoter/pro/cancel/route.ts',
  'app/api/promoter/promotions/end/route.ts',
  'app/api/promoter/reach/export/route.ts',
  'app/api/promoter/reach/route.ts',
  'app/api/promoter/report/route.ts',
  'app/api/promoter/report/unsubscribe/route.ts',
  'app/api/promoter/share-links/route.ts',
  'app/api/promoter/subscription/route.ts',
  'app/api/promoters/[id]/follow/route.ts',
  'app/api/promoters/route.ts',
  'app/api/promotions/checkout/route.ts',
  'app/api/reach/route.ts',
  'app/api/refresh-events/route.ts',
  'app/api/search/route.ts',
  'app/api/signup/route.ts',
  'app/api/sponsorships/catalog/route.ts',
  'app/api/sponsorships/checkout/route.ts',
  'app/api/sponsorships/confirm/route.ts',
  'app/api/sponsorships/quote/route.ts',
  'app/api/suggestions/route.ts',
  'app/api/together/[token]/items/route.ts',
  'app/api/together/[token]/route.ts',
  'app/api/together/[token]/stops/route.ts',
  'app/api/together/[token]/vote/route.ts',
  'app/api/together/route.ts',
  'app/api/venues/[id]/analytics/route.ts',
  'app/api/venues/[id]/claim/route.ts',
  'app/api/venues/[id]/corrections/route.ts',
  'app/api/venues/[id]/events/route.ts',
  'app/api/venues/[id]/nearby/route.ts',
  'app/api/venues/[id]/promote/route.ts',
  'app/api/venues/[id]/reach/export/route.ts',
  'app/api/venues/[id]/reach/route.ts',
  'app/api/venues/[id]/reports/route.ts',
  'app/api/venues/[id]/route.ts',
  'app/api/venues/[id]/signal/route.ts',
  'app/api/venues/[id]/spotlight/route.ts',
  'app/api/venues/[id]/team/route.ts',
  'app/api/venues/[id]/verify/route.ts',
  'app/api/venues/report/route.ts',
  'app/api/venues/report/unsubscribe/route.ts',
  'app/api/venues/verify/route.ts',
  'app/api/webhooks/resend/route.ts',
  'app/api/webhooks/stripe/route.ts',
  'app/email/preview/report/route.ts',
  'app/email/preview/route.ts',
  'app/s/[code]/route.ts',
  'app/sitemap.xml/route.ts',
  'app/sitemaps/events/[page]/route.ts',
  'app/sitemaps/guides.xml/route.ts',
])
const WRITE_CALLS = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany', 'executeRaw', 'queryRawUnsafe', '$executeRaw', '$executeRawUnsafe', '$queryRawUnsafe'])

/** Constant-condition dead branch (RED #789 M-A): if(false), if(true) else, while(false), !true, 0. */
function constantTruth(node: ts.Node, constants = new Map<string, ts.Node>(), seen = new Set<string>()): boolean | null {
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (ts.isNumericLiteral(node)) return Number(node.text) !== 0
  if (ts.isStringLiteral(node)) return node.text.length > 0
  if (ts.isIdentifier(node) && constants.has(node.text)) {
    if (seen.has(node.text)) return null // constant cycle A=B,B=A (RED 791 M1)
    seen.add(node.text)
    return constantTruth(constants.get(node.text)!, constants, seen)
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = constantTruth(node.operand, constants, seen)
    return inner === null ? null : !inner
  }
  if (ts.isParenthesizedExpression(node)) return constantTruth(node.expression, constants, seen)
  return null
}
function localConstants(sf: ts.SourceFile): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>()
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue
    if (!(stmt.declarationList.flags & ts.NodeFlags.Const)) continue
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) out.set(decl.name.text, decl.initializer)
    }
  }
  return out
}

function parse(src: string, path: string): ts.SourceFile {
  return ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

function exportedMethods(sf: ts.SourceFile): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>()
  // Local declarations and imported names, so a local
  // `export { h as OPTIONS }` resolves to h (provable) while an
  // imported handler re-exported under a method name stays
  // unprovable (RED 793 M3).
  const locals = new Map<string, ts.Node>()
  const importedNames = new Set<string>()
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) locals.set(stmt.name.text, stmt)
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) locals.set(decl.name.text, decl)
      }
    }
    if (ts.isImportDeclaration(stmt)) {
      const bindings = stmt.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) importedNames.add(el.name.text)
      if (bindings && ts.isNamespaceImport(bindings)) importedNames.add(bindings.name.text)
      if (stmt.importClause?.name) importedNames.add(stmt.importClause.name.text)
    }
  }
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        if (!METHODS.includes(el.name.text)) continue
        if (stmt.moduleSpecifier) { out.set(el.name.text, stmt); continue }
        const localName = (el.propertyName ?? el.name).text
        const local = locals.get(localName)
        out.set(el.name.text, local && !importedNames.has(localName) ? local : stmt)
      }
      continue
    }
    if (ts.isExportDeclaration(stmt) && !stmt.exportClause) { out.set('__reexport_all__', stmt); continue }
    const exported = ts.canHaveModifiers(stmt) && ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    if (!exported) continue
    if (ts.isFunctionDeclaration(stmt) && stmt.name && METHODS.includes(stmt.name.text)) {
      out.set(stmt.name.text, stmt)
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && METHODS.includes(decl.name.text)) out.set(decl.name.text, decl)
        if (ts.isObjectBindingPattern(decl.name)) {
          for (const el of decl.name.elements) {
            if (ts.isIdentifier(el.name) && METHODS.includes(el.name.text)) out.set(el.name.text, decl)
          }
        }
      }
    }
  }
  return out
}

function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node)
  node.forEachChild((child) => walk(child, visit))
}

/**
 * Facts about the response an OPTIONS handler constructs, from
 * reachable return statements only (RED #788 M3): a 405/Allow/
 * no-store triple in a dead branch (if (false), after a return)
 * does not pass, and the three facts must co-occur in one
 * constructed response (or one local helper it returns).
 */
function optionsFacts(sf: ts.SourceFile, handler: ts.Node) {
  const constants = localConstants(sf)
  const helpers = new Map<string, ts.Node>()
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) helpers.set(stmt.name.text, stmt)
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) helpers.set(decl.name.text, decl.initializer)
      }
    }
  }
  const returns: ts.ReturnStatement[] = []
  const collectReturns = (node: ts.Node, root: ts.Node) => {
    if (node !== root && (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node))) return
    if (ts.isIfStatement(node)) {
      const truth = constantTruth(node.expression, constants)
      if (truth === false) { if (node.elseStatement) collectReturns(node.elseStatement, root); return }
      if (truth === true) { collectReturns(node.thenStatement, root); return }
    }
    if (ts.isWhileStatement(node) && constantTruth(node.expression, constants) === false) return
    if (ts.isDoStatement(node)) { collectReturns(node.statement, root); return }
    if (ts.isBlock(node)) {
      for (const stmt of node.statements) {
        collectReturns(stmt, root)
        if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) break // unreachable after return/throw
      }
      return
    }
    if (ts.isReturnStatement(node)) returns.push(node)
    node.forEachChild((child) => collectReturns(child, root))
  }
  const resolvedHandler = ts.isVariableDeclaration(handler) && handler.initializer
    && ts.isIdentifier(handler.initializer) && helpers.has(handler.initializer.text)
    ? helpers.get(handler.initializer.text)!
    : handler
  collectReturns(resolvedHandler, resolvedHandler)
  // Arrow handler with expression body: treat as one return.
  const expressions: ts.Node[] = returns.map((r) => r.expression).filter((e): e is ts.Expression => !!e)
  if (!expressions.length && ts.isVariableDeclaration(handler) && handler.initializer
    && (ts.isArrowFunction(handler.initializer) || ts.isFunctionExpression(handler.initializer))
    && !ts.isBlock(handler.initializer.body)) {
    expressions.push(handler.initializer.body)
  }
  if (!expressions.length && (ts.isArrowFunction(resolvedHandler) || ts.isFunctionExpression(resolvedHandler))
    && !ts.isBlock(resolvedHandler.body)) {
    expressions.push(resolvedHandler.body)
  }
  const handlerLocals = new Map<string, ts.Node>()
  walk(resolvedHandler, (child) => {
    if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name) && child.initializer) {
      handlerLocals.set(child.name.text, child.initializer)
    }
  })
  const factsFor = (expr: ts.Node, depth: number): { status405: boolean; allow: string | null; noStore: boolean } => {
    const facts = { status405: false, allow: null as string | null, noStore: false }
    if (depth > 3) return facts
    const stringValue = (node: ts.Node, seen = new Set<string>()): string | null => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
      // A handler-local declaration shadows the module constant
      // (RED 793 M3): its literal wins, a non-literal shadow is
      // unprovable rather than borrowing the outer value.
      if (ts.isIdentifier(node) && handlerLocals.has(node.text)) {
        const local = handlerLocals.get(node.text)!
        return ts.isStringLiteral(local) || ts.isNoSubstitutionTemplateLiteral(local) ? local.text : null
      }
      if (ts.isIdentifier(node) && constants.has(node.text)) {
        if (seen.has(node.text)) return null
        seen.add(node.text)
        return stringValue(constants.get(node.text)!, seen)
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const a = stringValue(node.left); const b = stringValue(node.right)
        return a != null && b != null ? a + b : null
      }
      if (ts.isTemplateExpression(node)) {
        let out = node.head.text
        for (const span of node.templateSpans) {
          const v = stringValue(span.expression)
          if (v == null) return null
          out += v + span.literal.text
        }
        return out
      }
      return null
    }
    const numberValue = (node: ts.Node, seen = new Set<string>()): string | null => {
      if (ts.isNumericLiteral(node)) return node.text
      if (ts.isIdentifier(node) && constants.has(node.text)) {
        if (seen.has(node.text)) return null
        seen.add(node.text)
        return numberValue(constants.get(node.text)!, seen)
      }
      return null
    }
    walk(expr, (child) => {
      if (ts.isPropertyAssignment(child)) {
        const name = child.name.getText().replace(/['"]/g, '')
        const init = child.initializer
        if (name === 'status' && numberValue(init) === '405') facts.status405 = true
        if (name.toLowerCase() === 'allow') facts.allow = stringValue(init) ?? facts.allow
        if (name.toLowerCase() === 'cache-control' && (stringValue(init) ?? '').includes('no-store')) facts.noStore = true
      }
      if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression)
        && (child.expression.name.text === 'set' || child.expression.name.text === 'append')
        && child.arguments.length >= 2) {
        const key = stringValue(child.arguments[0])?.toLowerCase()
        const value = stringValue(child.arguments[1])
        if (key === 'allow' && value) facts.allow = value
        if (key === 'cache-control' && value?.includes('no-store')) facts.noStore = true
      }
      if (ts.isIdentifier(child) && constants.has(child.text) && depth < 3) {
        const inner = factsFor(constants.get(child.text)!, depth + 1)
        facts.status405 = facts.status405 || inner.status405
        facts.allow = facts.allow ?? inner.allow
        facts.noStore = facts.noStore || inner.noStore
      }
      if (ts.isIdentifier(child) && (child.text === 'NO_STORE' || child.text === 'PRIVATE_NO_STORE')) facts.noStore = true
      if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)) {
        const helper = helpers.get(child.expression.text)
        if (helper) {
          const inner = factsFor(helper, depth + 1)
          facts.status405 = facts.status405 || inner.status405
          facts.allow = facts.allow ?? inner.allow
          facts.noStore = facts.noStore || inner.noStore
        }
      }
    })
    return facts
  }
  // Every reachable return carries the triple (RED #789 M-A):
  // one good branch does not excuse a reachable 200/public one.
  if (expressions.length && expressions.every((expr) => {
    const facts = factsFor(expr, 0)
    return facts.status405 && facts.allow && facts.noStore
  })) return factsFor(expressions[0], 0)
  // No single return carries the triple: report the best partial
  // so the assertion messages name what is missing.
  return expressions.map((expr) => factsFor(expr, 0))[0] ?? { status405: false, allow: null, noStore: false }
}

/**
 * A 405 stub export (every return constructs status 405) exists so
 * the framework never answers that method itself; it is not a real
 * method and Allow must not name it.
 */
function isStub(handler: ts.Node): boolean {
  if (!ts.isFunctionDeclaration(handler) || !handler.body) return false
  const returns: ts.ReturnStatement[] = []
  const visit = (node: ts.Node) => {
    if (node !== handler && (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node))) return
    if (ts.isIfStatement(node)) {
      const truth = constantTruth(node.expression)
      if (truth === false) { if (node.elseStatement) visit(node.elseStatement); return }
      if (truth === true) { visit(node.thenStatement); return }
    }
    if (ts.isWhileStatement(node) && constantTruth(node.expression) === false) return
    if (ts.isDoStatement(node)) { visit(node.statement); return }
    if (ts.isBlock(node)) {
      for (const stmt of node.statements) {
        visit(stmt)
        if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) break
      }
      return
    }
    if (ts.isReturnStatement(node)) returns.push(node)
    node.forEachChild(visit)
  }
  visit(handler)
  if (returns.length === 0) return false
  return returns.every((ret) => {
    let has405 = false
    if (ret.expression) walk(ret.expression, (node) => {
      if (ts.isPropertyAssignment(node) && node.name.getText().replace(/['"]/g, '') === 'status'
        && ts.isNumericLiteral(node.initializer) && node.initializer.text === '405') has405 = true
    })
    return has405
  })
}

function sideEffects(sf: ts.SourceFile, handler: ts.Node): string[] {
  const helpers = new Map<string, ts.Node>()
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) helpers.set(stmt.name.text, stmt)
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) helpers.set(decl.name.text, decl.initializer)
      }
    }
  }
  const found: string[] = []
  const seen = new Set<ts.Node>()
  const scan = (node: ts.Node) => {
    if (seen.has(node)) return
    seen.add(node)
    walk(node, (child) => {
      if (ts.isTaggedTemplateExpression(child)) {
        const tag = child.tag
        const name = ts.isPropertyAccessExpression(tag) ? tag.name.text : ts.isIdentifier(tag) ? tag.text : ''
        if (WRITE_CALLS.has(name) || name.includes('executeRaw')) found.push(name)
      }
      if (!ts.isCallExpression(child)) return
      const expr = child.expression
      if (expr.kind === ts.SyntaxKind.ImportKeyword) found.push('dynamic-import')
      if (ts.isPropertyAccessExpression(expr) && WRITE_CALLS.has(expr.name.text)) found.push(expr.name.text)
      if (ts.isPropertyAccessExpression(expr) && /^(record|bump|queue|send|fetch|headers|cookies)$/.test(expr.name.text)) found.push(expr.name.text)
      if (ts.isIdentifier(expr)) {
        if (/^(record|bump|queue|send)/.test(expr.text)) found.push(expr.text)
        if (expr.text === 'fetch' || expr.text === 'cookies' || expr.text === 'headers') found.push(expr.text)
        if (expr.text === 'unstable_cache') {
          for (const arg of child.arguments) scan(arg)
        }
        const helper = helpers.get(expr.text)
        if (helper && helper !== node) scan(helper)
      }
    })
  }
  scan(handler)
  return found
}

test('every route door: explicit OPTIONS Allow/status/no-store, or a declared GET-only public read', () => {
  const appRoot = fileURLToPath(new URL('../app/', import.meta.url))
  const routes: string[] = []
  const walkDir = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walkDir(join(dir, entry.name), childRel)
      // Route handler extensions Next serves (RED 791 M1): a
      // route.tsx/.js/.mjs door is a door, registry or not.
      else if (/^route\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/.test(entry.name)) routes.push(`app/${childRel}`)
    }
  }
  walkDir(appRoot, '')
  assert.deepEqual(new Set(routes), ROUTE_REGISTRY, 'every route file is registered/classified (new doors fail until classified)')
  let explicit = 0
  for (const rel of routes) {
    const src = readFileSync(join(appRoot, rel.slice('app/'.length)), 'utf8')
    const sf = parse(src, rel)
    const methods = exportedMethods(sf)
    assert.ok(methods.size > 0, `${rel} exports a handler`)
    // Re-export doors (RED 792 M1): export * or a re-exported
    // OPTIONS cannot be proven here — the Allow/status/no-store
    // triple lives in another module — so they fail until the
    // handler is written in the route file itself.
    assert.ok(!methods.has('__reexport_all__'), `${rel} export * re-export door is not census-provable`)
    const optionsNode = methods.get('OPTIONS')
    assert.ok(!optionsNode || !ts.isExportDeclaration(optionsNode),
      `${rel} re-exported OPTIONS is not census-provable; write it in the route file`)
    const rationale = DECLARED_PUBLIC_READ.get(rel)
    if (rationale) {
      assert.ok(rationale.length > 10, `${rel} declared rationale`)
      assert.deepEqual([...methods.keys()], ['GET'], `${rel} declared public read is GET-only`)
      assert.deepEqual(sideEffects(sf, methods.get('GET')!), [], `${rel} declared public read has no side effect`)
      continue
    }
    const handler = methods.get('OPTIONS')
    assert.ok(handler, `${rel} explicit OPTIONS export`)
    explicit += 1
    const facts = optionsFacts(sf, handler)
    assert.ok(facts.status405, `${rel} OPTIONS constructs 405`)
    assert.ok(facts.noStore, `${rel} OPTIONS constructs no-store`)
    assert.ok(facts.allow, `${rel} OPTIONS constructs Allow`)
    const expected = new Set([...methods.entries()].filter(([m, node]) => m !== 'OPTIONS' && !isStub(node)).map(([m]) => m))
    if (expected.has('GET')) expected.add('HEAD')
    assert.deepEqual(
      new Set(facts.allow!.split(',').map((m) => m.trim())),
      expected,
      `${rel} Allow names exactly the exported methods incl. HEAD`,
    )
  }
  assert.equal(explicit, 189, 'explicit OPTIONS doors')
  assert.equal(DECLARED_PUBLIC_READ.size, 8, 'declared public read doors')
  // Census arithmetic (RED #789 Low): explicit + declared
  // accounts for every registered route exactly once.
  assert.equal(explicit + DECLARED_PUBLIC_READ.size, routes.length, 'explicit + declared = registered routes')
  assert.equal(ROUTE_REGISTRY.size, routes.length, 'registry size = discovered routes')
})

test('declared public reads: transitive imported side effects are declared or absent', () => {
  // A declared read delegating to an imported loader inherits
  // that loader's writes/fetch/cookies (RED #789 M-A). Fetch is
  // allowed only where the rationale declares rendering/fetching
  // (nl/img); writes and cookie access are never declared.
  const appRoot = fileURLToPath(new URL('../app/', import.meta.url))
  const root = fileURLToPath(new URL('../', import.meta.url))
  const resolveImport = (fromRel: string, spec: string): string | null => {
    const base = spec.startsWith('@/') ? spec.slice(2)
      : spec.startsWith('.') ? join(fromRel, '..', spec).replace(/\\/g, '/')
      : null
    if (!base) return null
    for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
      try { readFileSync(join(root, candidate), 'utf8'); return candidate } catch { /* next */ }
    }
    return null
  }
  // Function-scoped transitive scan: only the called imported
  // function's body (and local helpers it calls), never the
  // whole module — an unrelated writer in the same file is not
  // this door's effect, and a writer inside the called function
  // cannot hide behind the module boundary.
  const scanFile = (rel: string, fnName: string | null, depth: number, seen: Set<string>): string[] => {
    const key = `${rel}:${fnName ?? '*'}`
    if (depth > 8 || seen.has(key)) return []
    seen.add(key)
    let src: string
    try { src = readFileSync(join(root, rel), 'utf8') } catch { return [] }
    const sf = parse(src, rel)
    const importedLocals = new Map<string, { target: string; original: string }>()
    const locals = new Map<string, ts.Node>()
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const target = resolveImport(rel, stmt.moduleSpecifier.text)
        const bindings = stmt.importClause?.namedBindings
        if (target && bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            importedLocals.set(el.name.text, { target, original: (el.propertyName ?? el.name).text })
          }
        }
        if (target && bindings && ts.isNamespaceImport(bindings)) {
          importedLocals.set(bindings.name.text, { target, original: '*' })
        }
        if (target && stmt.importClause?.name) {
          importedLocals.set(stmt.importClause.name.text, { target, original: 'default' })
        }
      }
      if (ts.isFunctionDeclaration(stmt) && stmt.name) locals.set(stmt.name.text, stmt)
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.initializer) locals.set(decl.name.text, decl.initializer)
        }
      }
    }
    const entry = fnName ? locals.get(fnName) : sf
    if (!entry) return []
    const found: string[] = []
    const scanNode = (node: ts.Node, visited: Set<string>) => {
      walk(node, (child) => {
        if (ts.isTaggedTemplateExpression(child)) {
          const tag = child.tag
          const name = ts.isPropertyAccessExpression(tag) ? tag.name.text : ts.isIdentifier(tag) ? tag.text : ''
          if (WRITE_CALLS.has(name) || name.includes('executeRaw')) found.push(`${rel}:${name}`)
        }
        if (!ts.isCallExpression(child)) return
        const expr = child.expression
        if (expr.kind === ts.SyntaxKind.ImportKeyword) found.push(`${rel}:dynamic-import`)
        if (ts.isPropertyAccessExpression(expr)) {
          if (WRITE_CALLS.has(expr.name.text)) found.push(`${rel}:${expr.name.text}`)
          if (/^(fetch|headers|cookies)$/.test(expr.name.text)) found.push(`${rel}:${expr.name.text}`)
          if (ts.isIdentifier(expr.expression)) {
            const imported = importedLocals.get(expr.expression.text)
            if (imported) found.push(...scanFile(imported.target, imported.original === '*' ? expr.name.text : imported.original, depth + 1, seen))
          }
        }
        if (ts.isIdentifier(expr)) {
          if (expr.text === 'fetch' || expr.text === 'cookies' || expr.text === 'headers') found.push(`${rel}:${expr.text}`)
          if (expr.text === 'unstable_cache') for (const arg of child.arguments) scanNode(arg, visited)
          const imported = importedLocals.get(expr.text)
          if (imported) found.push(...scanFile(imported.target, imported.original, depth + 1, seen))
          else if (locals.has(expr.text) && !visited.has(expr.text)) {
            visited.add(expr.text)
            scanNode(locals.get(expr.text)!, visited)
          }
        }
      })
    }
    scanNode(entry, new Set(fnName ? [fnName] : []))
    return found
  }
  for (const [rel, rationale] of DECLARED_PUBLIC_READ) {
    const effects = scanFile(rel, 'GET', 0, new Set())
    const writes = effects.filter((effect) => !effect.endsWith(':fetch') && !(rel === 'app/api/nl/img/route.ts' && effect.endsWith(':dynamic-import'))) // nl/img render loads sharp dynamically; declared render effect, not a write
    assert.deepEqual(writes, [], `${rel} declared read has no transitive write/cookie effect`)
    const fetches = effects.filter((effect) => effect.endsWith(':fetch'))
    if (fetches.length) {
      assert.match(rationale, /render|fetch|image/i, `${rel} transitive fetch is declared in its rationale`)
    }
    void appRoot
  }
})

test('self-check: do-while, constants and re-export handlers', () => {
  const src = `const NO = false
const ALLOW = 'GET, HEAD'
export async function GET() { return new Response(null) }
export async function OPTIONS() { if (NO) return new Response(null, { status: 200 }); do { return new Response(null, { status: 405, headers: { Allow: ALLOW, 'cache-control': 'no-store' } }) } while (false) }`
  const sf = parse(src, 'route.ts')
  const methods = exportedMethods(sf)
  const facts = optionsFacts(sf, methods.get('OPTIONS')!)
  assert.equal(facts.status405, true)
  assert.equal(facts.allow, 'GET, HEAD')
  assert.equal(facts.noStore, true)
  const cycle = parse(`const A = B\nconst B = A\nexport async function OPTIONS() { if (A) return new Response(null, { status: 200 }); return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } }) }`, 'route.ts')
  assert.equal(optionsFacts(cycle, exportedMethods(cycle).get('OPTIONS')!).status405, false, 'constant cycle does not hang and the reachable 200 branch fails')
  const reexport = parse(`export { GET, OPTIONS } from './x'`, 'route.ts')
  assert.deepEqual([...exportedMethods(reexport).keys()].sort(), ['GET', 'OPTIONS'])
  assert.ok(ts.isExportDeclaration(exportedMethods(reexport).get('OPTIONS')!), 're-exported OPTIONS is detected for the assert')
  const reexportAll = parse(`export * from './x'`, 'route.ts')
  assert.ok(exportedMethods(reexportAll).has('__reexport_all__'), 'export * door is detected for the assert')
  // Local export { h as OPTIONS } is provable, not a re-export.
  const localExport = parse(`async function h() { return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } }) }\nexport async function GET() { return new Response(null) }\nexport { h as OPTIONS }`, 'route.ts')
  const localNode = exportedMethods(localExport).get('OPTIONS')!
  assert.ok(!ts.isExportDeclaration(localNode), 'local export { h as OPTIONS } resolves to h')
  assert.equal(optionsFacts(localExport, localNode).status405, true)
  // Imported handler assigned/exported as OPTIONS is unprovable.
  const importedAssign = parse(`import { h } from './x'\nexport const OPTIONS = h`, 'route.ts')
  assert.equal(optionsFacts(importedAssign, exportedMethods(importedAssign).get('OPTIONS')!).status405, false, 'imported OPTIONS handler cannot pass')
  const importedExport = parse(`import { h } from './x'\nexport { h as OPTIONS }`, 'route.ts')
  assert.ok(ts.isExportDeclaration(exportedMethods(importedExport).get('OPTIONS')!), 'imported re-export stays unprovable')
  // Namespace member handler is unprovable.
  const nsHandler = parse(`import * as x from './x'\nexport const OPTIONS = x.h`, 'route.ts')
  assert.equal(optionsFacts(nsHandler, exportedMethods(nsHandler).get('OPTIONS')!).status405, false, 'namespace OPTIONS handler cannot pass')
  // Computed/destructured handler is unprovable.
  const destructured = parse(`const handlers = {} as any\nexport const { OPTIONS } = handlers`, 'route.ts')
  assert.equal(optionsFacts(destructured, exportedMethods(destructured).get('OPTIONS')!).status405, false, 'destructured OPTIONS cannot pass')
  // Local helper identifier assignment is provable.
  const helperAssign = parse(`const h = async () => new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })\nexport const OPTIONS = h`, 'route.ts')
  assert.equal(optionsFacts(helperAssign, exportedMethods(helperAssign).get('OPTIONS')!).status405, true, 'local helper OPTIONS resolves')
  // Shadowed helper name inside handler does not borrow facts.
  const shadowed = parse(`const ALLOW = 'GET, HEAD'\nexport async function OPTIONS() { const ALLOW = 'POST'; return new Response(null, { status: 405, headers: { Allow: ALLOW, 'cache-control': 'no-store' } }) }`, 'route.ts')
  assert.notEqual(optionsFacts(shadowed, exportedMethods(shadowed).get('OPTIONS')!).allow, 'GET, HEAD', 'shadowed Allow constant does not pass')
})
