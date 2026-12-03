import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { PAYMENTS_COPY, PAYMENTS_LINE, campaignConfirmLabel } from './payments-mode'
import { endCampaignConfirmParts, endCampaignMessage } from './promotion-end'

// Ruthless Audit v3, finding C5: the production promoter dashboard labelled
// its paid tier "Go Pro (test mode, no charge)" and test-state framing kept
// surfacing on promoter surfaces (activation strings, an invoice banner, a
// billing badge, a refund error). The wordings below must never render on a
// promoter surface again. This lint scans promoter surface SOURCE so the
// class cannot regress: the whole app/promoter and app/promoters trees
// (dashboard, invoice, help, settings, marketing), the promoter components,
// and the shared copy modules those surfaces render from — including the
// purchase-notification email module (lib/promotion-email.ts), whose
// headings are product copy even though the recipient is the site owner.
// Server internals that legitimately filter test/QA accounts out of public
// data (lib/public-promoter.ts, lib/promoter-report.ts) are not rendered
// copy and are out of scope. The app/promoter/layout-sample route is also
// out of scope: it is an internal visual-fixture page (its own header says
// nothing on it can be bought), not a surface a promoter transacts on.

const here = fileURLToPath(new URL('.', import.meta.url))
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'layout-sample') continue // internal visual fixture, see header
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full)
  }
  return out
}

const SURFACE_FILES: Array<[string, string]> = [
  ...walk(join(here, '../app/promoter')).map((f): [string, string] => [f, readFileSync(f, 'utf8')]),
  ...walk(join(here, '../app/promoters')).map((f): [string, string] => [f, readFileSync(f, 'utf8')]),
  ['../components/promoter-shell.tsx', read('../components/promoter-shell.tsx')],
  ['../components/promoter-terms-check.tsx', read('../components/promoter-terms-check.tsx')],
  ['../components/promoter-sales-header.tsx', read('../components/promoter-sales-header.tsx')],
  ['./payments-mode.ts', read('./payments-mode.ts')],
  ['./promotion-end.ts', read('./promotion-end.ts')],
  ['./promotion-email.ts', read('./promotion-email.ts')],
  ['./tiers.ts', read('./tiers.ts')],
  ['./sponsorship.ts', read('./sponsorship.ts')],
  ['./digital-service.ts', read('./digital-service.ts')],
]

// Patterns target rendered wording, not code: internal identifiers and
// values (paymentMode === 'test', the testBanner key, an sk_test_ key
// prefix, RegExp .test() calls) are implementation, not copy, and are not
// matched by any pattern below.
const BANNED: Array<[string, RegExp]> = [
  ['test mode (any separator)', /test[\s-]?mode/i],
  ['a bare "test" JSX label', />\s*test\s*</i],
  ['a "test ·" pill prefix', /\btest\s*·/i],
  ['QA', /\bQA\b/],
  ['fixture', /fixture/i],
  ['lorem', /lorem/i],
]

test('no banned test-state wording anywhere in promoter surface source', () => {
  assert.ok(SURFACE_FILES.length >= 30, `surface scan should cover the promoter trees (saw ${SURFACE_FILES.length} files)`)
  for (const [rel, src] of SURFACE_FILES) {
    for (const [label, pattern] of BANNED) {
      assert.ok(!pattern.test(src), `${rel} must not contain ${label}`)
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
      assert.ok(!pattern.test(s), `rendered string must not contain ${label}: ${s}`)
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
    !/test[\s-]?mode/i.test(client),
    'promoter-client.tsx must not carry test-mode copy in any branch',
  )
})
