import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  adminCommunityBody,
  adminEmailPreviewQuery,
  adminEmailTestBody,
  adminImagesBody,
  adminIntelBody,
  adminLocalBody,
  adminNewsletterBody,
  adminOpsBody,
  adminOpsQuery,
  adminPartnersBody,
  adminPartnersSchemaError,
  adminPromotionsBody,
  adminSpendBody,
  adminTrustBody,
  adminTrustQuery,
  adminVenuesBody,
  aiSearchBody,
  analyticsSearchBody,
  cityQuery,
  codeParam,
  communityBody,
  digestSubscribeBody,
  eventClickBody,
  eventSignalBody,
  forgotPasswordBody,
  idParam,
  itineraryLocateBody,
  landingHitBody,
  localAdsItineraryBody,
  localCreateBody,
  localExtractForm,
  localQuery,
  nlImgQuery,
  outingsEditBody,
  pageParam,
  parseSchema,
  passwordChangeBody,
  reachBody,
  reportBody,
  searchQuery,
  signupBody,
  sponsorshipQuoteBody,
  suggestionsBody,
  togetherCreateBody,
  venueSignalBody,
} from './api-schemas'

// F-19 / B-7 tranche 1 (Job 12): the shared zod boundary for public routes.
// These tests pin the three properties the tranche exists for: a valid
// first-party payload passes and comes back as an explicit picked object;
// wrong types are rejected; and unknown keys follow the strict/strip
// choice recorded per route in job12-scope.md.

test('valid first-party payloads pass and are picked clean', () => {
  const signup = parseSchema(signupBody, {
    email: 'person@example.com',
    password: 'correct horse battery',
    name: 'Person',
    role: 'CONSUMER',
    homeCity: 'Sydney',
    birthYear: 1990,
    homePostcode: '2033',
    digestOptIn: true,
  })
  assert.equal(signup.ok, true)

  const digest = parseSchema(digestSubscribeBody, { email: 'a@b.co', birthYear: '1990', city: 'Perth' })
  assert.equal(digest.ok, true)
  if (digest.ok) assert.deepEqual(Object.keys(digest.data).sort(), ['birthYear', 'city', 'email'])

  const report = parseSchema(reportBody, { reason: 'WRONG_DATE', details: 'It moved', email: '' })
  assert.equal(report.ok, true)

  const quote = parseSchema(sponsorshipQuoteBody, { kind: 'PLAN', email: 'a@b.co', planId: 'GROWTH' })
  assert.equal(quote.ok, true)
})

test('strict schemas reject unknown keys (mass-assignment cannot ride along)', () => {
  for (const [schema, payload] of [
    [signupBody, { email: 'a@b.co', role: 'CONSUMER', emailVerified: true }],
    [digestSubscribeBody, { email: 'a@b.co', birthYear: 1990, isAdmin: true }],
    [forgotPasswordBody, { email: 'a@b.co', password: 'x' }],
    [suggestionsBody, { message: 'hello there', userId: 'someone-else' }],
    [reportBody, { reason: 'OTHER', details: 'x', status: 'RESOLVED' }],
    [itineraryLocateBody, { stops: [{ id: 'e1', userId: 'x' }] }],
    [togetherCreateBody, { name: 'Plan', creatorId: 'someone-else' }],
    [communityBody, { title: 'Garage sale', verified: true }],
    [localCreateBody, { title: 'Garage sale', status: 'APPROVED' }],
  ] as const) {
    assert.equal(parseSchema(schema, payload).ok, false, JSON.stringify(payload))
  }
})

test('strip schemas drop unknown keys instead of rejecting the payload', () => {
  // Beacons evolve: a client that adds a field must keep working, and the
  // unknown field must NOT survive the parse into the handler.
  const reach = parseSchema(reachBody, { surface: 'board', ids: ['e1'], futureField: 'x' })
  assert.equal(reach.ok, true)
  if (reach.ok) assert.equal('futureField' in reach.data, false)

  const ai = parseSchema(aiSearchBody, { q: 'jazz', city: 'Sydney', hints: { when: 'tonight', extra: 'y' }, newDoor: 1 })
  assert.equal(ai.ok, true)
  if (ai.ok) {
    assert.equal('newDoor' in ai.data, false)
    assert.equal(ai.data.hints && 'extra' in ai.data.hints, false)
  }

  const hit = parseSchema(landingHitBody, { kind: 'view', path: '/x', utmCampaign: 'spring' })
  assert.equal(hit.ok, true)
  if (hit.ok) assert.equal('utmCampaign' in hit.data, false)
})

