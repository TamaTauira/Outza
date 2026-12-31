import { createHash, createPublicKey, timingSafeEqual } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { isValidEmailShape } from '@/lib/account-trust'

/**
 * Sign in with Apple, core (db-free so the verification decisions are
 * unit-pinned without a database or Apple's servers — the
 * app-auth-core pattern). The native-app door
 * (POST /api/app/v1/auth/apple) exchanges an Apple identity token for
 * the app token pair against the same accounts as every other door.
 *
 * Verification follows Apple's documented checks: RS256 signature
 * against Apple's published JWKS keys, issuer
 * https://appleid.apple.com, audience one of the configured app ids
 * (APPLE_APP_CLIENT_IDS — for the native app that will be the bundle
 * id au.vibepeep.app once Apple Developer enrolment exists; until the
 * env is set the door answers 501 and verifies nothing, the Google
 * door's fail-closed posture), and expiry. The nonce is REQUIRED —
 * the app always sends one — and must match: the app generates a
 * random raw nonce, sends SHA-256(raw) hex to Apple as the
 * authorization nonce, and
 * sends the raw value to this door, which compares the token's nonce
 * claim against SHA-256(raw) — never against the raw value itself, so
 * a replayed token cannot satisfy the check by echoing its own claim.
 *
 * Account resolution mirrors the Google door's linking rule (owner
 * decision 2026-12-14 — no dangerous email account linking): only an
 * existing (apple, sub) link signs in silently. The one deliberate
 * difference from the Google exchange door is creation: Google
 * sign-up completes through the web onboarding, but there is no web
 * Apple door to complete through, so an unlinked Apple identity with
 * an Apple-verified email creates the same shell account a web Google
 * sign-up creates — CONSUMER, no password, email verified on Apple's
 * word, birth year undeclared — and the app routes it to the existing
 * age step, where the under-15 closure and welcome rules apply
 * unchanged. An unlinked identity whose email already belongs to a
 * VibePeep account is refused (409), never silently linked or merged:
 * controlling an Apple ID that claims an address is not proof of
 * owning the VibePeep account registered with it. Apple's
 * private-relay addresses therefore create their own account, separate
 * from any account the same person holds under their real address —
 * that duplicate is inherent to relay mail and is stated in the door's
 * payload (isPrivateEmail) rather than papered over.
 */

export const APPLE_ISSUER = 'https://appleid.apple.com'
export const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys'
/** Identity tokens are ~1–2 KB; anything far beyond that is junk. */
export const APPLE_TOKEN_MAX_LENGTH = 8192
/** Apple identity tokens live about ten minutes (iat to exp). A
 *  token claiming a far older iat — or none — is not a fresh Apple
 *  sign-in however distant its exp, so iat is required and bounded,
 *  with a minute of clock skew either way. */
export const APPLE_TOKEN_MAX_AGE_SECONDS = 15 * 60
export const APPLE_TOKEN_CLOCK_SKEW_SECONDS = 60

/** Configured audiences from APPLE_APP_CLIENT_IDS (comma-separated).
 *  Empty means unconfigured: the door must fail closed (501), never
 *  guess an audience to verify against. */
