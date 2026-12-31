import 'server-only'
import { createHash } from 'node:crypto'
import { prisma } from '@/lib/db'
import { AUTH_ATTEMPT_WINDOW_MS, checkLoginThrottle, clearLoginFailures, logLoginThrottled, loginRequestIp, recordLoginFailure, takeAuthAttempt } from '@/lib/login-rate-limit'
import { peekRateLimit, takeRateLimit } from '@/lib/upload-rate-limit'
import { comparePasswordOrDummy } from '@/lib/credential-timing'
import { conservativeAge, MIN_AGE, parseBirthYear, under16GeoBlock } from '@/lib/profile-shared'
import { claimFirstDeclaration, firstDeclarationEffects } from '@/lib/google-onboarding'
import { deleteAccountWithData } from '@/lib/account-close'
import { emailSendingEnabled } from '@/lib/email'
import {
  ACCESS_TOKEN_TTL_SECONDS,
  APP_REFRESH_PURPOSE,
  asBody,
  APPLE_ATTEMPT_LIMIT,
  GOOGLE_ATTEMPT_LIMIT,
  REFRESH_ATTEMPT_LIMIT,
  REFRESH_TOKEN_TTL_MS,
  appTokenSecret,
  appUserPayload,
  hashAppRefreshToken,
  newAppRefreshToken,
  refreshRowDecision,
  refreshTokensToBurn,
  signAccessToken,
  verifyAccessToken,
  type AppUserPayload,
  type AppUserRow,
} from '@/lib/app-auth-core'

/**
 * Native-app sign-in, database layer. The pure decisions live in
 * lib/app-auth-core.ts; this module wires them to the account system so
 * the app doors behave exactly like the web doors they parallel:
 *
 * - password login runs the SAME shared failure throttle and the SAME
 *   bcrypt compare as /api/auth/login and the credentials authorize()
 *   in auth.ts (RT-C29: one throttle for every door, so no door can be
 *   used to walk around another);
 * - every gate reads the user row fresh (the ageDeclarationGate
 *   stance), never a token claim — the access token's sessionVersion
 *   claim is compared with the live row on every call, so the
 *   revocation the web gets from its jwt callback lands here too;
 * - the age step mirrors PATCH /api/me's declaration branch primitive
 *   for primitive (see declareBirthYear below).
 */

export { appTokenSecret, asBody }

export const APP_USER_SELECT = {
  id: true, email: true, name: true, image: true, role: true, orgName: true,
  homeCity: true, birthYear: true, emailVerified: true, sessionVersion: true,
} as const

type AppUserDbRow = AppUserRow & { sessionVersion: number }

export type AppTokenPair = {
  accessToken: string
  refreshToken: string
  tokenType: 'Bearer'
  expiresIn: number
  user: AppUserPayload
}

const INVALID_CREDENTIALS = 'Invalid email or password'
const THROTTLE_MESSAGE = 'Too many failed sign-in attempts. Try again in a little while.'
const INVALID_REFRESH = 'That sign-in has expired. Please sign in again.'

function ipAttemptKey(scope: string, ip: string | null): string {
  return `${scope}:ip:${createHash('sha256').update(ip ?? 'unknown').digest('hex').slice(0, 32)}`
}

/**
 * The password door for the app. Mirrors POST /api/auth/login's order of
 * operations exactly: throttle judged before the compare (a throttled
 * attempt never runs bcrypt), one generic refusal for unknown address,
 * password-less (Google-created) account and wrong password alike,
 * failures recorded against both counters, a success clearing the email
 * counter.
 */
export type LoginWithPasswordResult =
  | { ok: true; user: AppUserDbRow }
  | { ok: false; status: 401 | 429; error: string; retryAfterSec?: number }