test('wrong types are rejected', () => {
  assert.equal(parseSchema(signupBody, { email: 42 }).ok, false)
  assert.equal(parseSchema(signupBody, { digestOptIn: 'yes' }).ok, false)
  assert.equal(parseSchema(digestSubscribeBody, { email: 'a@b.co', birthYear: { year: 1990 } }).ok, false)
  assert.equal(parseSchema(suggestionsBody, { message: ['hi'] }).ok, false)
  assert.equal(parseSchema(itineraryLocateBody, { stops: 'e1,e2' }).ok, false)
  assert.equal(parseSchema(itineraryLocateBody, { stops: [{ query: 'no id' }] }).ok, false)
  assert.equal(parseSchema(reachBody, { ids: 'e1' }).ok, false)
  assert.equal(parseSchema(eventSignalBody, { kind: 7 }).ok, false)
  assert.equal(parseSchema(venueSignalBody, null).ok, false)
  assert.equal(parseSchema(reportBody, 'reason=OTHER').ok, false)
  assert.equal(parseSchema(localCreateBody, { startedAt: 'just now' }).ok, false)
  assert.equal(parseSchema(communityBody, { showPrecise: 'yes' }).ok, false)
})

test('birth year accepts the two shapes the doors accept today', () => {
  assert.equal(parseSchema(signupBody, { birthYear: 1990 }).ok, true)
  assert.equal(parseSchema(signupBody, { birthYear: '1990' }).ok, true)
  assert.equal(parseSchema(digestSubscribeBody, { birthYear: null }).ok, true)
})

test('beacon bodies: empty and partial shapes stay valid', () => {
  assert.equal(parseSchema(eventClickBody, {}).ok, true)
  assert.equal(parseSchema(eventClickBody, { kind: 'info' }).ok, true)
  assert.equal(parseSchema(analyticsSearchBody, {}).ok, true)
  assert.equal(parseSchema(analyticsSearchBody, { h: 'abc' }).ok, true)
  assert.equal(parseSchema(localAdsItineraryBody, { ids: 'a,b,c' }).ok, true)
  assert.equal(parseSchema(localAdsItineraryBody, { ids: ['a', 'b'] }).ok, true)
  assert.equal(parseSchema(localAdsItineraryBody, {}).ok, true)
})

test('oversized values are rejected at the abuse ceilings', () => {
  assert.equal(parseSchema(suggestionsBody, { message: 'x'.repeat(20001) }).ok, false)
  assert.equal(parseSchema(reachBody, { ids: Array.from({ length: 201 }, (_, i) => `e${i}`) }).ok, false)
  assert.equal(parseSchema(itineraryLocateBody, { stops: Array.from({ length: 101 }, () => ({ id: 'e' })) }).ok, false)
  assert.equal(parseSchema(searchQuery, { q: 'x'.repeat(1001) }).ok, false)
  // …while values at the first-party scale pass untouched.
  assert.equal(parseSchema(suggestionsBody, { message: 'x'.repeat(4000) }).ok, true)
  assert.equal(parseSchema(itineraryLocateBody, { stops: Array.from({ length: 20 }, () => ({ id: 'e' })) }).ok, true)
})

test('query schemas strip unknown keys and keep the known ones', () => {
  const q = parseSchema(searchQuery, { q: 'jazz', city: 'Sydney', utm_source: 'x', from: '20' })
  assert.equal(q.ok, true)
  if (q.ok) {
    assert.equal(q.data.q, 'jazz')
    assert.equal('utm_source' in q.data, false)
  }
  const local = parseSchema(localQuery, { city: 'Perth', category: 'a,b', when: '7', ref: 'email' })
  assert.equal(local.ok, true)
  const img = parseSchema(nlImgQuery, { e: 'evt_12345678', k: 'hero', v: '2' })
  assert.equal(img.ok, true)
  assert.equal(parseSchema(cityQuery, {}).ok, true)
})

test('route params are bounded non-empty strings', () => {
  assert.equal(parseSchema(idParam, { id: 'evt1' }).ok, true)
  assert.equal(parseSchema(idParam, { id: '' }).ok, false)
  assert.equal(parseSchema(idParam, { id: 'x'.repeat(501) }).ok, false)
  assert.equal(parseSchema(codeParam, { code: 'abc123' }).ok, true)
  assert.equal(parseSchema(pageParam, { page: '3.xml' }).ok, true)
})