export function appleAudiences(env: Record<string, string | undefined> = process.env): string[] {
  return (env.APPLE_APP_CLIENT_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export type AppleClaims = {
  sub: string
  email: string | null
  emailVerified: boolean
  isPrivateEmail: boolean
  nonce: string | null
}

/** Apple sends these claims as booleans or as the strings
 *  'true'/'false' depending on the flow; only an explicit true counts
 *  (RT-C16 parity: a missing claim never verifies). */
function claimIsTrue(value: unknown): boolean {
  return value === true || value === 'true'
}

/**
 * Validate the claims of an already signature-verified identity token.
 * Returns null for anything that must not sign in: no subject, no
 * explicit future expiry (jwt.verify only checks exp when present, so
 * a token without one would otherwise never expire here), an email
 * Apple does not vouch for, or a missing/mismatched nonce — the app
 * always sends a raw nonce, so a token or request without one is not
 * a sign-in this door accepts, and the binding cannot be skipped by
 * omission in either direction.
 */
export function validateAppleClaims(
  payload: Record<string, unknown>,
  rawNonce: string | null,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): AppleClaims | null {
  const sub = typeof payload.sub === 'string' ? payload.sub : ''
  if (!sub || sub.length > 255) return null
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) return null
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) return null
  if (payload.iat > nowSeconds + APPLE_TOKEN_CLOCK_SKEW_SECONDS) return null
  if (nowSeconds - payload.iat > APPLE_TOKEN_MAX_AGE_SECONDS) return null
  const emailRaw = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
  // A malformed email claim is dropped, not fatal: a LINKED identity
  // signs in on its (apple, sub) link and needs no email at all, so
  // a shape Apple would never send must not lock that person out.
  // Unlinked, the dropped email simply resolves as no-email and no
  // shell account is created from an address that cannot be mailed.
  const email = emailRaw && isValidEmailShape(emailRaw) ? emailRaw : null
  const emailVerified = email ? claimIsTrue(payload.email_verified) : false
  // An email Apple will not vouch for cannot create or verify an
  // account; refusing here keeps every later step honest.
  if (email && !emailVerified) return null
  // The private-relay claim and the address must agree: a relay
  // address without the claim (or the claim on a real address, or
  // with no address at all) is an inconsistent token, and the
  // payload's isPrivateEmail must never misdescribe the mailbox
  // the account was created under.
  const isPrivateEmail = claimIsTrue(payload.is_private_email)
  const relayAddress = !!email && email.endsWith('@privaterelay.appleid.com')
  if (isPrivateEmail !== relayAddress) return null
  const claimNonce = typeof payload.nonce === 'string' && payload.nonce ? payload.nonce : null
  if (!claimNonce || !rawNonce) return null
  const expected = createHash('sha256').update(rawNonce).digest('hex')
  const a = Buffer.from(claimNonce)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  return {
    sub,
    email,
    emailVerified,
    isPrivateEmail,
    nonce: claimNonce,
  }
}

export type AppleJwk = { kid?: unknown; kty?: unknown; [key: string]: unknown }

/** Canonical base64url (no padding, no stray characters, minimal
 *  encoding) decoded, or null. Buffer.from(..., 'base64url') alone
 *  silently ignores junk, so a modulus spelled with padding or
 *  invalid characters would otherwise count as usable. */
function decodeBase64UrlStrict(value: unknown): Buffer | null {
  if (typeof value !== 'string' || !value || value.length > 1024) return null
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.toString('base64url') !== value) return null
  return bytes
}

/**
 * A JWKS entry this door can actually verify with: a parseable RSA
 * signing key of real strength. Anything else must not count as a
 * fetched set — caching it would let the refetch floor refuse the
 * retry that could recover while verifying nothing — and must
 * never be selected for verification:
 *
 * - kid present and bounded; use/alg, when spelled, are sig/RS256;
 * - key_ops, when spelled, is an array of exactly the public
 *   'verify' operation (a bare string, a 'sign'/'encrypt' grant,
 *   or a non-string entry is a malformed key, not a signing key);
 * - the modulus is canonical base64url, odd, 2048–4096 bits (a
 *   512-bit modulus is factorable, a megabyte modulus is a
 *   verification-cost amplifier), and the exponent is canonical,
 *   odd, at least 3, at most 8 bytes, and below the modulus
 *   (e=1 or an even e is not an RSA public exponent);
 * - the whole JWK actually parses as an RSA public key of at
 *   least 2048 bits in Node's crypto — shape checks alone once let
 *   an unparseable n/e pair count as a cacheable set.
 */
