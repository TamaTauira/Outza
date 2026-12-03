import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { MOST_SAVED_MIN_SAVES, overviewStatsAllZero, visibleTopSaved } from './promoter-rules'

test('the Most saved callout renders only at 25 saves or more', () => {
  assert.equal(MOST_SAVED_MIN_SAVES, 25)
  const top = { title: 'Big Night', venue: 'The Hall', saves: 24 }
  // Below the threshold the segment must not render at all.
  assert.equal(visibleTopSaved(top), null)
  assert.equal(visibleTopSaved({ ...top, saves: 0 }), null)
  // At and above it, the event passes through untouched.
  assert.equal(visibleTopSaved({ ...top, saves: 25 })?.saves, 25)
  assert.equal(visibleTopSaved({ ...top, saves: 431 })?.title, 'Big Night')
  assert.equal(visibleTopSaved(null), null)
  assert.equal(visibleTopSaved(undefined), null)
})

test('the Overview stats wall hides only while all five stats are zero', () => {
  const zero = { live: 0, views: 0, clicks: 0, fans: 0, spend: 0 }
  assert.equal(overviewStatsAllZero(zero), true)
  for (const key of ['live', 'views', 'clicks', 'fans', 'spend'] as const) {
    assert.equal(overviewStatsAllZero({ ...zero, [key]: 1 }), false, `${key} alone brings the wall back`)
  }
})

test('the rules are wired into the surfaces they govern', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  // The snapshot and the Hero both gate the callout through the helper.
  assert.ok(read('../app/promoters/supply.ts').includes('visibleTopSaved(topSaved)'))
  assert.ok(read('../app/promoters/marketing.tsx').includes('visibleTopSaved(supply?.audience?.topSaved)'))
  const client = read('../app/promoter/promoter-client.tsx')
  // The Overview stats wall is gated on the all-zero rule.
  assert.ok(client.includes('overviewStatsAllZero(stats)'))
  // The test-mode banner is gone from the dashboard; the settled payments
  // line appears on Pro & billing only, in place of the banner's slot.
  assert.ok(!client.includes('PAYMENTS_COPY.testBanner'))
  assert.ok(client.includes("tab === 'billing' && <p className=\"mt-5 text-sm text-muted-foreground\">{PAYMENTS_LINE}</p>"))
})