test('local extract form fields', () => {
  assert.equal(parseSchema(localExtractForm, { url: 'https://example.com/x', city: 'Sydney' }).ok, true)
  assert.equal(parseSchema(localExtractForm, { city: 'Sydney', tracking: 'y' }).ok, true)
  assert.equal(parseSchema(localExtractForm, { url: 42 }).ok, false)
})

test('wiring: handlers consume the parsed query/form, never a raw re-read of the same fields', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

  // (a) GET /api/local: free/lgbti come from the localQuery parse, so a
  // repeated param cannot disagree between the validation and the filter.
  const localRoute = read('../app/api/local/route.ts')
  assert.ok(!/searchParams\.get\('free'\)/.test(localRoute), "app/api/local/route.ts must not re-read searchParams.get('free')")
  assert.ok(!/searchParams\.get\('lgbti'\)/.test(localRoute), "app/api/local/route.ts must not re-read searchParams.get('lgbti')")
  assert.match(localRoute, /query\.free === '1' \|\| query\.free === 'true'/, 'the free filter is derived from the parsed query')
  assert.match(localRoute, /query\.lgbti === '1' \|\| query\.lgbti === 'true'/, 'the lgbti filter is derived from the parsed query')

  // (b) POST /api/local/extract: url/city come from parsedForm.data. The
  // form.get('url')/form.get('city') reads that feed the parse itself are
  // the only permitted ones — nothing after the parse statement may
  // re-read them (the file field's form.get('file') is untouched).
  const extractRoute = read('../app/api/local/extract/route.ts')
  assert.match(extractRoute, /parsedForm\.data\.url/, 'the extract route consumes parsedForm.data.url')
  assert.match(extractRoute, /parsedForm\.data\.city/, 'the extract route consumes parsedForm.data.city')
  const parseIdx = extractRoute.indexOf('parseSchema(localExtractForm')
  assert.ok(parseIdx >= 0, 'the extract route parses through localExtractForm')
  const afterParse = extractRoute.slice(extractRoute.indexOf('\n', parseIdx))
  assert.ok(!afterParse.includes("form.get('url')"), "no form.get('url') re-read after the localExtractForm parse")
  assert.ok(!afterParse.includes("form.get('city')"), "no form.get('city') re-read after the localExtractForm parse")
})

test('outings edit body', () => {
  assert.equal(parseSchema(outingsEditBody, { slug: 'saturday', action: 'swap', eventIds: ['e1'], replaceId: null }).ok, true)
  assert.equal(parseSchema(outingsEditBody, { slug: 'saturday', action: 'swap', planId: 'x' }).ok, false)
})

// F-19 admin tranche: strict body schemas for app/api/admin/**. Payloads
// below are the exact shapes the admin UI call sites send.

test('admin: valid first-party payloads pass', () => {
  assert.equal(parseSchema(adminCommunityBody, { id: 'c1', action: 'remove', note: 'Removed from public pages. Audit kept.' }).ok, true)
  assert.equal(parseSchema(adminCommunityBody, { id: 'c1', action: 'approve', note: null }).ok, true)
  assert.equal(parseSchema(adminEmailTestBody, { id: 'S4', to: 'test@example.com' }).ok, true)
  assert.equal(parseSchema(adminImagesBody, { action: 'run', limit: 200 }).ok, true)
  assert.equal(parseSchema(adminImagesBody, { action: 'replace', eventId: 'e1', url: 'https://example.com/a.jpg' }).ok, true)
  assert.equal(parseSchema(adminImagesBody, { action: 'lookup', eventId: 'https://example.com/events/e1' }).ok, true)
  assert.equal(parseSchema(adminIntelBody, { source: 'abs_region' }).ok, true)
  assert.equal(parseSchema(adminLocalBody, { id: 'l1', action: 'APPROVE' }).ok, true)
  assert.equal(parseSchema(adminSpendBody, { month: '2026-12', amount: '120.50', note: '' }).ok, true)
  assert.equal(parseSchema(adminNewsletterBody, { action: 'preview', email: undefined, city: undefined, edition: undefined }).ok, true)
  assert.equal(parseSchema(adminNewsletterBody, { action: 'test', email: 'a@b.co', city: 'Sydney', edition: 'weekly' }).ok, true)
  assert.equal(parseSchema(adminOpsBody, { action: 'decide', id: 'd1', decision: 'approve' }).ok, true)
  assert.equal(parseSchema(adminOpsBody, { action: 'undo', id: 'd1' }).ok, true)
  assert.equal(parseSchema(adminOpsBody, { action: 'settings', key: 'duplicate_flagged', enabled: true }).ok, true)
  assert.equal(parseSchema(adminOpsBody, {
    action: 'settings', key: 'thresholds',
    thresholds: { duplicateLink: 0.9, duplicateDismiss: 0.2, timeConflict: 0.75, heldApprove: 0.85 },
  }).ok, true)
  assert.equal(parseSchema(adminPartnersBody, {
    email: 'p@example.com', name: 'Partner', displayName: 'Partner', password: 'long-enough',
    sources: [{ sourceKey: 'ticketmaster', hostPatterns: ['example.com'] }],
  }).ok, true)
  assert.equal(parseSchema(adminPromotionsBody, { eventId: 'e1' }).ok, true)
  assert.equal(parseSchema(adminTrustBody, { action: 'approve', items: [{ kind: 'report', id: 'r1' }, { kind: 'flag', id: 'f1' }] }).ok, true)
  assert.equal(parseSchema(adminTrustBody, { kind: 'claim', id: 'c1', action: 'dismiss' }).ok, true)
  assert.equal(parseSchema(adminVenuesBody, { kind: 'claim', id: 'v1', action: 'approve' }).ok, true)
})

