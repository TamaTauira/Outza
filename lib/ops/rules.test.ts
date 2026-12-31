import assert from 'node:assert/strict'
import test from 'node:test'
import { undoAllowed } from './undo'
import { safetyHoldFamilyKey, shouldResolveExisting, ruleClaim, ruleDuplicateFlagged, ruleDuplicateReview, ruleEventReport, ruleExpiredHidden, ruleHeldEvent, ruleMissingCoords, ruleTimeConflict, ruleVenueProfile, sourceFromUrl, timeConflictIdentity, countRepeatTimeConflicts, timeConflictDigestSuppression } from './rules'
import { DEFAULT_THRESHOLDS } from './types'

const day = 24 * 60 * 60 * 1000

test('expired listings close and upcoming ones wait', () => {
  assert.equal(ruleExpiredHidden({ past: true }).outcome, 'act')
  assert.equal(ruleExpiredHidden({ past: false }).outcome, 'skip')
})

test('missing coordinates geocode, then a suburb centroid after three failures', () => {
  const placed = ruleMissingCoords({ hasPin: false, geocoded: { lat: -33.87, lng: 151.2 }, failures: 0, centroid: null })
  assert.equal(placed.outcome, 'act')
  if (placed.outcome === 'act') assert.equal(placed.action, 'set-coords')
  const again = ruleMissingCoords({ hasPin: false, geocoded: null, failures: 1, centroid: { lat: 1, lng: 1 } })
  assert.equal(again.outcome, 'skip')
  const centroid = ruleMissingCoords({ hasPin: false, geocoded: null, failures: 3, centroid: { lat: -33.88, lng: 151.18 } })
  assert.equal(centroid.outcome, 'act')
  if (centroid.outcome === 'act') {
    assert.equal(centroid.action, 'set-centroid')
    assert.match(centroid.reason, /centroid/)
  }
  const stuck = ruleMissingCoords({ hasPin: false, geocoded: null, failures: 3, centroid: null })
  assert.equal(stuck.outcome, 'act')
  if (stuck.outcome === 'act') assert.equal(stuck.action, 'close-audit')
  const stuckPromoted = ruleMissingCoords({ hasPin: false, geocoded: null, failures: 3, centroid: null, promoted: true })
  assert.equal(stuckPromoted.outcome, 'digest')
  // Promoted venues stay with a person even when a placement exists.
  assert.equal(ruleMissingCoords({ hasPin: false, geocoded: { lat: -33.87, lng: 151.2 }, failures: 0, centroid: null, promoted: true }).outcome, 'digest')
  assert.equal(ruleMissingCoords({ hasPin: false, geocoded: null, failures: 3, centroid: { lat: -33.88, lng: 151.18 }, promoted: true }).outcome, 'digest')
})

test('time conflicts prefer the ticket host, then the newer source', () => {
  assert.equal(sourceFromUrl('https://events.humanitix.com/trivia'), 'humanitix')
  const host = ruleTimeConflict({
    kind: 'sources',
    ticketUrl: 'https://www.moshtix.com.au/v2/event/abc',
    sources: [{ source: 'moshtix', refreshedAt: '2026-11-01T00:00:00.000Z' }, { source: 'eventbrite', refreshedAt: '2026-11-20T00:00:00.000Z' }],
  })
  assert.equal(host.outcome, 'act')
  if (host.outcome === 'act') assert.match(host.reason, /moshtix/)
  const newer = ruleTimeConflict({
    kind: 'sources',
    sources: [
      { source: 'oztix', refreshedAt: '2026-11-01T00:00:00.000Z' },
      { source: 'humanitix', refreshedAt: '2026-11-20T00:00:00.000Z' },
    ],
  })
  assert.equal(newer.outcome, 'act')
  if (newer.outcome === 'act') assert.ok(newer.confidence >= DEFAULT_THRESHOLDS.timeConflict)
  const close = ruleTimeConflict({
    kind: 'sources',
    sources: [
      { source: 'oztix', refreshedAt: '2026-11-20T00:00:00.000Z' },
      { source: 'humanitix', refreshedAt: '2026-11-20T01:00:00.000Z' },
    ],
  })
  // Low-confidence disagreement: both buttons closed the flag and kept
  // the listing, so the bot closes it the same way.
  assert.equal(close.outcome, 'act')
  if (close.outcome === 'act') {
    assert.equal(close.action, 'close-audit')
    assert.equal(close.patch, undefined)
  }
  const hours = ruleTimeConflict({ kind: 'hours', sources: [] })
  assert.equal(hours.outcome, 'act')
  if (hours.outcome === 'act') assert.equal(hours.action, 'close-audit')
  const noTimes = ruleTimeConflict({ kind: 'sources', sources: [{ source: 'oztix', refreshedAt: null }] })
  assert.equal(noTimes.outcome, 'act')
  if (noTimes.outcome === 'act') assert.equal(noTimes.action, 'close-audit')
})

