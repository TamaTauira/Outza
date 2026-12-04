import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// PT-10 (promoter viability): the Local tab's step 3 used to read
// "Activate it now." directly in front of the payments line — but while
// checkout is closed a local recommendation only saves to the dashboard
// and goes public when the promoter pays (the settled truth
// PAYMENTS_COPY.localActivated states after activation). Step 3's lead
// now says that; the sentence after it stays the owner-fenced
// PAYMENTS_LINE, rendered from its import, verbatim.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const tsx = read('../app/promoter/local-ads-tab.tsx')

test('Local step 3 leads with the dashboard truth while checkout is closed (PT-10)', () => {
  assert.ok(!tsx.includes('Activate it now'), 'step 3 must not tell the promoter to activate a recommendation that cannot go public yet')
  assert.ok(
    tsx.includes('`Save it to your dashboard now — it goes public when you pay. ${PAYMENTS_LINE}`'),
    'step 3 leads with save-to-dashboard / public-when-you-pay, then the payments line',
  )
})

test('the payments line stays the verbatim PAYMENTS_LINE import (PT-10 fence)', () => {
  assert.ok(
    tsx.includes("import { PAYMENTS_LINE } from '@/lib/payments-mode'"),
    'the payments sentence must come from the PAYMENTS_LINE import, never a reworded local copy',
  )
})