test('admin: unknown keys are rejected (strict), incl. nested thresholds/sources/items', () => {
  assert.equal(parseSchema(adminCommunityBody, { id: 'c1', action: 'approve', role: 'ADMIN' }).ok, false)
  assert.equal(parseSchema(adminLocalBody, { id: 'l1', action: 'APPROVE', status: 'APPROVED' }).ok, false)
  assert.equal(parseSchema(adminOpsBody, { action: 'settings', key: 'thresholds', thresholds: { duplicateLink: 0.9, evil: 1 } }).ok, false)
  assert.equal(parseSchema(adminPartnersBody, { email: 'p@example.com', sources: [{ sourceKey: 'x', hostPatterns: [], admin: true }] }).ok, false)
  assert.equal(parseSchema(adminTrustBody, { action: 'approve', items: [{ kind: 'report', id: 'r1', extra: 1 }] }).ok, false)
  assert.equal(parseSchema(adminVenuesBody, { kind: 'claim', id: 'v1', action: 'approve', fieldName: 'website' }).ok, false)
})

test('admin: wrong types and oversized values are rejected; bounds are abuse ceilings', () => {
  assert.equal(parseSchema(adminIntelBody, { source: 42 }).ok, false)
  assert.equal(parseSchema(adminLocalBody, { id: 42, action: 'APPROVE' }).ok, false)
  assert.equal(parseSchema(adminOpsBody, { action: 'settings', key: 'thresholds', thresholds: { duplicateLink: 'high' } }).ok, false)
  assert.equal(parseSchema(adminOpsBody, { action: 'settings', key: 'thresholds', thresholds: { duplicateLink: Infinity } }).ok, false)
  // Trust select-all maximum: three 200-row queues merged = 600 must
  // pass (red L1); 601 is above anything the UI can select.
  assert.equal(parseSchema(adminTrustBody, { action: 'approve', items: Array.from({ length: 600 }, () => ({ kind: 'report', id: 'r' })) }).ok, true)
  assert.equal(parseSchema(adminTrustBody, { action: 'approve', items: Array.from({ length: 601 }, () => ({ kind: 'report', id: 'r' })) }).ok, false)
  assert.equal(parseSchema(adminPartnersBody, { sources: Array.from({ length: 51 }, () => ({ sourceKey: 'x' })) }).ok, false)
  assert.equal(parseSchema(adminNewsletterBody, { action: 'test', email: 'x'.repeat(1025) }).ok, false)
  assert.equal(parseSchema(adminImagesBody, { action: 'replace', eventId: 'e1', url: 'x'.repeat(5001) }).ok, false)
  // Coerced-id routes keep accepting the numeric ids the handlers String().
  assert.equal(parseSchema(adminVenuesBody, { kind: 'report', id: 7, action: 'dismiss' }).ok, true)
  assert.equal(parseSchema(adminCommunityBody, { id: 7, action: 'reject', note: null }).ok, true)
})

