import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Desktop Ask used to open as a small dialog docked to the bottom of the
// screen — 40rem wide, at most 42rem tall — and the plan it builds (stops,
// times, map links) had no room to breathe on a full-size screen. Option A
// (owner-approved 2026-11-28) makes it a large centred panel instead:
// centred on both axes, 64rem wide, up to 90dvh tall. The change lives
// entirely in the (min-width: 1024px) and (pointer: fine) block at the end
// of components/bottom-nav.css; below that breakpoint the sheet still
// docks on the bottom nav exactly as before. These pins hold both halves:
// the desktop panel keeps its large centred geometry, and the phone sheet
// keeps its docked geometry. The dock rides on --vp-safe-bottom (the safe
// area, or the strip browser chrome paints over in Chrome on iOS, whichever
// is larger), and the Ask sheet's own height cap leaves room for that strip;
// the menu sheet covers the bar instead and keeps the shared cap.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const css = read('../components/bottom-nav.css')
const DESKTOP_QUERY = '@media (min-width: 1024px) and (pointer: fine)'
const desktopStart = css.indexOf(DESKTOP_QUERY)
const desktop = desktopStart >= 0 ? css.slice(desktopStart) : ''
const base = desktopStart >= 0 ? css.slice(0, desktopStart) : css

test('desktop Ask is a large centred panel', () => {
  assert.ok(desktopStart >= 0, 'bottom-nav.css must keep the desktop (min-width: 1024px, pointer: fine) block')
  assert.ok(desktop.includes('.vp-ask-sheet:not(.vp-menu-sheet)'), 'the desktop block must size the Ask sheet')
  assert.ok(desktop.includes('width: min(64rem, calc(100vw - 3rem))'), 'the desktop panel must be 64rem wide')
  assert.ok(desktop.includes('top: 50%'), 'the desktop panel must be centred vertically')
  assert.ok(desktop.includes('transform: translate(-50%, -50%)'), 'the desktop panel must centre on both axes')
  assert.ok(desktop.includes('max-height: min(90dvh, 64rem)'), 'the desktop panel must use most of the viewport height')
})

test('the small bottom-docked desktop dialog does not come back', () => {
  assert.ok(!desktop.includes('min(40rem'), 'the desktop panel must not shrink back to 40rem wide')
  assert.ok(!desktop.includes('bottom: 1.5rem'), 'the desktop panel must not dock to the bottom again')
  assert.ok(!desktop.includes('min(80dvh, 42rem)'), 'the desktop panel must not shrink back to 42rem tall')
})

test('the phone sheet still docks on the bottom nav', () => {
  assert.ok(
    base.includes('bottom: calc(var(--vp-bottom-nav-bar) + var(--vp-safe-bottom)) !important;'),
    'the base sheet must stay docked on the bottom nav',
  )
  assert.ok(
    base.includes('max-height: min(85dvh, calc(100dvh - var(--vp-bottom-nav-bar) - 1rem), 40rem);'),
    'the base sheet must keep its docked height cap',
  )
  assert.ok(
    base.includes('.vp-ask-sheet:not(.vp-menu-sheet)'),
    'the Ask sheet must keep its own height-cap override',
  )
  assert.ok(
    base.includes('max-height: min(85dvh, calc(100dvh - var(--vp-bottom-nav-bar) - var(--vp-safe-bottom) - 1rem), 40rem);'),
    'the Ask height cap must leave room for the whole strip under its dock',
  )
})

test('the Ask sheet component still opts into the sheet styles', () => {
  const tsx = read('../components/ask-sheet.tsx')
  assert.ok(tsx.includes('className="vp-ask-sheet z-[80]"'), 'AskSheet must keep the vp-ask-sheet class the panel CSS targets')
})
