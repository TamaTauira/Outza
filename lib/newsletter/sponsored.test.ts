import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ADDONS, TIERS } from '../tiers'
import { SPONSORED_BADGE, SPONSORED_NOTE, SPONSORED_SECTION_HEADING, SPONSORED_SLOT_LIMIT, SPONSORED_TEXT_HEADING } from './sponsored'
import { sampleSponsoredBlockHtml } from './sponsored-preview'

// PT-5 (Promoter Viability Audit): the Newsletter boost was sold on a
// "Hot & promoted" section and a "Top slot" in "every subscriber email".
// The digest's real paid section is "From a promoter", it runs mid-issue
// or at the end, and it carries at most SPONSORED_SLOT_LIMIT paid slots
// per issue (lib/newsletter/rank.ts pickSponsored). These pins keep the
// sold copy, the email renderer and the two previews reading from the
// one set of shared constants in lib/newsletter/sponsored.ts, so the
// surfaces cannot drift back to promising a section that does not exist.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the Newsletter boost is sold on the section the digest actually carries', () => {
  const addon = ADDONS.find((a) => a.key === 'SPOTLIGHT')
  assert.ok(addon, 'lib/tiers must keep the Newsletter boost add-on')
  assert.equal(addon.name, 'Newsletter boost')
  assert.ok(addon.desc.includes(`“${SPONSORED_SECTION_HEADING}”`), 'the add-on must name the real digest section')
  assert.ok(addon.desc.includes('up to two'), 'the add-on must disclose the per-issue slot limit')
  assert.ok(addon.desc.includes('labelled Sponsored'), 'the add-on must keep the Sponsored labelling claim, which is true')
  assert.doesNotMatch(addon.desc, /Hot & promoted|Top slot|every subscriber email/)
})

test('the Headliner perk names digest eligibility as eligibility, after boosts', () => {
  const gold = TIERS.find((t) => t.key === 'GOLD')
  assert.ok(gold, 'lib/tiers must keep the Headliner tier')
  const perk = gold.perks.find((p) => p.includes('digest'))
  assert.ok(perk, 'Headliner must keep a digest perk')
  assert.match(perk, /Eligible for a Sponsored slot/)
  assert.match(perk, /after Newsletter boosts/)
  assert.match(perk, /inside the issue’s window/, 'the GOLD perk must disclose the issue-window rule')
  assert.notEqual(perk, 'Newsletter eligibility in subscriber emails')
})

test('the shared sponsored constants carry the exact wording the email has always used', () => {
  // Literal value pins: these are the strings the pre-refactor render.ts
  // hardcoded. Asserting the literals (not the constants against
  // themselves) means changing a constant's value fails this suite even
  // if every surface reads the constant.
  assert.equal(SPONSORED_BADGE, 'SPONSORED')
  assert.equal(SPONSORED_NOTE, 'Paid placement from the organiser')
  assert.equal(SPONSORED_TEXT_HEADING, 'FROM A PROMOTER - SPONSORED (paid placement)')
  assert.equal(SPONSORED_SECTION_HEADING, 'From a promoter')
})

test('the email renderer takes its sponsored wording from the shared constants', () => {
  const src = read('./render.ts')
  assert.ok(src.includes("from './sponsored'"), 'render.ts must import the shared sponsored constants')
  assert.ok(src.includes('emailSectionHeading(SPONSORED_SECTION_HEADING)'))
  assert.ok(src.includes('${SPONSORED_BADGE}'))
  assert.ok(src.includes('${SPONSORED_NOTE}'))
  assert.ok(src.includes('${SPONSORED_TEXT_HEADING}'))
  assert.doesNotMatch(src, /Hot & promoted/)
})

test('the slot limit has one definition, shared by ranking and the previews', () => {
  assert.equal(SPONSORED_SLOT_LIMIT, 2)
  const rank = read('./rank.ts')
  assert.ok(rank.includes('export const MAX_SPONSORED = SPONSORED_SLOT_LIMIT'), 'rank.ts must read the shared slot limit, not a second literal')
})

test('the /pricing sample is rendered by the real sponsored block', () => {
  const html = sampleSponsoredBlockHtml()
  assert.ok(html.includes(SPONSORED_SECTION_HEADING), 'the sample must carry the real section heading')
  assert.ok(html.includes(SPONSORED_BADGE), 'the sample must carry the real Sponsored badge')
  assert.ok(html.includes(SPONSORED_NOTE), 'the sample must carry the real paid-placement note')
  assert.ok(html.includes('(sample)'), 'the sample event must be labelled as a sample')
  assert.ok(!html.includes('/events/'), 'the sample must never link to a fabricated event page')
  const pricing = read('../../app/pricing/page.tsx')
  assert.ok(pricing.includes('sampleSponsoredBlockHtml'), '/pricing must render the sample from the real renderer')
  assert.ok(pricing.includes('no slot is guaranteed'), '/pricing must not promise a missed boost the next slot')
  assert.doesNotMatch(pricing, /first in line|events like yours/)
})

test('the builder preview shows the digest placement when the boost or Headliner is chosen', () => {
  const src = read('../../app/promoter/placement-preview.tsx')
  assert.ok(src.includes("from '@/lib/newsletter/sponsored'"), 'the builder preview must read the shared sponsored constants')
  assert.ok(src.includes("addons.includes('SPOTLIGHT')"), 'the digest panel must show for the Newsletter boost add-on')
  assert.ok(src.includes("tier === 'GOLD'"), 'the digest panel must show for Headliner')
  assert.ok(src.includes('SPONSORED_SECTION_HEADING'))
  assert.ok(src.includes('SPONSORED_SLOT_LIMIT'))
  // The builder panel is a simplified preview built from the shared
  // wording, not the email renderer itself — its caption must say
  // exactly that and never claim the event is shown "as it appears".
  assert.ok(src.includes('a simplified preview of your event'), 'the builder caption must label the panel a simplified preview')
  assert.ok(src.includes('same heading and Sponsored labelling as the digest'), 'the builder caption must claim only the shared heading and labelling')
  assert.doesNotMatch(src, /as it appears|first in line|events like yours/)
  assert.ok(src.includes('no slot is guaranteed'), 'the builder panel must not promise a missed boost the next slot')
})