test('admin partners: schema-failure message distinguishes sources from other fields', () => {
  const goodSources = [{ sourceKey: 'ticketmaster', hostPatterns: ['example.com'] }]
  // Sources fine, another field at fault — must not blame the sources.
  assert.equal(
    adminPartnersSchemaError({ email: 'p@example.com', name: 'x'.repeat(301), sources: goodSources }),
    'Check the partner details and try again',
  )
  assert.equal(
    adminPartnersSchemaError({ email: 'p@example.com', sources: goodSources, admin: true }),
    'Check the partner details and try again',
  )
  // Sources at fault, other fields fine.
  assert.equal(
    adminPartnersSchemaError({ email: 'p@example.com', sources: Array.from({ length: 51 }, () => ({ sourceKey: 'x' })) }),
    'Check the sources and try again',
  )
  assert.equal(
    adminPartnersSchemaError({ email: 'p@example.com', sources: [{ sourceKey: 'x', hostPatterns: [], admin: true }] }),
    'Check the sources and try again',
  )
  // Both at fault, and a non-object body.
  assert.equal(
    adminPartnersSchemaError({ name: 'x'.repeat(301), sources: 'nope' }),
    'Check the sources and partner details and try again',
  )
  assert.equal(adminPartnersSchemaError(null), 'Check the partner details and try again')
})

test('admin: query schemas strip unknown keys', () => {
  const preview = parseSchema(adminEmailPreviewQuery, { id: 'S4', format: 'text', utm_source: 'x' })
  assert.equal(preview.ok, true)
  if (preview.ok) assert.equal('utm_source' in preview.data, false)
  assert.equal(parseSchema(adminOpsQuery, { decided: 'd1' }).ok, true)
  assert.equal(parseSchema(adminTrustQuery, { count: '1' }).ok, true)
  assert.equal(parseSchema(adminTrustQuery, { count: 'x'.repeat(11) }).ok, false)
})

test('admin wiring: every admin route parses through its schema; digest takes no input', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const wiring: Array<[string, string]> = [
    ['../app/api/admin/community/route.ts', 'adminCommunityBody'],
    ['../app/api/admin/emails/preview/route.ts', 'adminEmailPreviewQuery'],
    ['../app/api/admin/emails/test/route.ts', 'adminEmailTestBody'],
    ['../app/api/admin/images/route.ts', 'adminImagesBody'],
    ['../app/api/admin/intel/route.ts', 'adminIntelBody'],
    ['../app/api/admin/local/route.ts', 'adminLocalBody'],
    ['../app/api/admin/metrics/spend/route.ts', 'adminSpendBody'],
    ['../app/api/admin/newsletter/route.ts', 'adminNewsletterBody'],
    ['../app/api/admin/ops/route.ts', 'adminOpsBody'],
    ['../app/api/admin/partners/route.ts', 'adminPartnersBody'],
    ['../app/api/admin/promotions/route.ts', 'adminPromotionsBody'],
    ['../app/api/admin/trust/route.ts', 'adminTrustBody'],
    ['../app/api/admin/venues/route.ts', 'adminVenuesBody'],
  ]
  for (const [rel, schema] of wiring) {
    assert.match(read(rel), new RegExp(`parseSchema\\(${schema}`), `${rel} parses through ${schema}`)
  }
  // POST /api/admin/digest reads no body and GET takes no params, so it
  // deliberately has no schema; pin that it stays input-free.
  const digest = read('../app/api/admin/digest/route.ts')
  assert.ok(!digest.includes('req.json') && !digest.includes('searchParams'), 'admin/digest stays input-free')
})

test('password-change body: shared strict schema, null is a refusal not a throw', () => {
  assert.equal(parseSchema(passwordChangeBody, { current: 'old-pass-1', next: 'new-pass-2' }).ok, true)
  assert.equal(parseSchema(passwordChangeBody, { current: 'old-pass-1', next: 'new-pass-2', confirm: 'new-pass-2' }).ok, true)
  assert.equal(parseSchema(passwordChangeBody, { current: 'old-pass-1', next: 'new-pass-2', confirm: null }).ok, false)
  // The web door used to dereference a null body and throw; both
  // doors now answer the same 400 for every malformed shape.
  assert.equal(parseSchema(passwordChangeBody, null).ok, false)
  assert.equal(parseSchema(passwordChangeBody, {}).ok, false)
  assert.equal(parseSchema(passwordChangeBody, { current: null, next: 'new-pass-2' }).ok, false)
  assert.equal(parseSchema(passwordChangeBody, { current: 'old-pass-1', next: null }).ok, false)
  assert.equal(parseSchema(passwordChangeBody, { current: 'old-pass-1', next: 'new-pass-2', isAdmin: true }).ok, false)
})