export async function loginWithPassword(
  emailRaw: string,
  password: string,
  ip: string | null,
): Promise<LoginWithPasswordResult> {
  const email = emailRaw.trim().toLowerCase()
  // Empty credentials refused before throttle/compare, mirroring
  // auth.ts: no account matches, nothing to enumerate, and the dummy
  // bcrypt compare must not run unbounded on empty input.
  if (!email || !password) {
    return { ok: false, status: 401, error: INVALID_CREDENTIALS }
  }
  if (email) {
    const throttle = await checkLoginThrottle(email, ip)
    if (throttle.throttled) {
      logLoginThrottled(throttle)
      return { ok: false, status: 429, error: THROTTLE_MESSAGE, retryAfterSec: throttle.retryAfterSec }
    }
  }
  const found = email
    ? await prisma.user.findUnique({ where: { email }, select: { ...APP_USER_SELECT, password: true } })
    : null
  // One generic refusal for unknown address, password-less
  // (Google-created) account and wrong password alike — the web check
  // door's shape. F-15: the compare runs against a dummy hash when
  // there is no stored password, so refusal timing matches the
  // wrong-password path instead of enumerating accounts.
  if (!(await comparePasswordOrDummy(password, found?.password))) {
    if (email) await recordLoginFailure(email, ip)
    return { ok: false, status: 401, error: INVALID_CREDENTIALS }
  }
  await clearLoginFailures(email)
  const { password: _password, ...user } = found
  return { ok: true, user }
}

/** Mint a fresh access + refresh pair for a signed-in user, enforcing
 *  the live-device cap (the oldest refresh tokens are evicted first —
 *  DELETED, not marked used: usedAt means "consumed by a rotation" and
 *  nothing else, so an evicted device's next refresh is a plain
 *  refusal, never a false theft alarm). */
export async function issueAppTokens(user: AppUserDbRow, secret: string): Promise<AppTokenPair> {
  const now = new Date()
  const raw = newAppRefreshToken()
  // Evict-then-mint inside one transaction under a per-account
  // advisory lock, so concurrent sign-ins cannot each read the live
  // set, evict against the same snapshot, and mint past the
  // live-device cap together.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-refresh-issue:${user.id}`}))`
    const active = await tx.authToken.findMany({
      where: { userId: user.id, purpose: APP_REFRESH_PURPOSE, usedAt: null, expiresAt: { gt: now } },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    })
    const evict = refreshTokensToBurn(active)
    if (evict.length) {
      await tx.authToken.deleteMany({ where: { id: { in: evict } } })
    }
    await tx.authToken.create({
      data: {
        userId: user.id,
        purpose: APP_REFRESH_PURPOSE,
        tokenHash: hashAppRefreshToken(raw),
        expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
      },
    })
  })
  return {
    accessToken: signAccessToken(user, secret),
    refreshToken: raw,
    tokenType: 'Bearer',
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    user: appUserPayload(user),
  }
}

/**
 * Resolve a request's bearer token to its user row, or null. The row is
 * read fresh and the token's sessionVersion claim must still match it:
 * a password change/reset (sessionVersion bump) or a deleted account
 * ends app access on the next call, not at token expiry.
 */
export async function authenticateAppRequest(req: Request): Promise<AppUserDbRow | null> {
  const secret = appTokenSecret()
  if (!secret) return null
  const header = req.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match) return null
  const claims = verifyAccessToken(match[1].trim(), secret)
  if (!claims) return null
  const row = await prisma.user
    .findUnique({ where: { id: claims.userId }, select: APP_USER_SELECT })
    .catch(() => null)
  if (!row || row.sessionVersion !== claims.sessionVersion) return null
  return row
}

/** Burn every live app refresh token for a user by DELETING the live
 *  rows. Consumed rows (usedAt set, kept as reuse-detection husks) stay:
 *  deleting them would blind the reuse arm. A burned token presented
 *  later finds no row and is refused as unknown — it must NOT read as
 *  'reused', or housekeeping burns (this function, the password flows,
 *  cap eviction) would trip the theft alarm on innocent devices. Used
 *  here by the refresh-reuse arm; the two password flows run the
 *  equivalent delete with the same purpose constant (resetPassword
 *  inside its existing transaction, the password-change route inside
 *  its own). */