test('a repeatedly dismissed identical time conflict surfaces in the digest instead of closing unseen', () => {
  const base = {
    kind: 'sources' as const,
    ticketUrl: 'https://www.ticketmaster.com.au/event/abc',
    sources: [{ source: 'ticketmaster', refreshedAt: '2026-12-30T00:00:00.000Z' }],
  }
  // First, second and third sightings still auto-close as before.
  for (const repeatCount of [0, 1, 2]) {
    const ruling = ruleTimeConflict({ ...base, repeatCount })
    assert.equal(ruling.outcome, 'act', `repeatCount ${repeatCount} should still act`)
  }
  // Three prior identical dismissals in 7 days: a person decides.
  for (const repeatCount of [3, 16]) {
    const ruling = ruleTimeConflict({ ...base, repeatCount })
    assert.equal(ruling.outcome, 'digest', `repeatCount ${repeatCount} should reach the digest`)
    if (ruling.outcome === 'digest') {
      assert.equal(ruling.approveAction, 'close-audit')
      assert.equal(ruling.declineAction, 'leave-open')
      assert.match(ruling.summary, new RegExp(`${repeatCount} times`))
    }
  }
  // The hours flavour is not exempt: a repeat dissenter surfaces too.
  assert.equal(ruleTimeConflict({ kind: 'hours', sources: [], repeatCount: 3 }).outcome, 'digest')
  // No repeatCount supplied keeps the original behaviour exactly.
  assert.equal(ruleTimeConflict(base).outcome, 'act')
})

test('owner-protected duplicates stay separate unless both are promoted', () => {
  const kept = ruleDuplicateFlagged({ primaryPromoted: true, otherPromoted: false })
  assert.equal(kept.outcome, 'act')
  if (kept.outcome === 'act') assert.equal(kept.action, 'keep-both')
  const both = ruleDuplicateFlagged({ primaryPromoted: true, otherPromoted: true })
  assert.equal(both.outcome, 'digest')
})

test('duplicate review uses the confidence thresholds', () => {
  const link = ruleDuplicateReview({ score: 0.93 })
  assert.equal(link.outcome, 'act')
  if (link.outcome === 'act') assert.equal(link.action, 'link-duplicate')
  const dismiss = ruleDuplicateReview({ score: 0.1 })
  assert.equal(dismiss.outcome, 'act')
  if (dismiss.outcome === 'act') assert.equal(dismiss.action, 'dismiss-duplicate')
  assert.equal(ruleDuplicateReview({ score: 0.5 }).outcome, 'digest')
  // No score and no deterministic verdict: wait for a later run.
  assert.equal(ruleDuplicateReview({ score: null }).outcome, 'skip')
})

test('duplicate review: a gone primary dismisses the flag', () => {
  const gone = ruleDuplicateReview({ score: null, primaryGone: true })
  assert.equal(gone.outcome, 'act')
  if (gone.outcome === 'act') assert.equal(gone.action, 'dismiss-duplicate')
  const goneScored = ruleDuplicateReview({ score: 0.99, primaryGone: true })
  assert.equal(goneScored.outcome, 'act')
  if (goneScored.outcome === 'act') assert.equal(goneScored.action, 'dismiss-duplicate')
})

