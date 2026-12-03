import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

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