export async function revokeAllAppRefreshTokens(userId: string): Promise<void> {
  await prisma.authToken.deleteMany({
    where: { userId, purpose: APP_REFRESH_PURPOSE, usedAt: null },
  })
}

/**
 * Rotate a refresh token: consume it atomically and mint a fresh pair.
 * A consumed token presented again is treated as theft — every live
 * refresh token for the account burns and the person signs in again.
 * Every refusal carries the same message so the door is no oracle for
 * which check failed.
 */
export async function rotateAppRefreshToken(
  raw: string,
  ip: string | null,
  secret: string,
): Promise<{ ok: true; pair: AppTokenPair } | { ok: false; status: 401 | 429; error: string; retryAfterSec?: number }> {
  // Failures-only attempt cap: peek at the failure count first and
  // record only refusals. A successful rotation never counts, so real
  // traffic behind a shared carrier address cannot exhaust the cap;
  // a guessing or replay flood is all failures and still bounded.
  // Fails open on counter errors, like the rest of the limiter family.
  const key = ipAttemptKey('app-refresh', ip)
  const peek = await peekRateLimit(key, AUTH_ATTEMPT_WINDOW_MS).catch(() => null)
  if (peek && peek.count >= REFRESH_ATTEMPT_LIMIT) {
    return { ok: false, status: 429, error: THROTTLE_MESSAGE, retryAfterSec: peek.retryAfterSec }
  }
  const fail = async (): Promise<{ ok: false; status: 401; error: string }> => {
    await takeRateLimit(key, REFRESH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS).catch(() => {})
    return { ok: false, status: 401, error: INVALID_REFRESH }
  }
  if (!raw) return fail()
  const row = await prisma.authToken.findUnique({
    where: { tokenHash: hashAppRefreshToken(raw) },
    select: { id: true, userId: true, purpose: true, usedAt: true, expiresAt: true },
  })
  const owned = row && row.purpose === APP_REFRESH_PURPOSE ? row : null
  const decision = refreshRowDecision(owned, Date.now())
  if (decision === 'reused' && owned) {
    await revokeAllAppRefreshTokens(owned.userId)
    // The husk is spent as evidence: delete it too, or anyone holding
    // the dead token could keep re-tripping this alarm and burning the
    // person's fresh sessions for the rest of its 30-day life. A later
    // presentation of the same value reads 'missing' — a plain refusal.
    await prisma.authToken.deleteMany({ where: { id: owned.id } })
    console.warn('[app-auth] refresh token reuse detected; all app sessions revoked for user', owned.userId)
    return fail()
  }
  if (decision !== 'ok' || !owned) return fail()
  const user = await prisma.user.findUnique({ where: { id: owned.userId }, select: APP_USER_SELECT })
  if (!user) return fail()
  const consumed = await prisma.authToken.updateMany({
    where: { id: owned.id, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  })
  if (consumed.count !== 1) return fail()
  // A password change/reset landing mid-rotation bumps sessionVersion
  // and deletes the live rows; re-read before minting so a rotation
  // cannot carry a session across that revocation. The presented token
  // stays consumed either way — the person simply signs in again.
  const after = await prisma.user.findUnique({ where: { id: user.id }, select: { sessionVersion: true } })
  if (!after || after.sessionVersion !== user.sessionVersion) return fail()
  const pair = await issueAppTokens(user, secret)
  return { ok: true, pair }
}

/** Logout on one device: burn the presented refresh token (scoped to
 *  its owner, so a token can never burn another account's session) by
 *  deleting its row — a later presentation reads 'missing', never a
 *  false 'reused'. The access token is stateless and dies at its own
 *  expiry or the next sessionVersion bump; the client discards it. */
export async function revokeAppRefreshToken(userId: string, raw: string): Promise<number> {
  if (!raw) return 0
  const deleted = await prisma.authToken.deleteMany({
    where: { userId, purpose: APP_REFRESH_PURPOSE, tokenHash: hashAppRefreshToken(raw), usedAt: null },
  })
  return deleted.count
}

/** Attempt cap for the Google exchange door (bounds token probing). */
export async function takeGoogleAttempt(ip: string | null): Promise<{ allowed: boolean; retryAfterSec: number }> {
  return takeAuthAttempt(ipAttemptKey('app-google', ip), GOOGLE_ATTEMPT_LIMIT)
}

/** Attempt cap for the Apple exchange door (bounds token probing). */
export async function takeAppleAttempt(ip: string | null): Promise<{ allowed: boolean; retryAfterSec: number }> {
  return takeAuthAttempt(ipAttemptKey('app-apple', ip), APPLE_ATTEMPT_LIMIT)
}

export { loginRequestIp }

export type BirthYearResult =
  | { ok: true; user: AppUserPayload; welcome: { email: string; name: string | null } | null }
  | { ok: false; status: number; error: string; accountClosed?: boolean }

/**
 * The age step for the app door — PATCH /api/me's declaration branch
 * with the same primitives in the same order, minus the two artefacts
 * that only exist in a browser (the vp-auth-role intent cookie and the
 * vp-auth-digest tick, which the app door has no cookies to carry and
 * must not be able to invent):
 *
 * - a plausible under-15 FIRST declaration closes the shell account on
 *   the spot (deleteAccountWithData), answering the web's 403 +
 *   accountClosed body;
 * - parseBirthYear validation, then the EU/UK under-16 geo block on the
 *   same country header the web reads;
 * - a first declaration writes through claimFirstDeclaration (atomic on
 *   birthYear still null), and the completion effects are decided by
 *   firstDeclarationEffects with roleIntent null — the Google welcome
 *   still fires exactly once when due (the route sends it via after());
 * - an account that already has a year gets the ordinary validated edit.
 */
export async function declareBirthYear(
  userId: string,
  rawYear: unknown,
  country: string | null,
): Promise<BirthYearResult> {
  const current = await prisma.user.findUnique({
    where: { id: userId },
    select: { birthYear: true, email: true, name: true, role: true, createdAt: true, password: true },
  })
  if (!current) return { ok: false, status: 401, error: 'Please sign in to do that.' }
  const isFirstDeclaration = current.birthYear == null
  if (isFirstDeclaration && (current.role === 'CONSUMER' || current.role === 'PROMOTER')) {
    const raw = typeof rawYear === 'number' && Number.isFinite(rawYear)
      ? String(rawYear)
      : typeof rawYear === 'string' ? rawYear.trim() : ''
    if (/^\d{4}$/.test(raw)) {
      const declaredAge = conservativeAge(Number(raw))
      if (declaredAge >= -1 && declaredAge < MIN_AGE) {
        try {
          await deleteAccountWithData({ id: userId, email: current.email, name: current.name })
        } catch (err) {
          console.error('[app-age-step] shell delete failed', err instanceof Error ? err.message : err)
          return { ok: false, status: 500, error: 'Could not finish that. Please give it another go.' }
        }
        return {
          ok: false,
          status: 403,
          error: `You need to be ${MIN_AGE} or older to use VibePeep`,
          accountClosed: true,
        }
      }
    }
  }
  const p = parseBirthYear(rawYear)
  if (p.error || p.year == null) {
    return { ok: false, status: 400, error: p.error ?? 'Enter the year you were born' }
  }
  const geo = under16GeoBlock(country, p.year)
  if (geo) return { ok: false, status: 403, error: geo }
  let welcome: { email: string; name: string | null } | null = null
  if (!isFirstDeclaration) {
    await prisma.user.update({ where: { id: userId }, data: { birthYear: p.year } })
  } else {
    const effects = firstDeclarationEffects(current, {
      roleIntent: null,
      now: Date.now(),
      mailEnabled: emailSendingEnabled(),
    })
    const won = await claimFirstDeclaration(prisma, userId, { birthYear: p.year })
    if (won && effects.welcomeDue) {
      welcome = { email: current.email, name: current.name }
    }
  }
  const row = await prisma.user.findUnique({ where: { id: userId }, select: APP_USER_SELECT })
  if (!row) return { ok: false, status: 401, error: 'Please sign in to do that.' }
  return { ok: true, user: appUserPayload(row), welcome }
}
