/**
 * Expiring unsubscribe tokens (F-16 partial).
 *
 * Newly minted unsubscribe links carry issued-at (`iat`) and expiry
 * (`exp`) in the signed payload: k = sign(userId, purpose, iat, exp),
 * with iat/exp as whole seconds since the epoch. A new link therefore
 * stops working 12 months after it was minted, so a forwarded or leaked
 * old email cannot unsubscribe someone forever.
 *
 * Dual-verify: a link with NO iat/exp is a legacy link minted before
 * this change and is verified the old way (sign(userId, purpose)) and
 * accepted indefinitely — no already-delivered email breaks. Cutting
 * legacy links off is an owner ruling that has NOT been made; do not
 * add a legacy cutoff here without it.
 *
 * A link with only one of iat/exp, or malformed values, is rejected
 * outright (never falls back to legacy): stripping both fields from a
 * new link also fails, because its signature covers iat/exp and does
 * not match the legacy signature.
 *
 * Pure module: the caller injects the sign/verify functions from
 * lib/newsletter/links, so this is unit-testable without the email
 * stack.
 */

/** 12 months. Chosen so a link in a year-old email still works, while
 *  links do not live forever. */
export const UNSUBSCRIBE_LINK_TTL_SECONDS = 365 * 24 * 60 * 60

/** Clock-skew allowance for iat slightly ahead of the verifying clock. */
const SKEW_SECONDS = 300

export type SignFn = (...parts: string[]) => string
export type VerifyFn = (sig: string | null | undefined, ...parts: string[]) => boolean

/** Mint the query params for a new expiring unsubscribe link. */
export function mintUnsubscribeParams(
  sign: SignFn,
  userId: string,
  purpose: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): { u: string; iat: string; exp: string; k: string } {
  const iat = String(nowSeconds)
  const exp = String(nowSeconds + UNSUBSCRIBE_LINK_TTL_SECONDS)
  return { u: userId, iat, exp, k: sign(userId, purpose, iat, exp) }
}

/**
 * Verify an unsubscribe token. `iat`/`exp` are the raw query/body
 * values ('' or undefined when absent). Legacy links (both absent)
 * verify the old way and never expire; new links must be in-date and
 * correctly signed over their iat/exp.
 */
export function verifyUnsubscribeToken(
  verify: VerifyFn,
  k: string | null | undefined,
  userId: string,
  purpose: string,
  iat: string | null | undefined,
  exp: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const hasIat = typeof iat === 'string' && iat !== ''
  const hasExp = typeof exp === 'string' && exp !== ''
  if (!hasIat && !hasExp) return verify(k, userId, purpose)
  if (!hasIat || !hasExp) return false
  if (!/^\d{1,12}$/.test(iat!) || !/^\d{1,12}$/.test(exp!)) return false
  const iatN = Number(iat)
  const expN = Number(exp)
  if (expN <= nowSeconds) return false
  if (iatN > nowSeconds + SKEW_SECONDS) return false
  if (expN <= iatN || expN - iatN > UNSUBSCRIBE_LINK_TTL_SECONDS + SKEW_SECONDS) return false
  return verify(k, userId, purpose, iat!, exp!)
}