test('duplicate review: model failure falls back to the deterministic matcher', () => {
  const detLink = ruleDuplicateReview({ score: null, det: { action: 'link', confidence: 96 } })
  assert.equal(detLink.outcome, 'act')
  if (detLink.outcome === 'act') assert.equal(detLink.action, 'link-duplicate')
  // The corroborate band (review at 85+) is link-grade on the fallback too.
  const detCorroborated = ruleDuplicateReview({ score: null, det: { action: 'review', confidence: 90 } })
  assert.equal(detCorroborated.outcome, 'act')
  if (detCorroborated.outcome === 'act') assert.equal(detCorroborated.action, 'link-duplicate')
  const detSeparate = ruleDuplicateReview({ score: null, det: { action: 'separate', confidence: 15 } })
  assert.equal(detSeparate.outcome, 'act')
  if (detSeparate.outcome === 'act') assert.equal(detSeparate.action, 'dismiss-duplicate')
  // Grey-zone deterministic verdict: retry the model; only repeated
  // failure across two days goes to a person.
  assert.equal(ruleDuplicateReview({ score: null, det: { action: 'review', confidence: 75 }, modelFailedDays: 1 }).outcome, 'skip')
  assert.equal(ruleDuplicateReview({ score: null, det: { action: 'review', confidence: 75 }, modelFailedDays: 2 }).outcome, 'digest')
  assert.equal(ruleDuplicateReview({ score: null, det: null, modelFailedDays: 3 }).outcome, 'digest')
})

test('duplicate review: an unreadable flag digests with honest copy, not a two-day failure claim', () => {
  const unreadable = ruleDuplicateReview({ score: null, det: null, scoreNotAttempted: true })
  assert.equal(unreadable.outcome, 'digest')
  if (unreadable.outcome === 'digest') {
    assert.doesNotMatch(unreadable.summary, /two separate days/)
    assert.match(unreadable.summary, /No score was attempted/)
    assert.match(unreadable.reason, /no score was attempted/i)
    // No link can be approved without a named listing: both actions close
    // the flag, so Approve can never silently do nothing.
    assert.equal(unreadable.approveAction, 'dismiss-duplicate')
    assert.equal(unreadable.declineAction, 'dismiss-duplicate')
  }
  // The genuine repeated-failure path keeps its two-day wording.
  const failed = ruleDuplicateReview({ score: null, det: null, modelFailedDays: 2 })
  assert.equal(failed.outcome, 'digest')
  if (failed.outcome === 'digest') assert.match(failed.summary, /two separate days/)
})

test('duplicate review: scored pairs need the two scorers to agree', () => {
  const agree = ruleDuplicateReview({ score: 0.95, det: { action: 'link', confidence: 98 } })
  assert.equal(agree.outcome, 'act')
  if (agree.outcome === 'act') assert.equal(agree.action, 'link-duplicate')
  const agreeReview = ruleDuplicateReview({ score: 0.95, det: { action: 'review', confidence: 90 } })
  assert.equal(agreeReview.outcome, 'act')
  const agreeDismiss = ruleDuplicateReview({ score: 0.1, det: { action: 'separate', confidence: 20 } })
  assert.equal(agreeDismiss.outcome, 'act')
  if (agreeDismiss.outcome === 'act') assert.equal(agreeDismiss.action, 'dismiss-duplicate')
  // Direction conflict in either direction stays with a person.
  assert.equal(ruleDuplicateReview({ score: 0.95, det: { action: 'separate', confidence: 20 } }).outcome, 'digest')
  assert.equal(ruleDuplicateReview({ score: 0.1, det: { action: 'link', confidence: 98 } }).outcome, 'digest')
  // A decisive model score with an unsure deterministic verdict stays too.
  assert.equal(ruleDuplicateReview({ score: 0.95, det: { action: 'review', confidence: 75 } }).outcome, 'digest')
  assert.equal(ruleDuplicateReview({ score: 0.1, det: { action: 'review', confidence: 75 } }).outcome, 'digest')
  // A mid-band model score stays regardless of the deterministic verdict.
  assert.equal(ruleDuplicateReview({ score: 0.5, det: { action: 'link', confidence: 98 } }).outcome, 'digest')
})

test('duplicate review: a protected listing in the pair always stays with a person', () => {
  assert.equal(ruleDuplicateReview({ score: 0.99, det: { action: 'link', confidence: 99 }, protectedPair: true }).outcome, 'digest')
  assert.equal(ruleDuplicateReview({ score: null, det: { action: 'link', confidence: 99 }, protectedPair: true }).outcome, 'digest')
  assert.equal(ruleDuplicateReview({ score: 0.05, det: { action: 'separate', confidence: 10 }, protectedPair: true }).outcome, 'digest')
})

