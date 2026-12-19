import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

// Guard-coverage inventory (Phase 1 security report §3 F-04, Phase 2 A-6).
//
// proxy.ts does no authentication: every one of the repo's route handlers
// guards itself, hand-rolled per route. Before this test there was no safety
// net — one future route that forgot its check would have been fully public
// with nothing behind it. This test is that net: every route.ts in the repo
// must either reference a recognised guard (in its own source, or in the one
// lib handler it delegates to) or sit on the explicit public allowlist below,
// where each entry carries the reason the route is intentionally public.
//
// Adding a route? Either guard it with one of the patterns below, or add an
// allowlist entry with a reason a reviewer can check. Adding a new KIND of
// guard? Add its pattern here in the same PR, named for the real helper.

type Guard = { name: string; pattern: RegExp }

const GUARDS: Guard[] = [
  // Session / role guards (lib/session.ts, auth.ts, lib/partner-auth.ts).
  { name: 'session user (getSessionUser)', pattern: /getSessionUser/ },
  { name: 'Auth.js session (auth())', pattern: /(?<![\w.])auth\s*\(/ },
  { name: 'admin role (requireAdmin)', pattern: /requireAdmin/ },
  { name: 'partner session (requirePartner)', pattern: /requirePartner/ },
  // Cron secret (lib/cron-auth.ts, or the inline CRON_SECRET comparison a
  // few cron routes still roll themselves).
  { name: 'cron secret (cronAuthorized)', pattern: /cronAuthorized/ },
  { name: 'cron secret (inline CRON_SECRET check)', pattern: /CRON_SECRET/ },
  // Webhook signatures.
  { name: 'Stripe webhook signature (constructEvent)', pattern: /constructEvent/ },
  { name: 'Resend webhook signature (verifyResendWebhook)', pattern: /verifyResendWebhook/ },
  // Captcha gate (lib/turnstile.ts) — the gate on the public contact form.
  { name: 'Turnstile (verifyTurnstile)', pattern: /verifyTurnstile/ },
  // Signed / hashed bearer tokens and emailed codes.
  { name: 'signed email link (verify from lib/newsletter/links)', pattern: /(?<![\w.])verify\s*\(/ },
  { name: 'digest confirm token (verifyDigestConfirm)', pattern: /verifyDigestConfirm/ },
  { name: 'ops digest token (consumeDigestLink)', pattern: /consumeDigestLink/ },
  { name: 'ops read token (opsReadAuthorized)', pattern: /opsReadAuthorized/ },
  { name: 'owner idea token (readIdea)', pattern: /readIdea/ },
  { name: 'community verification code/token (verifyCommunity)', pattern: /verifyCommunity/ },
  { name: 'community manage token (delegated to lib/community)', pattern: /updateManagedListing|loadManagedListing/ },
  { name: 'venue ownership code (verifyVenueCode)', pattern: /verifyVenueCode/ },
  { name: 'account token (verifyEmail / resetPassword)', pattern: /verifyEmail\b|resetPassword\s*\(/ },
  { name: 'Together plan capability token (validToken)', pattern: /validToken/ },
  { name: 'guest upload token (lib/guest-upload-token)', pattern: /GuestUploadToken/ },
  // Shared-secret header (client-error reporter: the key when set, else the
  // route's own same-origin check — lib/../app/api/alerts/client-error).
  { name: 'client-error shared key (CLIENT_ERROR_TOKEN)', pattern: /CLIENT_ERROR_TOKEN/ },
  // The credential door itself: bcrypt compare behind the shared login
  // throttle (lib/login-rate-limit).
  { name: 'credential check with login throttle', pattern: /bcrypt\.compare|checkLoginThrottle/ },
  // Auth.js's own handler is the guard for the auth routes it serves.
  { name: 'NextAuth handlers', pattern: /=\s*handlers\b/ },
  // Production gate: email previews render sample data only and 404 in
  // production (lib/email-preview.ts emailPreviewsEnabled).
  { name: 'production gate (emailPreviewsEnabled)', pattern: /emailPreviewsEnabled/ },
]

// Routes whose guard lives in the lib handler they delegate to: the route
// file must make the delegating call, and the lib file must reference the
// guard. Both halves are pinned, so removing either breaks this test.
const DELEGATED_GUARDS: { route: string; call: RegExp; file: string; guard: RegExp; name: string }[] = [
  {
    route: 'app/api/cron/refresh/route.ts',
    call: /handleRefreshRequest/,
    file: 'lib/cron-refresh.ts',
    guard: /cronAuthorized/,
    name: 'cron secret (cronAuthorized in lib/cron-refresh handleRefreshRequest)',
  },
  {
    route: 'app/api/cron/refresh/[chunk]/route.ts',
    call: /handleRefreshRequest/,
    file: 'lib/cron-refresh.ts',
    guard: /cronAuthorized/,
    name: 'cron secret (cronAuthorized in lib/cron-refresh handleRefreshRequest)',
  },
  {
    route: 'app/api/together/route.ts',
    call: /\bactor\s*\(/,
    file: 'lib/together-server.ts',
    guard: /getSessionUser/,
    name: 'session/guest actor (getSessionUser in lib/together-server actor)',
  },
]

// Intentionally public routes. Every entry needs a reason a reviewer can
// check against the route's code; an entry whose route gains a guard, or
// stops existing, fails this test so the list cannot silently rot.
const PUBLIC_ALLOWLIST: Record<string, string> = {
  'app/api/[[...slug]]/route.ts':
    'Catch-all for unknown /api paths: it only ever returns a 404 JSON body and serves no data.',
  'app/api/ai-search/route.ts':
    'Public Ask search over the public event catalogue (Phase 1 F-06 records it as a known unauthenticated LLM endpoint; its LLM call is bounded in the route).',
  'app/api/analytics/discovery-click/route.ts':
    'Anonymous first-party analytics beacon: records aggregate click counts only, no account data.',
  'app/api/analytics/search-click/route.ts':
    'Anonymous first-party analytics beacon: records aggregate click counts only, no account data.',
  'app/api/analytics/search/route.ts':
    'Anonymous first-party analytics beacon: records aggregate search counts only, no account data.',
  'app/api/analytics/visit/route.ts':
    'Anonymous presence beacon: the visitor id is an anonymous cookie, not an account, and recording is adults-only gated in lib/audience-track.',
  'app/api/auth/forgot-password/route.ts':
    'Public password-reset request door: it must work signed-out, always answers the same generic message, and is rate-limited per IP and per email in the route (lib/login-rate-limit).',
  'app/api/digest/subscribe/route.ts':
    'Public double-opt-in digest capture for signed-out visitors: nothing is subscribed until the signed confirm link (app/api/digest/confirm, token-guarded) is used, and sends are cooled down per address in the route.',
  'app/api/edge-city/route.ts':
    'Returns only a coarse city hint derived from the request geo headers; no account or personal data.',
  'app/api/events/[id]/route.ts':
    'Public event detail from the public catalogue — the same data the event pages show everyone.',
  'app/api/events/stats/route.ts':
    'Public aggregate catalogue counts, served cached; no account or personal data.',
  'app/api/featured/route.ts':
    'Public featured/promoted catalogue rail — public listings only.',
  'app/api/health/route.ts':
    'Platform health check: the body is a status word only — no environment values, connection strings or error detail (see the route comment).',
  'app/api/itinerary/locate/route.ts':
    'Public itinerary helper: resolves coordinates for public event/listing ids and for addresses the caller itself supplies; it returns coordinates only.',
  'app/api/landing/hit/route.ts':
    'First-party landing analytics beacon: hit kinds are allowlisted in the route and bot/prefetch traffic is rejected.',
  'app/api/local-ads/[id]/go/route.ts':
    'Public click-through for a live local ad: counts the click and redirects to the destination the advertiser stored for public display.',
  'app/api/local-ads/itinerary/route.ts':
    'Public local-ad picks are advertising content attached to public itinerary events; the POST only counts impressions of live ads.',
  'app/api/local/extract/route.ts':
    'Public listing-draft extraction for signed-out listers (Phase 1 F-06 records it as a known unauthenticated endpoint); the fetch/parse guards live in lib/local-extract.',
  'app/api/nl/img/route.ts':
    'Public email image proxy: mail clients fetch with no cookies, and it serves only stored public event art through the URL guard in lib/newsletter/images (assertPublicImageUrl).',
  'app/api/outings/route.ts':
    'Public ready-made day plans built from the public catalogue; edits recompute a plan from public events and save nothing.',
  'app/api/reach/route.ts':
    'First-party appearance beacon: surfaces and ids are allowlisted in the route and bot/prefetch traffic is rejected.',
  'app/api/search/route.ts':
    'Public catalogue search — the same listings the public board shows everyone.',
  'app/api/signup/route.ts':
    'Public account registration door: it must work signed-out; it creates an unverified account and sends a verification email (the verify-email route is token-guarded).',
  'app/api/sponsorships/catalog/route.ts':
    'Public sponsorship catalogue and pricing data; the checkout and confirm routes in the same family are session-guarded separately.',
  'app/api/venues/[id]/signal/route.ts':
    'Public venue-profile signal beacon: it only increments the allowlisted metric kinds named in the route.',
  'app/s/[code]/route.ts':
    'Public short-link redirector: the code is the capability (a random share code) and the destination is a public event page.',
  'app/sitemap.xml/route.ts': 'Public sitemap index, by design — it exists for crawlers.',
  'app/sitemaps/events/[page]/route.ts': 'Public events sitemap page, by design — it exists for crawlers.',
  'app/sitemaps/guides.xml/route.ts': 'Public guides sitemap, by design — it exists for crawlers.',
}

const repoRoot = new URL('../', import.meta.url)

function readRepo(rel: string): string {
  return readFileSync(new URL(rel, repoRoot), 'utf8')
}

function walk(dir: URL, out: string[]): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue
    const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir)
    if (entry.isDirectory()) walk(child, out)
    else if (entry.name === 'route.ts') out.push(child.pathname.replace(repoRoot.pathname, ''))
  }
  return out
}

function routeFiles(): string[] {
  return walk(new URL('app/', repoRoot), [])
    .concat(walk(repoRoot, []).filter((p) => !p.startsWith('app/')))
    .sort()
}

export function guardNamesFor(route: string, source: string, delegatedSource: (file: string) => string | null): string[] {
  const names = GUARDS.filter((g) => g.pattern.test(source)).map((g) => g.name)
  for (const d of DELEGATED_GUARDS) {
    if (d.route !== route || !d.call.test(source)) continue
    const lib = delegatedSource(d.file)
    if (lib && d.guard.test(lib)) names.push(d.name)
  }
  return names
}

export function unguardedRoutes(
  routes: { route: string; source: string }[],
  delegatedSource: (file: string) => string | null,
  allowlist: Record<string, string> = PUBLIC_ALLOWLIST,
): string[] {
  return routes
    .filter(({ route, source }) => !(route in allowlist) && guardNamesFor(route, source, delegatedSource).length === 0)
    .map(({ route }) => route)
}

const delegatedFromRepo = (file: string) => {
  try {
    return readRepo(file)
  } catch {
    return null
  }
}

test('every route handler references a recognised guard or is on the public allowlist', () => {
  const routes = routeFiles().map((route) => ({ route, source: readRepo(route) }))
  assert.ok(routes.length >= 170, `expected at least the inventoried 170 route handlers, found ${routes.length}`)
  const unguarded = unguardedRoutes(routes, delegatedFromRepo)
  assert.deepEqual(
    unguarded,
    [],
    `route handlers with no recognised guard and no public allowlist entry:\n${unguarded.join('\n')}\n` +
      'Guard the route, or add it to PUBLIC_ALLOWLIST in lib/guard-coverage.test.ts with a reason.',
  )
})

test('the public allowlist is exact: every entry exists, has a reason, and is not secretly guarded', () => {
  const existing = new Set(routeFiles())
  for (const [route, reason] of Object.entries(PUBLIC_ALLOWLIST)) {
    assert.ok(existing.has(route), `allowlisted route no longer exists: ${route} — remove the stale entry`)
    assert.ok(reason.trim().length >= 20, `allowlist entry for ${route} needs a real reason, not a placeholder`)
    const names = guardNamesFor(route, readRepo(route), delegatedFromRepo)
    assert.deepEqual(
      names,
      [],
      `${route} is allowlisted as public but now references guard(s): ${names.join(', ')} — remove the allowlist entry`,
    )
  }
})

test('delegated guards still guard: the lib handlers behind delegating routes keep their checks', () => {
  for (const d of DELEGATED_GUARDS) {
    const lib = delegatedFromRepo(d.file)
    assert.ok(lib && d.guard.test(lib), `${d.file} must keep ${d.guard} — ${d.route} delegates its guard there`)
    assert.ok(d.call.test(readRepo(d.route)), `${d.route} must keep delegating via ${d.call}`)
  }
})

// Self-check: the inventory above must actually catch a new unguarded route.
// These fixtures are in-memory only — no fake route ever lands in the tree.
test('self-check: a fake unguarded route is reported, guarded and allowlisted fakes are not', () => {
  const noLib = () => null
  const fakeUnguarded = {
    route: 'app/api/fake-unguarded/route.ts',
    source: `import { NextResponse } from 'next/server'\nexport async function GET() { return NextResponse.json({ secret: true }) }`,
  }
  const fakeGuarded = {
    route: 'app/api/fake-guarded/route.ts',
    source: `import { getSessionUser } from '@/lib/session'\nexport async function GET() { const me = await getSessionUser(); if (!me) return new Response(null, { status: 401 }); return Response.json({}) }`,
  }
  const fakeCron = {
    route: 'app/api/cron/fake/route.ts',
    source: `import { cronAuthorized } from '@/lib/cron-auth'\nexport async function GET(req: Request) { if (!cronAuthorized(req)) return new Response(null, { status: 403 }); return Response.json({}) }`,
  }
  const fakePublic = {
    route: 'app/api/fake-public/route.ts',
    source: `export async function GET() { return new Response('ok') }`,
  }
  const allowlist = { ...PUBLIC_ALLOWLIST, [fakePublic.route]: 'Fixture: intentionally public for the self-check.' }
  assert.deepEqual(unguardedRoutes([fakeUnguarded], noLib), [fakeUnguarded.route])
  assert.deepEqual(unguardedRoutes([fakeGuarded, fakeCron], noLib), [])
  assert.deepEqual(unguardedRoutes([fakePublic], noLib, allowlist), [])
  assert.deepEqual(unguardedRoutes([fakeUnguarded, fakeGuarded, fakeCron, fakePublic], noLib, allowlist), [
    fakeUnguarded.route,
  ])
})
