import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { PAYMENTS_COPY, PAYMENTS_LINE, campaignConfirmLabel } from './payments-mode'
import { endCampaignConfirmParts, endCampaignMessage } from './promotion-end'

// Ruthless Audit v3, finding C5: the production promoter dashboard labelled
// its paid tier "Go Pro (test mode, no charge)" and every activation string
// carried the same test framing. The words below must never render on a
// promoter surface again. This lint scans the promoter surfaces' source
// (dashboard + marketing pages + the shared copy modules they render from)
// so the class cannot regress. Server internals that legitimately filter
// test/QA accounts out of public data (lib/public-promoter.ts,
// lib/promoter-report.ts) are not rendered copy and are out of scope.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const SURFACES = [
  './payments-mode.ts',
  './promotion-end.ts',
  '../app/promoter/promoter-client.tsx',
  '../app/promoter/boost-studio.tsx',
  '../app/promoter/campaign-builder.tsx',
  '../app/promoter/local-ads-tab.tsx',
  '../app/promoter/organiser-plans.tsx',
  '../app/promoter/become-promoter.tsx',
  '../app/promoter/placement-preview.tsx',
  '../app/promoter/audience-card.tsx',
  '../app/promoter/insights-panel.tsx',
  '../app/promoter/intel-tab.tsx',
  '../app/promoter/edit-event-panel.tsx',
  '../app/promoter/page.tsx',
  '../app/promoters/page.tsx',
  '../app/promoters/marketing.tsx',
  '../app/promoters/plan-interest.tsx',
  '../app/promoters/promotion-studio.tsx',
  '../app/promoters/dashboard-preview.tsx',
  '../app/promoters/hero-stage.tsx',
  '../app/promoters/faq-section.tsx',
  '../app/promoters/supply.ts',
  '../components/promoter-shell.tsx',
  '../components/promoter-terms-check.tsx',
]

const BANNED: Array<[string, RegExp]> = [
  ['test mode', /test mode/i],
  ['QA', /\bQA\b/],
  ['fixture', /fixture/i],
  ['lorem', /lorem/i],
]

test('no banned test-state wording anywhere in promoter surface source', () => {
  for (const rel of SURFACES) {
    const src = read(rel)
    for (const [label, pattern] of BANNED) {
      assert.ok(!pattern.test(src), `${rel} must not contain "${label}"`)
    }
  }
})

test('the payments line is the settled wording, verbatim', () => {
  assert.equal(
    PAYMENTS_LINE,
    "Checkout isn't open yet — we're finishing our payments setup, so nothing is charged today.",
  )
})

test('closed-checkout copy strings carry no banned wording', () => {
  const strings = [
    ...Object.values(PAYMENTS_COPY),
    campaignConfirmLabel('$29', false),
    campaignConfirmLabel('$29', true),
    endCampaignMessage(['test']),
    endCampaignMessage(['card']),
    endCampaignConfirmParts('Boost', true).description,
    endCampaignConfirmParts('Boost', false).description,
  ]
  for (const s of strings) {
    for (const [label, pattern] of BANNED) {
      assert.ok(!pattern.test(s), `rendered string must not contain "${label}": ${s}`)
    }
  }
})

test('the Pro card CTA for closed checkout is the approved label', () => {
  const client = read('../app/promoter/promoter-client.tsx')
  assert.ok(
    client.includes("'Go Pro — checkout opens soon'"),
    'promoter-client.tsx must carry the exact closed-checkout CTA',
  )
  assert.ok(
    !client.includes('test mode'),
    'promoter-client.tsx must not carry test-mode copy in any branch',
  )
})