test('held listings: rallies stay hidden, ordinary classes publish, harm is high risk', () => {
  const rally = ruleHeldEvent({ title: 'Genocide Protest Every Single Day', past: false })
  assert.equal(rally.outcome, 'act')
  if (rally.outcome === 'act') {
    assert.equal(rally.action, 'keep-hidden')
    assert.equal(rally.highRisk, undefined)
  }
  const pottery = ruleHeldEvent({ title: 'Kids pottery wheel classes', description: 'Two hours at the wheel with clay and a kiln firing later.', past: false })
  assert.equal(pottery.outcome, 'act')
  if (pottery.outcome === 'act') assert.equal(pottery.action, 'publish')
  const trivia = ruleHeldEvent({ title: 'Tavern Trivia', description: 'Teams of four from seven, with the kitchen open the whole night.', past: false })
  if (trivia.outcome === 'act') assert.equal(trivia.action, 'publish')
  const harm = ruleHeldEvent({ title: 'Town hall', description: 'Bring nylon cable ties to restrain and arrest people.', past: false })
  assert.equal(harm.outcome, 'act')
  if (harm.outcome === 'act') assert.equal(harm.highRisk, true)
  const past = ruleHeldEvent({ title: 'Genocide Protest Every Single Day', past: true })
  if (past.outcome === 'act') assert.equal(past.action, 'close-past')
  const unsure = ruleHeldEvent({ title: 'Something odd', description: 'A long enough description that is not junk and not a class.', past: false, ai: { label: 'unsure', confidence: 0.4 } })
  assert.equal(unsure.outcome, 'digest')
})

test('safety hold family key: one key per listing, however many occurrence rows', () => {
  const course = safetyHoldFamilyKey({ title: 'YTH — MHFA Youth — Instructor-Led (Face-to-Face) — Sydney', venueName: 'Training Rooms', city: 'Sydney' })

  // Same listing, messier source casing/spacing: same family.
  assert.equal(safetyHoldFamilyKey({ title: '  yth — mhfa youth — instructor-led (face-to-face) — sydney', venueName: 'Training  Rooms', city: 'SYDNEY' }), course)

  // The exact key is pinned: if the basis string or hash ever changes,
  // every stamp already written stops matching and the flood reopens.
  assert.equal(course, 'fam_8d626b5eb1ec0db8b4234308e467567d')
  assert.notEqual(safetyHoldFamilyKey({ title: 'YTH — MHFA Youth — Instructor-Led (Face-to-Face) — Sydney', venueName: null, city: 'Sydney' }), course)

  // A different venue, city or title is a different family.
  assert.notEqual(safetyHoldFamilyKey({ title: 'YTH — MHFA Youth — Instructor-Led (Face-to-Face) — Sydney', venueName: 'Other Rooms', city: 'Sydney' }), course)
  assert.notEqual(safetyHoldFamilyKey({ title: 'YTH — MHFA Youth — Instructor-Led (Face-to-Face) — Sydney', venueName: 'Training Rooms', city: 'Melbourne' }), course)
  assert.notEqual(safetyHoldFamilyKey({ title: 'MMA Rifle Open Days', venueName: 'Training Rooms', city: 'Sydney' }), course)

  // Missing venue still keys stably (online listings).
  assert.equal(safetyHoldFamilyKey({ title: 'Online Safety Briefing', venueName: null, city: 'Sydney' }), safetyHoldFamilyKey({ title: 'Online Safety Briefing', venueName: '', city: 'Sydney' }))
})


test('held listings: title-only form and residents-only classes stay hidden without a model call', () => {
  const form = ruleHeldEvent({ title: 'Stallholder Applications — Riverside Markets', description: 'Applications close Friday.', past: false })
  assert.equal(form.outcome, 'act')
  if (form.outcome === 'act') assert.equal(form.action, 'keep-hidden')
  const residents = ruleHeldEvent({ title: 'Residents Only Christmas Party', description: 'Bring a plate.', past: false })
  assert.equal(residents.outcome, 'act')
  if (residents.outcome === 'act') assert.equal(residents.action, 'keep-hidden')
  // The counterexample: a public fete whose description mentions
  // residents-only parking is NOT title-only, so it is not auto-hidden;
  // with no model verdict it goes to a person.
  const fete = ruleHeldEvent({ title: 'Village Fete', description: 'Stalls, rides and a sausage sizzle. Residents only parking on High Street, public parking at the oval.', past: false })
  assert.notEqual(fete.outcome === 'act' && fete.action === 'keep-hidden', true)
  assert.equal(fete.outcome, 'digest')
})

