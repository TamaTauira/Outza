import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * OPTIONS census (RED #786 Low): the framework's default OPTIONS
 * answer carries a public cache header. Every account, sensitive
 * or write door therefore exports an explicit OPTIONS 405 with an
 * Allow header naming its real methods and cache-control no-store.
 * The only doors left to the framework default are the declared
 * public read doors below — GET-only, no account state, nothing a
 * public cache header can misrepresent.
 */
const DECLARED_PUBLIC_READ = new Set([
  'app/api/edge-city/route.ts',
  'app/api/events/[id]/route.ts',
  'app/api/events/stats/route.ts',
  'app/api/featured/route.ts',
  'app/api/health/route.ts',
  'app/api/local-ads/[id]/go/route.ts',
  'app/api/nl/img/route.ts',
  'app/api/search/route.ts',
  'app/api/sponsorships/catalog/route.ts',
  'app/s/[code]/route.ts',
  'app/sitemap.xml/route.ts',
  'app/sitemaps/events/[page]/route.ts',
  'app/sitemaps/guides.xml/route.ts',
])

test('every route door carries explicit OPTIONS Allow + no-store, or is a declared public read', () => {
  const appRoot = fileURLToPath(new URL('../app/', import.meta.url))
  const routes: string[] = []
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(dir, entry.name), childRel)
      else if (entry.name === 'route.ts') routes.push(`app/${childRel}`)
    }
  }
  walk(appRoot, '')
  assert.equal(routes.length, 194, 'route count')
  let explicit = 0
  for (const rel of routes) {
    const src = readFileSync(join(appRoot, rel.slice('app/'.length)), 'utf8')
    if (DECLARED_PUBLIC_READ.has(rel)) {
      assert.ok(!/export (?:async function|function|const) OPTIONS\b/.test(src), `${rel} declared public read has no OPTIONS export`)
      continue
    }
    explicit += 1
    assert.ok(/export async function OPTIONS\(\)/.test(src), `${rel} explicit OPTIONS`)
    assert.ok(src.includes('Allow:'), `${rel} OPTIONS Allow header`)
    assert.ok(src.includes("'cache-control': 'no-store'") || src.includes('NO_STORE'), `${rel} OPTIONS no-store`)
  }
  assert.equal(explicit, 181, 'explicit OPTIONS doors')
  assert.equal(DECLARED_PUBLIC_READ.size, 13, 'declared public read doors')
})
