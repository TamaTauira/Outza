import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { firstHomeStayActive, gateSkipKey, isGateBreakPath, isGateDismissed, markGateDismissed, noteRoute, shouldPresentGate } from './profile-gate-logic'

// The gate must present as a modal Radix dialog layer — the same primitive
// as the event peek and the sheets. Rendered inline (as it originally
// was), it sat outside every Radix layer: a modal dialog beneath it sets
// `pointer-events: none` on <body> and re-enables only its own layer, so
// the gate painted on top (z-[100]) but every tap fell through to the
// dialog underneath — its Skip button was untappable whenever the gate
// presented over the peek — and the dialog's focus trap pulled focus out
// of the gate's fields (audit v2, Batch B follow-up). As the top layer of
// the stack, the gate hit-tests and holds focus correctly, and the layer
// beneath is paused — preserved, not dismissed — until the gate goes.
test('profile gate presents as a modal Radix dialog layer', () => {
  const gate = readFileSync(new URL('../components/profile-gate.tsx', import.meta.url), 'utf8')
  assert.match(gate, /DialogPrimitive\.Root key=\{layerEpoch\} open/)
  assert.match(gate, /DialogPrimitive\.Portal/)
  assert.match(gate, /DialogPrimitive\.Overlay className="fixed inset-0 z-\[100\] bg-black\/60 backdrop-blur-sm"/)
  assert.match(gate, /DialogPrimitive\.Content/)
})

// The gate closes only via its own buttons (Skip / Save and Continue /
// Sign out instead). Radix's own dismissal paths — escape key and
// outside interactions — must stay suppressed, or the layer machinery
// would add ways to dismiss the gate that it never had. The inline
// pointer-events override keeps the gate itself hit-testable in every
// layer order (the layer machinery only enables the topmost modal
// layer; the gate must never be the inert one).
test('profile gate suppresses Radix dismissal paths', () => {
  const gate = readFileSync(new URL('../components/profile-gate.tsx', import.meta.url), 'utf8')
  assert.match(gate, /onEscapeKeyDown=\{\(e\) => e\.preventDefault\(\)\}/)
  assert.match(gate, /onPointerDownOutside=\{\(e\) => e\.preventDefault\(\)\}/)
  assert.match(gate, /onInteractOutside=\{\(e\) => e\.preventDefault\(\)\}/)
  assert.match(gate, /style=\{\{ pointerEvents: 'auto' \}\}/)
  assert.doesNotMatch(gate, /modal=\{false\}/)
})

// Layers are mount-ordered, and the gate persists across soft
// navigations while layers like the intercepting-route peek mount on
// navigation — including Back/Forward. On a route change the gate must
// re-mount its layer last (keyed remount, deferred past the navigation
// commit), or a layer mounted after it takes the top slot and the
// original defect returns in that order.
test('profile gate re-mounts its layer last on route change', () => {
  const gate = readFileSync(new URL('../components/profile-gate.tsx', import.meta.url), 'utf8')
  assert.match(gate, /key=\{layerEpoch\}/)
  assert.match(gate, /setLayerEpoch\(\(n\) => n \+ 1\)/)
})

// C6 (Ruthless Audit v3): the gate ambushed a fresh member mid-task —
// it presented the moment its check resolved, on an event page, as
// the top modal layer, so the member's taps on Plan, Save and the
// city picker landed on the profile card instead, and the save they
// had tapped never landed. The presentation rules in
// lib/profile-gate-logic.ts are the fix: a natural break only.

test('profile gate presents only at the home-page natural break', () => {
  const base = { needed: true, dismissed: false, pathname: '/', firstStay: true, otherLayerOpen: false }
  assert.equal(shouldPresentGate(base), true)
  assert.equal(shouldPresentGate({ ...base, pathname: '/events/abc' }), false)
  assert.equal(shouldPresentGate({ ...base, pathname: '/local' }), false)
  assert.equal(shouldPresentGate({ ...base, pathname: '/saved' }), false)
  assert.equal(shouldPresentGate({ ...base, pathname: null }), false)
  assert.equal(shouldPresentGate({ ...base, needed: false }), false)
  assert.equal(shouldPresentGate({ ...base, firstStay: false }), false)
  assert.equal(isGateBreakPath('/'), true)
  assert.equal(isGateBreakPath('/events/abc'), false)
  assert.equal(isGateBreakPath(undefined), false)
})

