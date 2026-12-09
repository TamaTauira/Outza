import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { MANAGE_TOKEN_TTL_SECONDS, isLegacyManageToken, manageTokenExpired, manageTokenExpiresAt, mintManageToken } from './manage-token'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// RT-C07: the community manage token was minted once and never expired,
// rotated or revoked — a leaked manage link was a permanent edit/remove
// capability. These tests pin the token lifecycle's pure half; the
// database half (rotation write in updateManagedListing, revocation on
// poster removal) is pinned by source assertions below and exercised by
// the release battery, because lib/community.ts is coupled to Prisma
// and cannot run in this harness.

const YEAR_MS = MANAGE_TOKEN_TTL_SECONDS * 1000

test('a minted token is a v2 token expiring twelve months out', () => {
  const now = 1_800_000_000_000
  const token = mintManageToken(now)
  assert.match(token, /^v2\.\d{10}\.[0-9a-f]{64}$/)
  assert.equal(manageTokenExpiresAt(token), now - (now % 1000) + YEAR_MS)
  assert.equal(isLegacyManageToken(token), false)
  assert.equal(manageTokenExpired(token, null, null, now), false)
  assert.equal(manageTokenExpired(token, null, null, now + YEAR_MS + 1000), true)
})

test('two minted tokens differ (fresh randomness per mint)', () => {
  assert.notEqual(mintManageToken(), mintManageToken())
})

test('a legacy token long-stops twelve months after verification', () => {
  const legacy = 'a'.repeat(64)
  const verifiedAt = new Date(1_700_000_000_000)
  assert.equal(isLegacyManageToken(legacy), true)
  assert.equal(manageTokenExpiresAt(legacy), null)
  assert.equal(manageTokenExpired(legacy, verifiedAt, null, verifiedAt.getTime() + YEAR_MS - 1000), false)
  assert.equal(manageTokenExpired(legacy, verifiedAt, null, verifiedAt.getTime() + YEAR_MS + 1000), true)
})

test('a legacy token with no verification time anchors to creation, never dying early', () => {
  const legacy = 'b'.repeat(64)
  const createdAt = new Date(1_700_000_000_000)
  // A row an old code version left without emailVerifiedAt keeps its
  // link until twelve months after creation — the fail-closed reading
  // would have locked that poster out permanently on deploy day.
  assert.equal(manageTokenExpired(legacy, null, createdAt, createdAt.getTime() + YEAR_MS - 1000), false)
  assert.equal(manageTokenExpired(legacy, null, createdAt, createdAt.getTime() + YEAR_MS + 1000), true)
  // The verification anchor wins when both exist.
  const verifiedAt = new Date(1_750_000_000_000)
  assert.equal(manageTokenExpired(legacy, verifiedAt, createdAt, createdAt.getTime() + YEAR_MS + 1000), false)
  // No anchor at all (unreachable for a real row): fail closed.
  assert.equal(manageTokenExpired(legacy, null, null, createdAt.getTime()), true)
})

test('an unrecognised token shape fails closed', () => {
  assert.equal(manageTokenExpired('not-a-token', new Date(), null, Date.now()), true)
  assert.equal(manageTokenExpired('v2.123.deadbeef', new Date(), null, Date.now()), true)
  assert.equal(manageTokenExpired('', new Date(), null, Date.now()), true)
})

test('community.ts wires the lifecycle: mint, expiry check, rotation, revocation', () => {
  const community = read('./community.ts')
  // Verification mints the v2 format, not a bare random hex string.
  assert.ok(community.includes('mintManageToken()'), 'acceptVerification must mint via mintManageToken')
  // Loading a listing enforces the long stop, with the creation-time
  // fallback anchor actually selected and passed (the R7-1 wiring).
  assert.ok(community.includes('manageTokenExpired(token, ev.emailVerifiedAt, ev.createdAt)'), 'loadManagedListing must reject expired tokens, anchoring legacy tokens to verification or creation time')
  assert.ok(community.includes('createdAt: true'), 'MANAGE_SELECT must select createdAt for the legacy anchor')
  // A successful token-path action rotates the link and hands the fresh
  // token back to the caller; removal revokes it outright.
  assert.ok(community.includes('manageTokenHash: hashCommunitySecret(next)'), 'updateManagedListing must store the rotated hash')
  assert.ok(community.includes('manageTokenHash: null'), 'poster removal must revoke the manage token')
  // Rotation/revocation are conditional writes: a concurrent action
  // cannot be clobbered, and a removed listing cannot be re-armed.
  assert.ok(community.includes('manageTokenHash: hashCommunitySecret(token), deletedAt: null'), 'rotation must be conditioned on the presented hash and a live listing')
  assert.ok(community.includes('deletedAt: { not: null }'), 'revocation must be conditioned on the listing still being deleted')
  // A poster whose link died has a way back: re-confirming by emailed
  // code re-issues a fresh link for an already-confirmed listing.
  assert.ok(community.includes('manage link re-issued'), 'acceptVerification must re-issue the manage link on re-confirmation')
  assert.ok(community.includes("ev.submissionState !== 'PENDING_EMAIL' && ev.submissionState !== 'SUBMITTED'"), 'resendCommunityCode must serve confirmed listings too')
})

test('the manage form adopts the rotated token for its next call', () => {
  const form = read('../app/local/manage/manage-form.tsx')
  assert.ok(form.includes('json.manageToken'), 'the form must read the rotated token from the response')
  assert.ok(form.includes('history.replaceState'), 'the form must move the page URL onto the rotated link')
})