test('reports follow the source page', () => {
  const cancelled = ruleEventReport({ reason: 'CANCELLED', source: { ok: true, cancelled: true } })
  assert.equal(cancelled.outcome, 'act')
  if (cancelled.outcome === 'act') assert.equal(cancelled.patch?.status, 'CANCELLED')
  const still = ruleEventReport({ reason: 'CANCELLED', source: { ok: true, cancelled: false } })
  if (still.outcome === 'act') assert.match(still.reason, /original/)
  const moved = ruleEventReport({ reason: 'WRONG_DATE', source: { ok: true, date: '2026-12-01' } })
  if (moved.outcome === 'act') assert.equal(moved.action, 'set-date')
  const broken = ruleEventReport({ reason: 'BROKEN_LINK', source: { ok: true, missing: true } })
  if (broken.outcome === 'act') assert.equal(broken.action, 'close-report-resolved')
  assert.equal(ruleEventReport({ reason: 'OTHER', source: null, summary: 'The price looks wrong.' }).outcome, 'digest')
  const dup = ruleEventReport({ reason: 'DUPLICATE', source: null, score: 0.95 })
  if (dup.outcome === 'act') assert.equal(dup.action, 'link-duplicate')
  // An unreadable source retries across days; three failed days dismiss.
  assert.equal(ruleEventReport({ reason: 'WRONG_DATE', source: { ok: false }, readFailures: 1 }).outcome, 'digest')
  const unreadable = ruleEventReport({ reason: 'WRONG_DATE', source: { ok: false }, readFailures: 3 })
  assert.equal(unreadable.outcome, 'act')
  if (unreadable.outcome === 'act') assert.equal(unreadable.action, 'close-report-dismissed')
})

test('claims auto-approve a matching domain and ask unmatched claims for evidence', () => {
  const match = ruleClaim({
    email: 'ada@pottery.example',
    organiserUrls: ['https://pottery.example/classes'],
    emailVerified: false,
    hasEvidence: false,
    dispute: false,
    promoted: false,
    domainMatches: true,
  })
  if (match.outcome === 'act') assert.equal(match.action, 'approve-claim')
  const code = ruleClaim({
    email: 'ada@gmail.com',
    organiserUrls: [],
    emailVerified: true,
    hasEvidence: false,
    dispute: false,
    promoted: false,
    domainMatches: false,
  })
  if (code.outcome === 'act') assert.equal(code.action, 'approve-claim')
  const free = ruleClaim({
    email: 'ada@gmail.com',
    organiserUrls: [],
    emailVerified: false,
    hasEvidence: false,
    dispute: false,
    promoted: false,
    domainMatches: false,
  })
  if (free.outcome === 'act') assert.equal(free.action, 'request-evidence')
  // Evidence-first now covers every unmatched claim, work domains too.
  const workNoEvidence = ruleClaim({
    email: 'ada@pottery.example', organiserUrls: [], emailVerified: false, hasEvidence: false, dispute: false, promoted: false, domainMatches: false,
  })
  if (workNoEvidence.outcome === 'act') assert.equal(workNoEvidence.action, 'request-evidence')
  // Competing claims for the same listing are a dispute in substance:
  // they stay with a person even when the domain matches.
  assert.equal(ruleClaim({
    email: 'ada@pottery.example', organiserUrls: ['https://pottery.example/classes'], emailVerified: false, hasEvidence: false, dispute: false, promoted: false, domainMatches: true, competing: true,
  }).outcome, 'digest')
  // Evidence attached but nothing matching: a person judges the evidence.
  assert.equal(ruleClaim({
    email: 'ada@pottery.example', organiserUrls: [], emailVerified: false, hasEvidence: true, dispute: false, promoted: false, domainMatches: false,
  }).outcome, 'digest')
  assert.equal(ruleClaim({
    email: 'ada@pottery.example', organiserUrls: [], emailVerified: true, hasEvidence: true, dispute: true, promoted: false, domainMatches: true,
  }).outcome, 'digest')
  assert.equal(ruleClaim({
    email: 'ada@pottery.example', organiserUrls: [], emailVerified: true, hasEvidence: true, dispute: false, promoted: true, domainMatches: true,
  }).outcome, 'digest')
})

