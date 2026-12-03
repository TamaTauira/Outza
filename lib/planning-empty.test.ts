import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  LEGACY_EXPLAINER_SEEN_KEY,
  SURFACE_LINES,
  exampleCardVisible,
  exampleDismissedKey,
  exampleHasRealKey,
  explainerMayShow,
  explainerSeenKey,
  explainerShouldShow,
} from './planning-empty'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// Audit v3 N11 — one line per surface, and the shared explainer only
// on the first surface a member ever sees empty.

test('N11: each surface leads with its own exact line', () => {
  assert.equal(SURFACE_LINES.saved, 'Everything you bookmark lives here.')
  assert.equal(SURFACE_LINES.itinerary, 'Your day, stop by stop.')
  assert.equal(SURFACE_LINES.together, 'Plan it with your crew — shortlist, vote, share.')
})

test('N11: the explainer seen key is per account and the SAME for every surface', () => {
  // One key per account, no surface segment: seeing the explainer on
  // any one surface spends it for all three — that sameness is the rule.
  assert.equal(explainerSeenKey('user-a'), 'vp-planning-explainer-v2:user:user-a')
  assert.equal(explainerSeenKey('user-b'), 'vp-planning-explainer-v2:user:user-b')
  assert.notEqual(explainerSeenKey('user-a'), explainerSeenKey('user-b'), 'accounts never share a seen flag on one device')
  assert.equal(explainerSeenKey(null), 'vp-planning-explainer-v2:guest', 'signed-out visitors get the guest bucket, not a global key')
})

test('N11/D3: the legacy global flag spends ONLY the guest bucket, never a signed-in account', () => {
  assert.equal(LEGACY_EXPLAINER_SEEN_KEY, 'vp-planning-explainer-v1')
  assert.equal(explainerMayShow(false, false, true), true)
  assert.equal(explainerMayShow(false, false, false), true)
  assert.equal(explainerMayShow(true, false, true), false, 'the per-account v2 spend always suppresses')
  assert.equal(explainerMayShow(true, false, false), false)
  assert.equal(explainerMayShow(false, true, true), false, 'guest bucket: a legacy global seeing spends the showing')
  assert.equal(explainerMayShow(false, true, false), true, 'signed-in: the legacy global flag must NOT cross accounts — the account v2 key alone governs')
})

test('N11/D1: the explainer is not shown or spent before the surface data has loaded', () => {
  // ready=false is the not-yet-synced initial render (useSaved /
  // useItinerary still hold their initial empty arrays): even an
  // otherwise-allowed member must not spend their one showing there.
  assert.equal(explainerShouldShow(false, false, false, false), false, 'not spent before loaded, even when unseen')
  assert.equal(explainerShouldShow(false, false, false, true), false, 'not spent before loaded for the guest bucket either')
  assert.equal(explainerShouldShow(true, false, false, false), true, 'once loaded and genuinely empty, the showing may happen')
  assert.equal(explainerShouldShow(true, true, false, false), false, 'once loaded, a spent account still never re-shows')
  assert.equal(explainerShouldShow(true, false, true, false), true, 'once loaded, a signed-in account ignores the legacy flag (D3)')
})

test('N11/D1: surfaces pass a loaded/ready signal and the explainer spends only through it', () => {
  const saved = read('../components/saved-board.tsx')
  const itinerary = read('../app/itinerary/page.tsx')
  const together = read('../app/together/together-home.tsx')
  const explainer = read('../components/planning-explainer.tsx')
  const savedLib = read('./saved.ts')
  const itineraryLib = read('./itinerary.ts')
  assert.ok(savedLib.includes('loaded }'), 'useSaved exposes a loaded signal once its first sync lands')
  assert.ok(itineraryLib.includes('loaded }'), 'useItinerary exposes a loaded signal once its first sync lands')
  assert.ok(saved.includes('loaded: savedLoaded'), 'SavedBoard reads the loaded signal from useSaved')
  assert.ok(itinerary.includes('loaded: itineraryLoaded'), 'Itinerary reads the loaded signal from useItinerary')
  assert.ok(saved.includes('<PlanningExplainer surface="saved" ready={savedLoaded} />'), 'Saved passes its loaded signal to the explainer')
  assert.ok(itinerary.includes('<PlanningExplainer surface="itinerary" ready={itineraryLoaded} />'), 'Itinerary passes its loaded signal to the explainer')
  assert.ok(together.includes('<PlanningExplainer surface="together" ready={plans !== null} />'), 'Together passes its fetch-resolved signal to the explainer')
  assert.ok(explainer.includes('explainerShouldShow(ready, seenScoped, seenLegacy, !userId)'), 'the spend decision is gated on ready')
  assert.ok(explainer.includes("localStorage.setItem(explainerSeenKey(userId), 'seen')"), 'the first genuine showing spends the once')
})

test('N11: every surface renders the explainer component with its own surface', () => {
  const saved = read('../components/saved-board.tsx')
  const itinerary = read('../app/itinerary/page.tsx')
  const together = read('../app/together/together-home.tsx')
  const explainer = read('../components/planning-explainer.tsx')
  assert.ok(saved.includes('<PlanningExplainer surface="saved"'), 'Saved leads with its own line')
  assert.ok(itinerary.includes('<PlanningExplainer surface="itinerary"'), 'Itinerary leads with its own line')
  assert.ok(together.includes('<PlanningExplainer surface="together"'), 'Together leads with its own line')
  assert.ok(explainer.includes('SURFACE_LINES[surface]'), 'the own line renders from the shared table')
  assert.ok(explainer.includes('explainerSeenKey(userId)'), 'the seen flag is written per account at showing time')
})