export function isUsableAppleJwk(key: AppleJwk): boolean {
  if (!key || typeof key !== 'object') return false
  if (key.kty !== 'RSA') return false
  if (typeof key.kid !== 'string' || !key.kid || key.kid.length > 255) return false
  if (key.use !== undefined && key.use !== 'sig') return false
  if (key.alg !== undefined && key.alg !== 'RS256') return false
  if (key.key_ops !== undefined) {
    if (!Array.isArray(key.key_ops) || !key.key_ops.length) return false
    if (!key.key_ops.every((op) => op === 'verify')) return false
  }
  const n = decodeBase64UrlStrict(key.n)
  const e = decodeBase64UrlStrict(key.e)
  if (!n || !e) return false
  if (n.length < 256 || n.length > 512) return false
  const modulusBits = (n.length - 1) * 8 + (32 - Math.clz32(n[0]))
  if (modulusBits < 2048 || modulusBits > 4096) return false
  if ((n[n.length - 1] & 1) === 0) return false
  if (e.length > 8) return false
  const exponent = e.reduce((acc, byte) => acc * 256n + BigInt(byte), 0n)
  if (exponent < 3n || (exponent & 1n) === 0n) return false
  const modulus = n.reduce((acc, byte) => acc * 256n + BigInt(byte), 0n)
  if (exponent >= modulus) return false
  try {
    const publicKey = createPublicKey({ key: key as never, format: 'jwk' })
    if (publicKey.asymmetricKeyType !== 'rsa') return false
    const details = publicKey.asymmetricKeyDetails
    if (!details || typeof details.modulusLength !== 'number' || details.modulusLength < 2048) return false
  } catch {
    return false
  }
  return true
}

export function usableAppleJwksKeys(keys: readonly AppleJwk[]): AppleJwk[] {
  return keys.filter(isUsableAppleJwk)
}

/** The kid an identity token claims, or null when the token is not
 *  even shaped like one (three segments, RS256 header, string kid).
 *  Read before signature verification only to pick the JWKS key —
 *  nothing in the header or payload is trusted until jwt.verify has
 *  run against that key. */
export function appleTokenKid(token: string): string | null {
  if (!token || token.length > APPLE_TOKEN_MAX_LENGTH) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Record<string, unknown>
    if (header.alg !== 'RS256') return null
    return typeof header.kid === 'string' && header.kid ? header.kid : null
  } catch {
    return null
  }
}

export type AppleVerifyResult =
  | { ok: true; claims: AppleClaims }
  | { ok: false; reason: 'invalid' | 'unknown-key' }

/**
 * Verify an identity token against a JWKS key set (fetched and cached
 * by the caller). 'unknown-key' means the token's kid is not in the
 * set — the caller may refresh the JWKS once (Apple rotates keys) and
 * retry; every other failure is simply 'invalid'.
 */
export function verifyAppleIdentityToken(
  token: string,
  audiences: readonly string[],
  keys: readonly AppleJwk[],
  rawNonce: string | null,
): AppleVerifyResult {
  const kid = appleTokenKid(token)
  if (!kid || !audiences.length) return { ok: false, reason: 'invalid' }
  // Every usable key carrying the kid is tried, not just the
  // first: a set that spells a kid twice (rotation overlap, or a
  // poisoned first entry shadowing the real key) must not lock
  // out — or wave through — on whichever entry happens to lead.
  const candidates = keys.filter((k) => k.kid === kid && isUsableAppleJwk(k))
  if (!candidates.length) return { ok: false, reason: 'unknown-key' }
  let signatureFailed = false
  for (const jwk of candidates) {
    let payload: Record<string, unknown>
    try {
      const publicKey = createPublicKey({ key: jwk as never, format: 'jwk' })
      const verified = jwt.verify(token, publicKey.export({ type: 'spki', format: 'pem' }) as string, {
        algorithms: ['RS256'],
        issuer: APPLE_ISSUER,
        audience: [...audiences],
      })
      if (typeof verified === 'string') return { ok: false, reason: 'invalid' }
      payload = verified as Record<string, unknown>
    } catch (err) {
      // A signature failure against every candidate is reported
      // as 'unknown-key' so the caller refetches once (floor-
      // bounded): the cached set may hold a rotated-away key
      // under this kid. Any other verdict (expiry, audience,
      // issuer) means a candidate DID authenticate the token and
      // the token itself is wrong — that is simply invalid, and
      // no refetch can change it.
      if (err instanceof Error && err.message === 'invalid signature') {
        signatureFailed = true
        continue
      }
      return { ok: false, reason: 'invalid' }
    }
    const claims = validateAppleClaims(payload, rawNonce)
    if (!claims) return { ok: false, reason: 'invalid' }
    return { ok: true, claims }
  }
  return { ok: false, reason: signatureFailed ? 'unknown-key' : 'invalid' }
}

