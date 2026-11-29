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

const ACCOUNT_PLACEHOLDER = '<span className="vp-header-account block h-10 w-10 shrink-0 rounded-full bg-muted" aria-hidden="true" />'

test('the header holds the account slot with one placeholder while the session loads', () => {
  const tsx = read('../components/site-header.tsx')
  assert.equal(
    tsx.split(ACCOUNT_PLACEHOLDER).length - 1,
    1,
    'site-header.tsx must render exactly one account-slot placeholder',
  )
})

test('the account placeholder is gated on mount and the loading session status', () => {
  const tsx = read('../components/site-header.tsx')
  const idx = tsx.indexOf(ACCOUNT_PLACEHOLDER)
  assert.ok(idx >= 0, 'site-header.tsx must render the account placeholder span')
  const before = tsx.slice(Math.max(0, idx - 768), idx)
  assert.ok(
    before.includes("mounted && status === 'loading' &&"),
    'the account placeholder must not render before mount or once the session has resolved',
  )
})

const MARKETING_PLACEHOLDER = '<span className="block h-9 w-32 shrink-0 rounded-md bg-muted" aria-hidden="true" />'

test('the marketing header holds its account slot with one placeholder while the session loads', () => {
  const tsx = read('../components/site-header.tsx')
  assert.equal(
    tsx.split(MARKETING_PLACEHOLDER).length - 1,
    1,
    'site-header.tsx must render exactly one marketing account-slot placeholder',
  )
})

test('the marketing account placeholder is gated on the loading session status', () => {
  const tsx = read('../components/site-header.tsx')
  const idx = tsx.indexOf(MARKETING_PLACEHOLDER)
  assert.ok(idx >= 0, 'site-header.tsx must render the marketing account placeholder span')
  const before = tsx.slice(Math.max(0, idx - 768), idx)
  assert.ok(
    before.includes("status === 'loading' && !sessionStuck ?"),
    'the marketing account placeholder must render only while the session is loading and not stuck',
  )
  assert.ok(
    tsx.indexOf('function MarketingHeader') < idx,
    'the marketing account placeholder must live in MarketingHeader',
  )
  // The placeholder must be the loading branch's own consequent — if the
  // branches were swapped (links while loading, placeholder afterwards)
  // the window check above would still pass, so pin that nothing but the
  // explanatory comment sits between the gate and the span.
  const gate = tsx.indexOf("status === 'loading' && !sessionStuck ?", tsx.indexOf('function MarketingHeader'))
  assert.ok(gate >= 0 && gate < idx, 'the marketing loading gate must precede the placeholder')
  const between = tsx.slice(gate, idx)
  assert.ok(
    !between.includes('<Link') && !between.includes('<Button') && !between.includes('<>'),
    'the marketing account placeholder must be the direct consequent of the loading branch',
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

// A session check that never answers would hold the placeholders above
// forever (owner decision 2026-11-30): after ~10s both headers fall back
// to the signed-out links, the check keeps retrying quietly, and a late
// resolution swaps the real state in. These pins hold that behaviour to
// the shared hook so the two headers cannot drift apart.

test('a stuck session check falls back to the signed-out links after ~10s, in both headers', () => {
  const tsx = read('../components/site-header.tsx')
  assert.ok(tsx.includes('const SESSION_STUCK_MS = 10_000'), 'the fallback threshold must stay ~10 seconds')
  assert.equal(
    tsx.split('useSessionStuck(status, update)').length - 1,
    2,
    'both headers must use the stuck-session hook',
  )
  assert.ok(
    tsx.includes("mounted && status === 'loading' && !sessionStuck &&"),
    'the app placeholder must lift once the session check is stuck',
  )
  assert.ok(
    tsx.includes("mounted && (status !== 'loading' || sessionStuck) &&"),
    'the app account area must render (as signed-out links while stuck) once the session check is stuck',
  )
  assert.ok(
    tsx.includes("status === 'loading' && !sessionStuck ?"),
    'the marketing placeholder must lift once the session check is stuck',
  )
})

test('a stuck session check keeps retrying quietly until it resolves', () => {
  const tsx = read('../components/site-header.tsx')
  assert.ok(tsx.includes('const SESSION_RETRY_MS = 15_000'), 'the retry cadence must stay pinned')
  assert.ok(
    tsx.includes('setTimeout(() => setStuck(true), SESSION_STUCK_MS)'),
    'the stuck flag must be set by a timer, never derived during render',
  )
  assert.ok(
    tsx.includes('setInterval(() => { void retryRef.current() }, SESSION_RETRY_MS)'),
    'the stuck hook must re-ask the session on an interval while stuck',
  )
  // The safety lines: without these the stuck flag could survive a
  // resolution or the timers could leak and fire after it — the worst
  // regressions this feature could have — so pin them verbatim.
  assert.ok(
    tsx.includes("if (status !== 'loading') { setStuck(false); return }"),
    'the stuck flag must reset the moment the session resolves',
  )
  assert.ok(
    tsx.includes('return () => clearTimeout(t)'),
    'the stuck timer must be cleaned up on status change and unmount',
  )
  assert.ok(
    tsx.includes('if (!stuck) return'),
    'the retry interval must only exist while the session is stuck',
  )
  assert.ok(
    tsx.includes('return () => clearInterval(i)'),
    'the retry interval must be cleaned up when the session resolves or the header unmounts',
  )
})