// Audit v3 N12 — example content collapses to one dismissible card per
// surface, removed permanently by the first real item or by dismissal.

test('N12: the example card shows only with no real item, no dismissal and no latch', () => {
  assert.equal(exampleCardVisible(false, false), true)
  assert.equal(exampleCardVisible(false, false, false), true)
  assert.equal(exampleCardVisible(true, false), false, 'the first real save/stop/plan removes the card from the data itself')
  assert.equal(exampleCardVisible(false, true), false, 'dismissal removes the card')
  assert.equal(exampleCardVisible(true, true), false)
})

test('N12/D2: once a real item has been seen, the example NEVER returns when the list empties again', () => {
  // The latch is the third gate: hasRealItem is false again (the last
  // item was removed) and there is no dismissal, yet the card stays gone.
  assert.equal(exampleCardVisible(false, false, true), false, 'latched: removing the last real item does not resurrect the example')
  assert.equal(exampleCardVisible(true, false, true), false)
  assert.equal(exampleCardVisible(false, true, true), false)
})

test('N12/D2: the has-real latch key is per account AND per surface, in the example-card namespace', () => {
  assert.equal(exampleHasRealKey('user-a', 'saved'), 'vp-example-card-v1:user:user-a:saved:has-real')
  assert.notEqual(exampleHasRealKey('user-a', 'saved'), exampleHasRealKey('user-a', 'itinerary'), 'latching one surface leaves the others')
  assert.notEqual(exampleHasRealKey('user-a', 'saved'), exampleHasRealKey('user-b', 'saved'), 'accounts never share a latch on one device')
  assert.notEqual(exampleHasRealKey('user-a', 'saved'), exampleDismissedKey('user-a', 'saved'), 'the latch is distinct from the dismissal flag')
  assert.equal(exampleHasRealKey(null, 'together'), 'vp-example-card-v1:guest:together:has-real')
})

test('N12/D2: the latch is set from real data observed BEFORE the empty-branch gating', () => {
  const saved = read('../components/saved-board.tsx')
  const itinerary = read('../app/itinerary/page.tsx')
  const together = read('../app/together/together-home.tsx')
  const card = read('../components/example-card.tsx')
  // The observers sit at board/page level, fed by the parent data, so
  // they can observe hasRealItem === true — inside the empty branches
  // (where the cards render) it is always false and could never latch.
  assert.ok(saved.includes('<ExampleCardLatch surface="saved" hasRealItem={saved.length > 0}'), 'Saved latch observes the board real save list')
  assert.ok(itinerary.includes('<ExampleCardLatch surface="itinerary" hasRealItem={arranged.length > 0}'), 'Itinerary latch observes the page real stops, outside the empty branch')
  assert.ok(together.includes('<ExampleCardLatch surface="together" hasRealItem={plans !== null && plans.length > 0}'), 'Together latch observes the page real plans, outside the empty branch')
  assert.ok(card.includes("localStorage.setItem(exampleHasRealKey(userId, surface), 'seen')"), 'observing a real item persists the latch per account and surface')
  assert.ok(card.includes('exampleCardVisible(hasRealItem, dismissed, hasHadRealItem)'), 'the card itself enforces the data + dismissal + latch rule')
})

test('N12: dismissal keys are per account AND per surface', () => {
  assert.equal(exampleDismissedKey('user-a', 'saved'), 'vp-example-card-v1:user:user-a:saved')
  assert.notEqual(exampleDismissedKey('user-a', 'saved'), exampleDismissedKey('user-a', 'itinerary'), 'clearing one surface leaves the others')
  assert.notEqual(exampleDismissedKey('user-a', 'saved'), exampleDismissedKey('user-b', 'saved'), 'accounts never share a dismissal on one device')
  assert.equal(exampleDismissedKey(null, 'together'), 'vp-example-card-v1:guest:together')
})

test('N12: each surface renders exactly one example card, fed by its real data', () => {
  const collections = read('../components/collections-panel.tsx')
  const itinerary = read('../app/itinerary/page.tsx')
  const together = read('../app/together/together-home.tsx')
  const card = read('../components/example-card.tsx')
  assert.ok(collections.includes('<ExampleCard surface="saved" hasRealItem={hasRealSaves}'), 'Saved examples collapse into the one card, gated on real saves')
  assert.ok(itinerary.includes('<ExampleCard surface="itinerary" hasRealItem={arranged.length > 0}'), 'Itinerary examples collapse into the one card, gated on real stops')
  assert.ok(together.includes('<ExampleCard surface="together" hasRealItem={plans.length > 0}'), 'Together examples collapse into the one card, gated on real plans')
  assert.ok(card.includes("localStorage.setItem(exampleDismissedKey(userId, surface), 'dismissed')"), 'dismissal persists per account and surface')
  assert.ok(itinerary.includes('See how a plan looks — tap to clear'), 'Itinerary carries the audit invitation wording')
  assert.ok(together.includes('See how a plan looks — tap to clear'), 'Together carries the audit invitation wording')
})
