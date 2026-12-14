import assert from 'node:assert/strict'
import test from 'node:test'
import { legalNoticeAction, legalNoticeClaimKey, legalNoticeClaimUserId, legalNoticeSeedSince } from './legal-notice'
import { isQaAccountEmail, isQaOrFixtureEmail } from './qa-account'

test('legal notice action: first sight anchors, same version skips, new version sends', () => {
  assert.equal(legalNoticeAction(null, '2026-12-14'), 'anchor')
  assert.equal(legalNoticeAction('2026-12-14', '2026-12-14'), 'skip')
  assert.equal(legalNoticeAction('2026-11-18', '2026-12-14'), 'send')
})

test('claim keys are unique per user, per doc, per version', () => {
  const a = legalNoticeClaimKey('terms', '2026-12-14', 'user-1')
  assert.equal(a, 'legal-notice:terms:2026-12-14:user-1')
  assert.notEqual(a, legalNoticeClaimKey('terms', '2026-12-14', 'user-2'))
  assert.notEqual(a, legalNoticeClaimKey('privacy', '2026-12-14', 'user-1'))
  assert.notEqual(a, legalNoticeClaimKey('terms', '2027-01-01', 'user-1'))
  // A claim key can never collide with a version marker key.
  assert.notEqual(a, 'legal-notice:terms')
})

test('claim key round-trips to its user, and only for its own doc and version', () => {
  const key = legalNoticeClaimKey('privacy', '2026-12-14', 'cm123abc')
  assert.equal(legalNoticeClaimUserId(key, 'privacy', '2026-12-14'), 'cm123abc')
  assert.equal(legalNoticeClaimUserId(key, 'terms', '2026-12-14'), null)
  assert.equal(legalNoticeClaimUserId(key, 'privacy', '2027-01-01'), null)
  // The version marker row is never mistaken for a claim.
  assert.equal(legalNoticeClaimUserId('legal-notice:privacy', 'privacy', '2026-12-14'), null)
  assert.equal(legalNoticeClaimUserId('legal-notice:privacy:2026-12-14:', 'privacy', '2026-12-14'), null)
})

test('seeding is scoped to the version being seeded', () => {
  // Only deliveries on or after the version's own date can have been notices
  // for it; a non-date version disables seeding rather than guessing.
  assert.equal(legalNoticeSeedSince('2026-12-14')?.toISOString(), '2026-12-14T00:00:00.000Z')
  assert.equal(legalNoticeSeedSince('v3'), null)
  assert.equal(legalNoticeSeedSince('14 December 2026'), null)
  assert.equal(legalNoticeSeedSince('2026-13-40'), null)
})

test('strict QA shape is unchanged', () => {
  assert.equal(isQaAccountEmail('outza-tester+qa-e2e01@mail.grokbot.com'), true)
  assert.equal(isQaAccountEmail('someone@mail.grokbot.com'), false)
  assert.equal(isQaAccountEmail('person@gmail.com'), false)
})

test('fixture filter covers the harness domains and .test addresses that bulk mail must never target', () => {
  // The strict QA logins.
  assert.equal(isQaOrFixtureEmail('outza-tester+qa-ven01@mail.grokbot.com'), true)
  // Other harness addresses on the same domain family.
  assert.equal(isQaOrFixtureEmail('qa-e2e01@mail.grokbot.com'), true)
  // Malformed variants seen in the account base — they bounce.
  assert.equal(isQaOrFixtureEmail('fixture@mail.grokbot.comns'), true)
  assert.equal(isQaOrFixtureEmail('fixture@mail.grokbot.comano'), true)
  // .test TLD addresses can never receive mail.
  assert.equal(isQaOrFixtureEmail('hello@vibepeep.test'), true)
  assert.equal(isQaOrFixtureEmail('someone@example.test'), true)
  // Real addresses are untouched.
  assert.equal(isQaOrFixtureEmail('tama.tauira@gmail.com'), false)
  assert.equal(isQaOrFixtureEmail('person@outlook.com'), false)
  assert.equal(isQaOrFixtureEmail('promoter@yahoo.com.au'), false)
  assert.equal(isQaOrFixtureEmail(''), false)
  assert.equal(isQaOrFixtureEmail(null), false)
  assert.equal(isQaOrFixtureEmail(undefined), false)
})
