import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The header's active-tab underline used to render straight from the
// pathname: `{view === key && <span className="… bg-primary" />}`. Whether
// the server includes that element depends on which request form produced
// the render — and the board pages are ISR-cached (revalidate 600), so one
// render serves every visitor. A render produced for the /index form of
// the homepage carries no underline, while the client at / always renders
// one: an element-level hydration mismatch, React error #418, and the
// whole page torn down and re-rendered on the device (diagnosed
// 2026-11-29 — hydration-418-diagnosis.md). The underlines now wait for
// mount, behind the same useMounted() gate this file already uses for the
// saved badge and the account area, so the server render and the client's
// first render always agree. These pins hold both halves: no underline may
// render before mount, and the underline itself — span and classes — must
// stay exactly as it was.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const UNDERLINE = '<span className="absolute -bottom-px left-0 right-0 h-0.5 bg-primary" />'

test('the header keeps its three active-tab underlines, unchanged', () => {
  const tsx = read('../components/site-header.tsx')
  assert.equal(
    tsx.split(UNDERLINE).length - 1,
    3,
    'site-header.tsx must keep exactly the Local, tab and Itinerary underline spans',
  )
})

test('every active-tab underline is gated on mount', () => {
  const tsx = read('../components/site-header.tsx')
  assert.ok(
    tsx.includes(`mounted && view === key && ${UNDERLINE}`),
    'the tab underline must not render until mounted',
  )
  assert.ok(
    tsx.includes(`mounted && pathname?.startsWith('/local') && ${UNDERLINE}`),
    'the Local underline must not render until mounted',
  )
  assert.ok(
    tsx.includes(`mounted && pathname?.startsWith('/itinerary') && ${UNDERLINE}`),
    'the Itinerary underline must not render until mounted',
  )
})

test('no active-tab underline can render before mount', () => {
  const tsx = read('../components/site-header.tsx')
  let idx = tsx.indexOf(UNDERLINE)
  assert.ok(idx >= 0, 'site-header.tsx must render the underline span')
  while (idx >= 0) {
    const before = tsx.slice(Math.max(0, idx - 64), idx)
    assert.ok(before.includes('mounted &&'), `the underline at offset ${idx} must be gated on mounted`)
    idx = tsx.indexOf(UNDERLINE, idx + UNDERLINE.length)
  }
})