export type AppleResolution = 'sign-in' | 'email-conflict' | 'create' | 'no-email'

/**
 * What an unlinked-or-linked Apple identity may do. A linked identity
 * signs in. An unlinked one creates a shell account only when Apple
 * shared a verified email that no VibePeep account holds; an email
 * that already has an account is a conflict to surface, never a link
 * to make silently; no email at all cannot create (there would be no
 * address to verify, recover, or contact).
 */
export function appleResolution(input: {
  linkedUserId: string | null
  email: string | null
  emailAccountExists: boolean
}): AppleResolution {
  if (input.linkedUserId) return 'sign-in'
  if (!input.email) return 'no-email'
  if (input.emailAccountExists) return 'email-conflict'
  return 'create'
}

/** The display name Apple shares only on the first authorization,
 *  relayed by the app. Used only when creating the account; a later
 *  sign-in never overwrites the name on record. */
export function sanitiseAppleName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim().replace(/\s+/g, ' ').slice(0, 300)
  return name || null
}

/** How long a fetched JWKS set is served without refetching. */
export const APPLE_JWKS_CACHE_MS = 60 * 60 * 1000
/** Hard ceiling on serving a stale set when refetches keep failing:
 *  past this, a set Apple may have rotated away from (compromised-key
 *  retirement included) must not keep verifying tokens — the door
 *  answers 503 instead. A day is far past any plausible Apple outage
 *  the stale fallback exists to ride out. */
export const APPLE_JWKS_STALE_MAX_MS = 24 * 60 * 60 * 1000
/** Floor between JWKS fetch ATTEMPTS (success or failure), so a flood
 *  of tokens naming unknown kids — or a failing Apple endpoint —
 *  cannot turn this door into a fetch amplifier. The floor runs from
 *  the last attempt, not the last success: keying it on the cached
 *  set's age meant a stale set with failing refetches refetched on
 *  every request. */
export const APPLE_JWKS_REFETCH_FLOOR_MS = 60 * 1000

export type AppleJwksCacheState = {
  /** Keys from the last successful fetch, or null if none ever landed. */
  keys: readonly AppleJwk[] | null
  fetchedAt: number
  lastAttemptAt: number
}

/** Whether a fetch may run now (the attempt floor). */
export function appleJwksFetchAllowed(state: AppleJwksCacheState, now: number): boolean {
  return now - state.lastAttemptAt >= APPLE_JWKS_REFETCH_FLOOR_MS
}

/** The cached set to verify against without fetching, or null when a
 *  fetch is due: a fresh-enough set, or — when the floor forbids a
 *  fetch right now — a stale set still inside its hard ceiling. */
export function appleJwksUsableKeys(state: AppleJwksCacheState, now: number): readonly AppleJwk[] | null {
  if (!state.keys || !state.keys.some(isUsableAppleJwk)) return null
  if (now - state.fetchedAt < APPLE_JWKS_CACHE_MS) return state.keys
  if (!appleJwksFetchAllowed(state, now) && now - state.fetchedAt <= APPLE_JWKS_STALE_MAX_MS) return state.keys
  return null
}

/** The stale fallback after a failed fetch: the previous set, but
 *  only inside its hard ceiling. */
export function appleJwksStaleFallback(state: AppleJwksCacheState, now: number): readonly AppleJwk[] | null {
  if (!state.keys || !state.keys.some(isUsableAppleJwk)) return null
  return now - state.fetchedAt <= APPLE_JWKS_STALE_MAX_MS ? state.keys : null
}

/** Whether a fetched body is a key set worth caching. An empty set
 *  is never cached: it verifies nothing, and caching it would let
 *  the refetch floor refuse the retry that could recover. */
export function appleJwksCacheable(keys: readonly AppleJwk[]): boolean {
  return keys.some(isUsableAppleJwk)
}