test('profile gate never presents over another open layer', () => {
  assert.equal(shouldPresentGate({ needed: true, dismissed: false, pathname: '/', firstStay: true, otherLayerOpen: true }), false)
})

test('the layer watch also covers the city picker listbox (C6 red follow-up)', () => {
  const gate = readFileSync(new URL('../components/profile-gate.tsx', import.meta.url), 'utf8')
  assert.ok(gate.includes('[role="listbox"]'), 'the watch must treat an open city picker as another layer')
  assert.ok(gate.includes('[role="alertdialog"]'), 'the watch must keep covering alert dialogs')
})

// Red review of PR #609 (follow-up defect): the home break was any
// arrival at '/', including an SPA return home — e.g. event page →
// Home straight after saving — so a first presentation could still
// ambush the member on the home surface itself. The gate may only
// present during the FIRST home stay of the session: the first
// period spent on the home route after the session begins. Leaving
// home ends that stay for the rest of the session.
test('profile gate presents only during the first home stay of the session', () => {
  const atHome = () => ({ needed: true, dismissed: false, pathname: '/', firstStay: firstHomeStayActive(), otherLayerOpen: false })
  // The session may begin off home (e.g. straight to an event page):
  // no stay has started, and being off home does not spend it.
  noteRoute('/events/abc')
  assert.equal(firstHomeStayActive(), false)
  assert.equal(shouldPresentGate({ ...atHome(), pathname: '/events/abc' }), false)
  // First arrival home opens the stay — the gate may present in it.
  noteRoute('/')
  assert.equal(firstHomeStayActive(), true)
  assert.equal(shouldPresentGate(atHome()), true)
  // Staying on home (re-noted route) keeps the same stay open, so a
  // presentation deferred within the stay can still land.
  noteRoute('/')
  assert.equal(firstHomeStayActive(), true)
  assert.equal(shouldPresentGate(atHome()), true)
  // Leaving home ends the stay for the rest of the session…
  noteRoute('/events/abc')
  assert.equal(firstHomeStayActive(), false)
  // …and returning home is a second stay: the gate never presents.
  noteRoute('/')
  assert.equal(firstHomeStayActive(), false)
  assert.equal(shouldPresentGate(atHome()), false)
})

test('skip dismisses the gate for the rest of the session', () => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
  }
  assert.equal(isGateDismissed('c6-user-a', storage), false)
  markGateDismissed('c6-user-a', storage)
  assert.equal(store.get(gateSkipKey('c6-user-a')), '1')
  assert.equal(isGateDismissed('c6-user-a', storage), true)
  assert.equal(shouldPresentGate({ needed: true, dismissed: isGateDismissed('c6-user-a', storage), pathname: '/', firstStay: true, otherLayerOpen: false }), false)
})

test('skip dismissal survives storage failure via the in-memory latch', () => {
  const broken = {
    getItem: (): string | null => { throw new Error('blocked') },
    setItem: () => { throw new Error('blocked') },
  }
  markGateDismissed('c6-user-b', broken)
  assert.equal(isGateDismissed('c6-user-b', broken), true)
  assert.equal(isGateDismissed('c6-user-b'), true)
  assert.equal(isGateDismissed('c6-user-c', broken), false)
})

test('profile gate component defers to the shared presentation rules', () => {
  const gate = readFileSync(new URL('../components/profile-gate.tsx', import.meta.url), 'utf8')
  assert.match(gate, /from '@\/lib\/profile-gate-logic'/)
  assert.match(gate, /shouldPresentGate\(\{ needed, dismissed, pathname, firstStay, otherLayerOpen \}\)/)
  assert.match(gate, /noteRoute\(pathname\)/)
  assert.match(gate, /firstHomeStayActive\(\)/)
  assert.match(gate, /markGateDismissed\(uid, safeSessionStorage\(\)\)/)
  // The other-layer watch must exclude the gate's own dialog by its
  // label, or the gate would un-present itself the moment it appears.
  assert.match(gate, /:not\(\[aria-label="Make it yours"\]\)/)
})
