import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

// Census for the promoter age-declaration gate (lib/account-flow.ts
// ageDeclarationGate), the safety net red review required when the
// gate first shipped: the original change gated the handlers its
// author enumerated by hand and still missed four doors in the same
// families (local-ads mine/[id], sponsorships confirm, event
// performance). A hand-kept list always drifts; this test is the
// list, and it fails until every route in scope is classified.
//
// Scope: the promoter-capability API surface — every route under
// app/api/promoter, app/api/local-ads, app/api/promotions,
// app/api/sponsorships and app/api/promoters, plus the one promoter
// tool that lives in the events namespace
// (app/api/events/[id]/performance). Each route file in scope is
// either GATED (the expected number of ageDeclarationGate(me) calls,
// one per handler) or EXEMPT (no calls, with the checkable reason
// recorded). Deliberately OUT of scope, as a class: the
// venue-manager doors under app/api/venues/** — a grant-based
// permission family (lib/venue-access), not the promoter account
// door this gate exists for; covering them is a separate decision.
// Also considered and out of scope: app/api/events/[id]/claim — the
// consumer claim door (any signed-in event-goer can claim a listing
// from its page); the promoter claim door is
// app/api/promoter/claim, which is gated.
//
// The count is of CALLS in the handler source. It proves presence,
// not per-handler ordering — ordering (gate after the session/role
// checks, before the work) is reviewer territory, the same bound
// lib/guard-coverage.test.ts states for its census.

const ROOT = new URL('../', import.meta.url)
const read = (rel: string) => readFileSync(new URL(rel, ROOT), 'utf8')

const GATED: Record<string, number> = {
  'app/api/promoter/campaigns/route.ts': 2,
  'app/api/promoter/campaigns/export/route.ts': 1,
  'app/api/promoter/claim/route.ts': 1,
  'app/api/promoter/events/route.ts': 2,
  'app/api/promoter/events/[id]/route.ts': 2,
  'app/api/promoter/events/export/route.ts': 1,
  'app/api/promoter/events/image/route.ts': 1,
  'app/api/promoter/insights/route.ts': 1,
  'app/api/promoter/intel/route.ts': 1,
  'app/api/promoter/pro/cancel/route.ts': 1,
  'app/api/promoter/promotions/end/route.ts': 1,
  'app/api/promoter/reach/route.ts': 1,
  'app/api/promoter/reach/export/route.ts': 1,
  'app/api/promoter/report/route.ts': 3,
  'app/api/promoter/share-links/route.ts': 1,
  'app/api/promoter/subscription/route.ts': 2,
  'app/api/promotions/checkout/route.ts': 1,
  'app/api/sponsorships/checkout/route.ts': 1,
  'app/api/sponsorships/confirm/route.ts': 1,
  'app/api/local-ads/checkout/route.ts': 1,
  'app/api/local-ads/mine/route.ts': 1,
  'app/api/local-ads/[id]/route.ts': 2,
  'app/api/events/[id]/performance/route.ts': 1,
}

const EXEMPT: Record<string, string> = {
  'app/api/promoter/report/unsubscribe/route.ts':
    'Email unsubscribe door: the link carries its own credential and must work with no session at all; not an authenticated promoter API.',
  'app/api/promoters/route.ts':
    'Public promoter directory for consumers; the session is optional and only personalises the answer.',
  'app/api/promoters/[id]/follow/route.ts':
    'A consumer action (any signed-in event-goer follows a promoter), not promoter tooling.',
  'app/api/local-ads/route.ts':
    'Public Local ads feed; the session is optional.',
  'app/api/local-ads/[id]/go/route.ts':
    'Public click-through redirect for a live ad; no session.',
  'app/api/local-ads/itinerary/route.ts':
    'Consumer itinerary surface (event-goers saving ads to a plan), not promoter tooling.',
  'app/api/sponsorships/catalog/route.ts':
    'Public plan catalogue; no session.',
  'app/api/sponsorships/quote/route.ts':
    'Public-by-design quote door: it writes a sales lead, the session is optional attribution only, and per-IP limits are its abuse control.',
}

const SCOPED_DIRS = ['app/api/promoter', 'app/api/local-ads', 'app/api/promotions', 'app/api/sponsorships', 'app/api/promoters']
const SCOPED_FILES = ['app/api/events/[id]/performance/route.ts']

function discover(): string[] {
  const found: string[] = []
  const walk = (rel: string) => {
    for (const entry of readdirSync(new URL(rel, ROOT), { withFileTypes: true })) {
      const child = join(rel, entry.name)
      if (entry.isDirectory()) walk(child)
      else if (entry.name === 'route.ts') found.push(child)
    }
  }
  for (const dir of SCOPED_DIRS) walk(dir)
  return [...found, ...SCOPED_FILES].sort()
}

const gateCalls = (source: string) => (source.match(/ageDeclarationGate\(me\)/g) ?? []).length

test('every route in the promoter-capability scope is classified, and gated routes carry the gate', () => {
  const discovered = discover()
  assert.ok(discovered.length > 0, 'the census found its scope')
  for (const rel of discovered) {
    const inGated = rel in GATED
    const inExempt = rel in EXEMPT
    assert.ok(inGated !== inExempt, `${rel} must be in exactly one of GATED / EXEMPT — classify it before this test can pass`)
    const calls = gateCalls(read(rel))
    if (inGated) assert.equal(calls, GATED[rel], `${rel}: expected ${GATED[rel]} ageDeclarationGate(me) call(s), found ${calls}`)
    else assert.equal(calls, 0, `${rel} is EXEMPT (${EXEMPT[rel]}) but carries ${calls} gate call(s) — reclassify it`)
  }
  // And the census itself must not rot: no entries for files that
  // no longer exist in scope.
  for (const rel of [...Object.keys(GATED), ...Object.keys(EXEMPT)]) {
    assert.ok(discovered.includes(rel), `${rel} is classified but was not discovered in scope — remove or fix the entry`)
  }
})

test('the gate itself only fires for an unascertained promoter (population pin)', () => {
  // The flow helper carries the population rule via the pure
  // predicate; pin the wiring so a future edit cannot quietly widen
  // or drop it.
  const flow = read('lib/account-flow.ts')
  assert.match(flow, /export async function ageDeclarationGate/)
  assert.match(flow, /promoterAgeGateApplies\(user\.role, row\?\.birthYear\)/)
  assert.match(flow, /select: \{ birthYear: true \}/, 'the year is read fresh from the account row, never the session copy')
})
