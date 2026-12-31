import { randomBytes } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { ageState, type AgeState } from '@/lib/profile-shared'
import { accountIsVerified, hashAuthToken, newAuthToken } from '@/lib/account-trust'

/**
 * Native-app sign-in, core (db-free so the decision logic is unit-pinned
 * without a database — the google-onboarding pattern). The web doors sign
 * a person in with a NextAuth JWT cookie (auth.ts); a native app cannot
 * hold that session, so the app API (app/api/app/v1) issues bearer tokens
 * against the same accounts instead:
 *
 * - the ACCESS token is a short-lived HS256 JWT (this module), carrying
 *   the user id and the sessionVersion at issue; every app API call
 *   re-reads the user row and requires the version to still match, so a
 *   password change/reset (which bumps sessionVersion) kills app access
 *   tokens exactly as it kills web sessions;
 * - the REFRESH token is an opaque 256-bit value whose peppered hash is
 *   stored in the existing AuthToken table under purpose 'APP_REFRESH'
 *   (lib/app-auth.ts) — the same table and hashing as password-reset and
 *   email-verification tokens, so no schema change was needed and a
 *   database read never yields a usable token.
 *
 * Design record: the Phase 1 design note in the native-foundation
 * programme folder (token lifetimes, rotation, reuse detection, the
 * revocation matrix, and the Google scope cut).
 */

export const APP_TOKEN_ISSUER = 'vibepeep'
export const APP_TOKEN_AUDIENCE = 'vibepeep-app'
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const APP_REFRESH_PURPOSE = 'APP_REFRESH'
/** Live refresh tokens (devices) one account may hold at once. */
export const MAX_ACTIVE_REFRESH_TOKENS = 10
/** Cap on FAILED refresh attempts for the refresh door, per IP per
 *  hour. Only failures are counted: a legitimate rotation succeeds, so
 *  carrier NATs sharing one address across many subscribers cannot
 *  exhaust the cap with real traffic, while a scripted flood of guessed
 *  or replayed tokens (every one a failure) is still bounded. */
export const REFRESH_ATTEMPT_LIMIT = 600
/** Generic attempt cap for the Google exchange door, per IP per hour. */
export const GOOGLE_ATTEMPT_LIMIT = 60
/** Generic attempt cap for the Apple exchange door, per IP per hour. */
export const APPLE_ATTEMPT_LIMIT = 60

/**
 * The signing secret, from the same env the web session uses. Fails
 * closed (null) when neither variable is set: for a SIGNED token the
 * secret is the only defence, so the in-code fallback the peppered hash
 * in account-trust can tolerate (the raw token is also required there)
 * must never sign access tokens.
 */
export function appTokenSecret(env: Record<string, string | undefined> = process.env): string | null {
  return env.AUTH_SECRET?.trim() || env.NEXTAUTH_SECRET?.trim() || null
}

export function newAppRefreshToken(): string {
  return newAuthToken()
}

export function hashAppRefreshToken(raw: string): string {
  return hashAuthToken(raw)
}

export type AppAccessClaims = { userId: string; sessionVersion: number }

export function signAccessToken(
  user: { id: string; sessionVersion: number; role: string },
  secret: string,
): string {
  return jwt.sign(
    { sv: user.sessionVersion, role: user.role },
    secret,
    {
      algorithm: 'HS256',
      issuer: APP_TOKEN_ISSUER,
      audience: APP_TOKEN_AUDIENCE,
      subject: user.id,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      jwtid: randomBytes(16).toString('hex'),
    },
  )
}

/** Verify an access token's signature, issuer, audience and expiry.
 *  Returns the identity claims, or null for anything else — a malformed,
 *  tampered, expired or foreign token is simply "not signed in". The
 *  sessionVersion is only a claim here; lib/app-auth compares it with
 *  the live user row before trusting it. */
export function verifyAccessToken(token: string, secret: string): AppAccessClaims | null {
  try {
    const payload = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      issuer: APP_TOKEN_ISSUER,
      audience: APP_TOKEN_AUDIENCE,
    })
    if (typeof payload === 'string') return null
    const sub = payload.sub
    const sv = (payload as { sv?: unknown }).sv
    if (typeof sub !== 'string' || !sub) return null
    if (typeof sv !== 'number' || !Number.isInteger(sv) || sv < 0) return null
    return { userId: sub, sessionVersion: sv }
  } catch {
    return null
  }
}

export type RefreshRowDecision = 'ok' | 'missing' | 'reused' | 'expired'

/**
 * What a presented refresh token's stored row means. usedAt is set ONLY
 * by a rotation consume — cap eviction and the password-reset/change
 * and logout burns DELETE their rows instead — so a live row carrying
 * usedAt can only be a rotated token presented a second time: 'reused',
 * the theft signal that triggers the burn-all in lib/app-auth. Expiry
 * is checked first: a dead token is just dead, used or not, because by
 * the time it expires every successor has rotated on and there is
 * nothing left for a burn to protect.
 */
export function refreshRowDecision(
  row: { usedAt: Date | null; expiresAt: Date } | null,
  now: number = Date.now(),
): RefreshRowDecision {
  if (!row) return 'missing'
  if (row.expiresAt.getTime() <= now) return 'expired'
  if (row.usedAt) return 'reused'
  return 'ok'
}

/**
 * Which live refresh rows to evict (delete) before minting one more, so
 * the post-mint count stays within the cap. Input is the account's live
 * (unused, unexpired) rows in any order; the oldest evict first.
 * Eviction deletes rather than marking usedAt, so an evicted device's
 * next refresh reads 'missing' (a plain refusal), never 'reused'.
 */
export function refreshTokensToBurn(
  active: readonly { id: string; createdAt: Date }[],
  cap: number = MAX_ACTIVE_REFRESH_TOKENS,
): string[] {
  const excess = active.length - cap + 1
  if (excess <= 0) return []
  return [...active]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .slice(0, excess)
    .map((r) => r.id)
}

/** Normalise a parsed JSON body: a literal `null` (or any non-object)
 *  becomes an empty object instead of throwing on property access. */
export function asBody(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

export type AppUserRow = {
  id: string
  email: string
  name: string | null
  image: string | null
  role: string
  orgName: string | null
  homeCity: string
  birthYear: number | null
  emailVerified: Date | null
}

export type AppUserPayload = {
  id: string
  email: string
  name: string | null
  image: string | null
  role: string
  orgName: string | null
  homeCity: string
  birthYear: number | null
  emailVerified: boolean
  ageState: AgeState
}

/** The profile shape the app doors answer with — the web /api/me field
 *  names, with verification as a boolean and the derived age state the
 *  app routes on (an undeclared year is 'unascertained', never 'adult'). */
export function appUserPayload(row: AppUserRow): AppUserPayload {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    image: row.image,
    role: row.role,
    orgName: row.orgName,
    homeCity: row.homeCity,
    birthYear: row.birthYear,
    emailVerified: accountIsVerified(row.emailVerified),
    ageState: ageState(row.birthYear),
  }
}