test('venue profile applies safe fields and holds name changes', () => {
  const hours = ruleVenueProfile({ field: 'hoursNote', verifiedManager: true, imageSuspect: false })
  if (hours.outcome === 'act') assert.equal(hours.action, 'apply-venue-field')
  const name = ruleVenueProfile({ field: 'name', verifiedManager: true, imageSuspect: false })
  assert.equal(name.outcome, 'digest')
  const image = ruleVenueProfile({ field: 'logoUrl', verifiedManager: true, imageSuspect: true })
  // A verified manager owns a suspect image; the act joins the sample pool.
  assert.equal(image.outcome, 'act')
  if (image.outcome === 'act') assert.equal(image.action, 'apply-venue-field')
  // Unverified managers and sensitive fields stay with a person.
  assert.equal(ruleVenueProfile({ field: 'logoUrl', verifiedManager: false, imageSuspect: true }).outcome, 'digest')
  assert.equal(ruleVenueProfile({ field: 'address', verifiedManager: false, imageSuspect: false }).outcome, 'digest')
})

test('the live resolver leaves the backlog alone until it is explicitly allowed', () => {
  const live = new Date('2026-11-25T00:00:00.000Z')
  assert.equal(shouldResolveExisting(new Date(live.getTime() - day), live, false), false)
  assert.equal(shouldResolveExisting(live, live, false), true)
  assert.equal(shouldResolveExisting(new Date(live.getTime() - day), live, true), true)
})

test('undo is open for 30 days and then closed', () => {
  const created = new Date('2026-11-01T00:00:00.000Z')
  assert.equal(undoAllowed(created, null, new Date(created.getTime() + 29 * day)).ok, true)
  assert.equal(undoAllowed(created, null, new Date(created.getTime() + 31 * day)).ok, false)
  assert.equal(undoAllowed(created, created, new Date(created.getTime() + day)).ok, false)
})

test('time-conflict identity is the conflicting times: title/venue/status edits do not reset it', () => {
  const original = 'Kept abc (Old Title). ticketmaster disagreed: time 17:30 vs 17:45. Provenance stays on sources. Nothing was deleted.'
  const retitled = 'Kept abc (New Title — Live!). ticketmaster disagreed: time 17:30 vs 17:45; venue The Old Hall vs The New Hall; status SCHEDULED vs POSTPONED. Provenance stays on sources. Nothing was deleted.'
  assert.equal(timeConflictIdentity(original), 'time:17:30vs17:45')
  assert.equal(timeConflictIdentity(retitled), timeConflictIdentity(original))
  // Kept/dissenting swap and 12-hour shapes are the same disagreement.
  assert.equal(timeConflictIdentity('x disagreed: time 17:45 vs 5:30pm'), timeConflictIdentity(original))
  // End-time conflicts join the identity; a different time is a different disagreement.
  assert.equal(
    timeConflictIdentity('x disagreed: time 17:30 vs 17:45; end 19:00 vs 19:30'),
    'end:19:00vs19:30;time:17:30vs17:45',
  )
  assert.notEqual(timeConflictIdentity('x disagreed: time 18:30 vs 18:45'), timeConflictIdentity(original))
  // No parseable times: flavour fallback, still stable per event.
  assert.equal(timeConflictIdentity('Start outside venue hours'), 'hours')
  assert.equal(timeConflictIdentity('venue A vs venue B'), 'event')
  assert.equal(timeConflictIdentity(null), 'event')
  assert.equal(timeConflictIdentity('time 99:99 vs 17:45'), 'event')
})

test('repeat count windows from dismissal time and matches on identity, not detail text', () => {
  const now = new Date('2026-12-31T00:00:00.000Z')
  const current = 'Kept abc (New Title). ticketmaster disagreed: time 17:30 vs 17:45; venue X vs Y.'
  const rows = [
    // Created 8 days ago, dismissed yesterday: counts (dismissal window).
    { detail: 'Kept abc (Old Title). ticketmaster disagreed: time 17:30 vs 17:45.', createdAt: new Date(now.getTime() - 8 * day), reviewedAt: new Date(now.getTime() - 1 * day) },
    // Dismissed 8 days ago: outside the window.
    { detail: 'Kept abc (Old Title). ticketmaster disagreed: time 17:30 vs 17:45.', createdAt: new Date(now.getTime() - 9 * day), reviewedAt: new Date(now.getTime() - 8 * day) },
    // Different disagreement, dismissed yesterday: does not count.
    { detail: 'Kept abc (Old Title). ticketmaster disagreed: time 18:30 vs 18:45.', createdAt: new Date(now.getTime() - 2 * day), reviewedAt: new Date(now.getTime() - 1 * day) },
    // No reviewedAt stamp: falls back to createdAt.
    { detail: 'Kept abc (Older). brisbanecouncil disagreed: time 5:30pm vs 17:45.', createdAt: new Date(now.getTime() - 2 * day), reviewedAt: null },
  ]
  assert.equal(countRepeatTimeConflicts(rows, current, now), 2)
})

