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
  ['app/api/events/[id]/route.ts', 'public event detail, countView off; no write'],
  ['app/api/events/stats/route.ts', 'public aggregate counts; cached read only'],
  ['app/api/health/route.ts', 'status word from a SELECT 1 probe; no write'],
  ['app/api/nl/img/route.ts', 'public email/share image bytes; render only, no row write'],
  ['app/api/search/route.ts', 'public search slice; read-only loader'],
  ['app/api/sponsorships/catalog/route.ts', 'public price catalogue; read only'],
  ['app/sitemap.xml/route.ts', 'public sitemap index; read only'],
  ['app/sitemaps/events/[page]/route.ts', 'public event sitemap; read only'],
  ['app/sitemaps/guides.xml/route.ts', 'public guide sitemap; read only'],
])

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
const WRITE_CALLS = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'])

function parse(src: string, path: string): ts.SourceFile {
  return ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

function exportedMethods(sf: ts.SourceFile): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>()
  for (const stmt of sf.statements) {
    const exported = ts.canHaveModifiers(stmt) && ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    if (!exported) continue
    if (ts.isFunctionDeclaration(stmt) && stmt.name && METHODS.includes(stmt.name.text)) {
      out.set(stmt.name.text, stmt)
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && METHODS.includes(decl.name.text)) out.set(decl.name.text, decl)
        // Destructured handler exports: export const { GET, POST } = handlers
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

/** Facts about the response an OPTIONS handler constructs. */
function optionsFacts(sf: ts.SourceFile, handler: ts.Node) {
  const facts = { status405: false, allow: null as string | null, noStore: false }
  const helpers = new Map<string, ts.Node>()
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) helpers.set(stmt.name.text, stmt)
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) helpers.set(decl.name.text, decl.initializer)
      }
    }
  }
  const seen = new Set<ts.Node>()
  const scan = (node: ts.Node) => {
    if (seen.has(node)) return
    seen.add(node)
    walk(node, (child) => {
      if (ts.isPropertyAssignment(child)) {
        const name = child.name.getText().replace(/['"]/g, '')
        const init = child.initializer
        if (name === 'status' && ts.isNumericLiteral(init) && init.text === '405') facts.status405 = true
        if (name === 'Allow' && ts.isStringLiteral(init)) facts.allow = init.text
        if ((name === 'cache-control' || name === 'Cache-Control') && ts.isStringLiteral(init) && init.text.includes('no-store')) facts.noStore = true
      }
      if (ts.isIdentifier(child) && (child.text === 'NO_STORE' || child.text === 'PRIVATE_NO_STORE')) facts.noStore = true
      if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)) {
        const helper = helpers.get(child.expression.text)
        if (helper && helper !== node) scan(helper)
      }
    })
  }
  scan(handler)
  return facts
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

function sideEffects(handler: ts.Node): string[] {
  const found: string[] = []
  walk(handler, (node) => {
    if (!ts.isCallExpression(node)) return
    const expr = node.expression
    if (ts.isPropertyAccessExpression(expr) && WRITE_CALLS.has(expr.name.text)) found.push(expr.name.text)
    if (ts.isIdentifier(expr) && /^(record|bump|queue|send)/.test(expr.text)) found.push(expr.text)
  })
  return found
}

test('every route door: explicit OPTIONS Allow/status/no-store, or a declared GET-only public read', () => {
  const appRoot = fileURLToPath(new URL('../app/', import.meta.url))
  const routes: string[] = []
  const walkDir = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walkDir(join(dir, entry.name), childRel)
      else if (entry.name === 'route.ts') routes.push(`app/${childRel}`)
    }
  }
  walkDir(appRoot, '')
  assert.equal(routes.length, 194, 'route count')
  let explicit = 0
  for (const rel of routes) {
    const src = readFileSync(join(appRoot, rel.slice('app/'.length)), 'utf8')
    const sf = parse(src, rel)
    const methods = exportedMethods(sf)
    assert.ok(methods.size > 0, `${rel} exports a handler`)
    const rationale = DECLARED_PUBLIC_READ.get(rel)
    if (rationale) {
      assert.ok(rationale.length > 10, `${rel} declared rationale`)
      assert.deepEqual([...methods.keys()], ['GET'], `${rel} declared public read is GET-only`)
      assert.deepEqual(sideEffects(methods.get('GET')!), [], `${rel} declared public read has no side effect`)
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
  assert.equal(explicit, 184, 'explicit OPTIONS doors')
  assert.equal(DECLARED_PUBLIC_READ.size, 10, 'declared public read doors')
})
