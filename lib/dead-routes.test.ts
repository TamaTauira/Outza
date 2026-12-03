import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

// Three paths 404ed in the readiness audit even though the site has a live
// page for each job (E2E-58, PRO-16, E2E-24):
//   /promote — there is no promote page; the promoter offer lives at
//     /promoters and the dashboard at /promoter.
//   /explore — "Explore" is the home board itself (lib/nav.ts points the
//     Explore tab at '/'); there is no separate explore page.
//   /signin — sign-in lives at /login only (the header links there); there
//     is no /signin page.
//   /join — joining lives at /signup only; there is no /join page (FB1/N4).
// None of the three was ever a real route, and nothing in the app links to
// them, so they only bite people who follow an old/external link or type
// the obvious URL. Following the /watchlist and /outings precedent, they
// are permanent redirects in next.config.js rather than new pages. These
// pins hold the three aliases and the fact that each destination is a real
// route, so a future config tidy cannot silently bring the 404s back.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const config = read('../next.config.js')

const ALIASES: { source: string; destination: string; routeDir: string }[] = [
  { source: '/explore', destination: '/', routeDir: '../app/(board)' },
  { source: '/promote', destination: '/promoters', routeDir: '../app/promoters' },
  { source: '/signin', destination: '/login', routeDir: '../app/login' },
  { source: '/join', destination: '/signup', routeDir: '../app/signup' },
]

for (const { source, destination, routeDir } of ALIASES) {
  test(`${source} permanently redirects to ${destination}`, () => {
    assert.ok(
      config.includes(`{ source: '${source}', destination: '${destination}', statusCode: 308 }`),
      `next.config.js must alias ${source} to ${destination} with a 308`,
    )
  })

  test(`${source} has no page of its own shadowing the redirect`, () => {
    assert.ok(
      !existsSync(new URL(`../app${source}`, import.meta.url)),
      `app${source} must not exist; the redirect is the whole fix`,
    )
  })

  test(`the ${source} destination (${destination}) is a real route`, () => {
    assert.ok(
      existsSync(new URL(routeDir, import.meta.url)),
      `${routeDir} must exist so ${source} lands on a live page`,
    )
  })
}
