import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  LEGACY_EXPLAINER_SEEN_KEY,
  SURFACE_LINES,
  exampleCardVisible,
  exampleDismissedKey,
  explainerMayShow,
  explainerSeenKey,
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

test('N11: a legacy global seeing also spends the explainer', () => {
  assert.equal(LEGACY_EXPLAINER_SEEN_KEY, 'vp-planning-explainer-v1')
  assert.equal(explainerMayShow(false, false), true)
  assert.equal(explainerMayShow(true, false), false)
  assert.equal(explainerMayShow(false, true), false, 'the pre-N11 global flag must not resurrect the explainer')
})

test('N11: every surface renders the explainer component with its own surface', () => {
  const saved = read('../components/saved-board.tsx')
  const itinerary = read('../app/itinerary/page.tsx')
  const together = read('../app/together/together-home.tsx')
  const explainer = read('../components/planning-explainer.tsx')
  assert.ok(saved.includes('<PlanningExplainer surface="saved" />'), 'Saved leads with its own line')
  assert.ok(itinerary.includes('<PlanningExplainer surface="itinerary" />'), 'Itinerary leads with its own line')
  assert.ok(together.includes('<PlanningExplainer surface="together" />'), 'Together leads with its own line')
  assert.ok(explainer.includes('SURFACE_LINES[surface]'), 'the own line renders from the shared table')
  assert.ok(explainer.includes('explainerSeenKey(userId)'), 'the seen flag is written per account at showing time')
  assert.ok(explainer.includes("localStorage.setItem(explainerSeenKey(userId), 'seen')"), 'the first showing spends the once')
})

// Audit v3 N12 — example content collapses to one dismissible card per
// surface, removed permanently by the first real item or by dismissal.

test('N12: the example card shows only with no real item and no dismissal', () => {
  assert.equal(exampleCardVisible(false, false), true)
  assert.equal(exampleCardVisible(true, false), false, 'the first real save/stop/plan removes the card from the data itself')
  assert.equal(exampleCardVisible(false, true), false, 'dismissal removes the card')
  assert.equal(exampleCardVisible(true, true), false)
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
  assert.ok(card.includes('exampleCardVisible(hasRealItem, dismissed)'), 'the card itself enforces the data + dismissal rule')
  assert.ok(card.includes("localStorage.setItem(exampleDismissedKey(userId, surface), 'dismissed')"), 'dismissal persists per account and surface')
  assert.ok(itinerary.includes('See how a plan looks — tap to clear'), 'Itinerary carries the audit invitation wording')
  assert.ok(together.includes('See how a plan looks — tap to clear'), 'Together carries the audit invitation wording')
})
