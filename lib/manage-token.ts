import { randomBytes } from 'crypto'

/**
 * Community manage-link tokens (RT-C07). A manage link is a bearer
 * capability — whoever holds it can edit or remove the listing — so it
 * carries a lifecycle instead of living forever:
 *
 * - Tokens minted now are `v2.<expiry-epoch-seconds>.<256-bit hex>`. The
 *   expiry rides inside the token itself; the database still stores only
 *   the token's hash (lib/community.ts hashCommunitySecret), so no schema
 *   change was needed and a database read never yields a usable link.
 * - The lifetime is a long stop of twelve months, and every successful
 *   manage action mints a fresh token (rotation in updateManagedListing),
 *   so an actively managed listing never runs into the stop, while a
 *   leaked link dies at the owner's next action or at the stop,
 *   whichever comes first. Loading the manage page never rotates — an
 *   email scanner's prefetch must not be able to kill the real link.
 * - Tokens minted before this format (a bare 64-hex string) have no
 *   embedded expiry; they are long-stopped twelve months after the
 *   listing's email verification (Event.emailVerifiedAt, set in the same
 *   write that first minted the token) and rotate into the v2 format on
 *   their first successful use. If a legacy row has no verification time
 *   on file, the stop anchors to the listing's creation time instead —
 *   that field always exists, so no legacy link dies early just because
 *   an old code version failed to record its verification.
 * - A poster whose link has died (expired, or rotated away by an action
 *   whose response never reached them) is not locked out for good: the
 *   emailed-code confirmation flow re-issues a fresh link for an
 *   already-confirmed listing (see acceptVerification in
 *   lib/community.ts) — the mailbox is the trust anchor throughout.
 */
export const MANAGE_TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60

const V2_PATTERN = /^v2\.(\d{10,})\.([0-9a-f]{64})$/
const LEGACY_PATTERN = /^[0-9a-f]{64}$/

export function mintManageToken(now: number = Date.now()): string {
  const exp = Math.floor(now / 1000) + MANAGE_TOKEN_TTL_SECONDS
  return `v2.${exp}.${randomBytes(32).toString('hex')}`
}

/** Expiry (epoch ms) embedded in a v2 token, or null for any other shape. */
export function manageTokenExpiresAt(token: string): number | null {
  const match = V2_PATTERN.exec(token)
  if (!match) return null
  return Number(match[1]) * 1000
}

export function isLegacyManageToken(token: string): boolean {
  return LEGACY_PATTERN.test(token)
}

/**
 * Whether a presented token is past its long stop. `verifiedAt` is the
 * listing's email-verification time, the anchor for legacy tokens;
 * `createdAt` (always set) is the fallback anchor for a legacy row
 * whose verification time was never recorded. A v2 token answers from
 * its own embedded expiry. Any other shape fails closed — in practice
 * it cannot reach this check, because the hash lookup in
 * loadManagedListing has already matched it against a token this
 * module minted.
 */
export function manageTokenExpired(token: string, verifiedAt: Date | null | undefined, createdAt?: Date | null, now: number = Date.now()): boolean {
  const exp = manageTokenExpiresAt(token)
  if (exp !== null) return now > exp
  if (isLegacyManageToken(token)) {
    const anchor = verifiedAt ?? createdAt
    if (!anchor) return true
    return now > anchor.getTime() + MANAGE_TOKEN_TTL_SECONDS * 1000
  }
  return true
}