test('dismissals made earlier today count: the repeat window ends at the real now', () => {
  // Red-delta Low: loadAudits used to pass UTC midnight as `now`, so
  // three dismissals today plus a fourth flag today still
  // auto-closed unseen. With the real now they count.
  const now = new Date('2026-12-31T15:00:00.000Z')
  const midnight = new Date('2026-12-31T00:00:00.000Z')
  const current = 'Kept abc (Title). ticketmaster disagreed: time 17:30 vs 17:45.'
  const rows = [1, 2, 3].map((h) => ({
    detail: 'Kept abc (Title). ticketmaster disagreed: time 17:30 vs 17:45.',
    createdAt: new Date(now.getTime() - (h + 1) * 60 * 60 * 1000),
    reviewedAt: new Date(now.getTime() - h * 60 * 60 * 1000),
  }))
  assert.equal(countRepeatTimeConflicts(rows, current, now), 3)
  assert.equal(countRepeatTimeConflicts(rows, current, midnight), 0)
})

test('the resolver passes the real now to the repeat window, not UTC midnight', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('./auto-resolve.ts', import.meta.url), 'utf8')
  assert.ok(source.includes('const dismissedSince = new Date(now.getTime() - 7 * 86_400_000)'))
  assert.equal(source.includes('new Date(today.getTime() - 7 * 86_400_000)'), false)
})

test('event-level digest dedupe: waiting/decided items suppress re-digest across row ids, decline included', () => {
  const now = new Date('2026-12-31T00:00:00.000Z')
  const identity = 'time:17:30vs17:45'
  const item = (over: Record<string, unknown>) => ({
    targetId: 'row-1',
    status: 'OPEN',
    createdAt: new Date(now.getTime() - 2 * day),
    resolvedAt: null,
    payload: { eventId: 'ev1', timeConflictIdentity: identity },
    ...over,
  }) as never
  const ask = { eventId: 'ev1', identity, exceptTargetId: 'row-2', now }
  // A sibling row already waiting: close this surplus row.
  assert.equal(timeConflictDigestSuppression([item({})], ask), 'close-sibling')
  // Owner declined (leave-open) yesterday on a sibling: still suppresses.
  assert.equal(
    timeConflictDigestSuppression([item({ status: 'DECLINED', resolvedAt: new Date(now.getTime() - day) })], ask),
    'close-sibling',
  )
  // Owner approved a sibling recently: suppresses.
  assert.equal(
    timeConflictDigestSuppression([item({ status: 'APPROVED', resolvedAt: new Date(now.getTime() - day) })], ask),
    'close-sibling',
  )
  // This row's own declined item: leave it open, do not re-digest.
  assert.equal(
    timeConflictDigestSuppression(
      [item({ targetId: 'row-2', status: 'DECLINED', resolvedAt: new Date(now.getTime() - day) })],
      ask,
    ),
    'skip-self',
  )
  // Decided 31 days ago: window passed, digest again.
  assert.equal(
    timeConflictDigestSuppression(
      [item({ status: 'DECLINED', createdAt: new Date(now.getTime() - 40 * day), resolvedAt: new Date(now.getTime() - 31 * day) })],
      ask,
    ),
    null,
  )
  // A different disagreement or a different event does not suppress.
  assert.equal(
    timeConflictDigestSuppression([item({ payload: { eventId: 'ev1', timeConflictIdentity: 'time:18:30vs18:45' } })], ask),
    null,
  )
  assert.equal(
    timeConflictDigestSuppression([item({ payload: { eventId: 'ev2', timeConflictIdentity: identity } })], ask),
    null,
  )
  // Legacy item without a recorded identity matches on event alone.
  assert.equal(
    timeConflictDigestSuppression([item({ payload: { eventId: 'ev1' } })], ask),
    'close-sibling',
  )
  // Hours-flavour digest copy names the right disagreement.
  const hours = ruleTimeConflict({ kind: 'hours', sources: [], repeatCount: 3 })
  assert.equal(hours.outcome, 'digest')
  if (hours.outcome === 'digest') assert.match(hours.summary, /venue-hours disagreement/)
})
