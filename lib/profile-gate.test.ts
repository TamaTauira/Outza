import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The gate renders inline in the app tree (components/providers.tsx), NOT
// inside a portal. A modal Radix dialog elsewhere on the page — the event
// peek, the sheets — sets `pointer-events: none` on <body> while it is
// open and re-enables only its own layer. Without its own
// `pointer-events-auto`, the gate inherits the body's `none`: it still
// paints on top (z-[100]) but every tap falls through to the dialog
// underneath, so its Skip button was untappable whenever the gate
// presented over the peek (audit v2, Batch B follow-up). The class is
// load-bearing — do not strip it in a class cleanup.
test('profile gate root re-enables pointer events on itself', () => {
  const gate = readFileSync(new URL('../components/profile-gate.tsx', import.meta.url), 'utf8')
  assert.match(gate, /fixed inset-0 z-\[100\][^"]*pointer-events-auto/)
})
