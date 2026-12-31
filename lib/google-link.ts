import { decode } from 'next-auth/jwt'
import { sign, verify } from '@/lib/newsletter/links'

/**
 * Connect-Google intent (account linking, owner decision 2026-12-14).
 *
 * Turning off `allowDangerousEmailAccountLinking` stops Auth.js from
 * silently merging a Google sign-in into a same-email password account.
 * The safe way to join the two is deliberate: a signed-in person asks,
 * from account settings, to connect Google. Auth.js core already links
 * an unlinked OAuth identity to the session holder (and refuses one
 * owned by another account) — what it cannot know is that the flow was
 * a *connect* rather than a sign-in, or where to send the person back
 * to. That intent rides in a short-lived signed cookie:
 *
 * - the settings surface asks POST /api/me/google to mint it (only a
 *   live session can), naming the account and the settings page;
 * - the signIn callback reads it to answer inside settings (connected /
 *   already-someone-else's) instead of dropping the person on the login
 *   door, and to keep a connect from running the sign-up onboarding.
 *
 * The token is HMAC-signed with the email-link machinery
 * (lib/newsletter/links): a visitor cannot mint one for another
 * account, and it dies ten minutes after it is issued.
 *
 * A valid token is NOT proof of anything on its own. The callback only
 * honours it through resolveGoogleLinkIntent(), which additionally
 * requires the request's session JWT to decode to the very account the
 * token names — so a leftover, borrowed or planted intent can never
 * arbitrate for a different (or absent) session, and the intent is
 * single-use: the callback burns the cookie when it consumes one.
 */

export const GOOGLE_LINK_COOKIE = 'vp-link-google'

/** Ten minutes, matching the vp-auth-role / vp-auth-digest cookies. */
export const GOOGLE_LINK_TTL_MS = 600_000

const PURPOSE = 'google-link'

/** The two settings surfaces a connect can start from. */
export const GOOGLE_LINK_RETURNS = ['/account', '/promoter/settings'] as const
export type GoogleLinkReturn = (typeof GOOGLE_LINK_RETURNS)[number]

const RETURN_CODES: Record<GoogleLinkReturn, string> = { '/account': 'a', '/promoter/settings': 'p' }
const CODE_RETURNS: Record<string, GoogleLinkReturn> = { a: '/account', p: '/promoter/settings' }

export function googleLinkIntent(userId: string, returnTo: GoogleLinkReturn, now: Date = new Date()): string {
  const exp = String(Math.floor((now.getTime() + GOOGLE_LINK_TTL_MS) / 1000))
  const code = RETURN_CODES[returnTo]
  return [userId, code, exp, sign(userId, code, exp, PURPOSE)].join('.')
}

/** Returns the intent, or null for a forged, malformed or expired token. */
export function verifyGoogleLinkIntent(
  token: string | null | undefined,
  now: Date = new Date(),
): { userId: string; returnTo: GoogleLinkReturn } | null {
  if (typeof token !== 'string' || !token) return null
  const parts = token.split('.')
  if (parts.length !== 4) return null
  const [userId, code, exp, sig] = parts
  const returnTo = CODE_RETURNS[code]
  if (!userId || !returnTo || !/^\d+$/.test(exp)) return null
  if (Number(exp) * 1000 < now.getTime()) return null
  if (!verify(sig, userId, code, exp, PURPOSE)) return null
  return { userId, returnTo }
}

/**
 * Where a connect attempt stands, from who (if anyone) already owns the
 * Google identity:
 * - 'connected' — it is already linked to the account that asked;
 * - 'inuse' — it belongs to a different account: refuse, never re-link;
 * - 'link' — unlinked: core links it to the session holder next.
 */
export function linkIntentOutcome(intentUserId: string, linkedUserId: string | null): 'connected' | 'inuse' | 'link' {
  if (!linkedUserId) return 'link'
  return linkedUserId === intentUserId ? 'connected' : 'inuse'
}

const SESSION_COOKIE_BASES = ['__Secure-authjs.session-token', 'authjs.session-token']

type CookiePair = { name: string; value: string }

/** Reassembles the (possibly chunked) Auth.js session token, or null. */
function readSessionToken(pairs: readonly CookiePair[]): { token: string; salt: string } | null {
  for (const base of SESSION_COOKIE_BASES) {
    const exact = pairs.find((c) => c.name === base)
    if (exact?.value) return { token: exact.value, salt: base }
    const chunks = pairs
      .filter((c) => c.name.startsWith(`${base}.`))
      .map((c) => ({ idx: Number(c.name.slice(base.length + 1)), value: c.value }))
      .filter((c) => Number.isInteger(c.idx) && c.idx >= 0)
      .sort((a, b) => a.idx - b.idx)
    // Chunks must be contiguous from 0: a gap reassembles a token
    // that was never minted, and the caller now fails closed on a
    // present-but-undecodable session cookie.
    if (chunks.length > 0 && chunks.every((c, i) => c.idx === i && c.value)) {
      return { token: chunks.map((c) => c.value).join(''), salt: base }
    }
  }
  return null
}

/**
 * The one door through which the signIn callback may honour an intent:
 * the token must verify AND the request's session JWT must decode to
 * the account the token names. Anything else — no intent cookie, a
 * forged or expired token, no decodable session, a session belonging
 * to someone else — returns null and the callback falls back to
 * ordinary Auth.js handling. Never throws: a broken intent must not
 * break the Google door itself.
 */
export type SessionIdentity = { userId: string; sessionVersion: number }

/** Whether the request carries any session cookie at all (whole or
 *  chunked, either scheme). The no-intent sever check keys on this:
 *  a present-but-undecodable session cookie is NOT the same as no
 *  session — core might still arbitrate a link on it, and a severed
 *  session must never do that, so presence without a decodable
 *  identity fails closed. An empty value is a cleared cookie. */
export function hasSessionCookie(pairs: readonly CookiePair[]): boolean {
  return pairs.some(
    (c) => !!c.value && SESSION_COOKIE_BASES.some((base) => c.name === base || c.name.startsWith(`${base}.`)),
  )
}

/**
 * The attributes a cookie CLEAR must carry to actually clear. A
 * `__Secure-` (or `__Host-`) prefixed cookie is only honoured by
 * the browser when the Set-Cookie carries `Secure` (and, for
 * `__Host-`, `Path=/` with no Domain) — a bare
 * `name=; Path=/; Max-Age=0` clear is silently dropped, the refused
 * session cookie survives, and every Google retry trips the same
 * fail-closed check forever. The clear therefore mirrors the
 * attributes the cookie was set with: httpOnly, sameSite lax,
 * path /, and secure whenever the name's prefix demands it or the
 * deployment is production (where the session cookie is
 * `__Secure-` prefixed in the first place).
 */
export function cookieClearOptions(
  name: string,
  production: boolean,
): { path: '/'; maxAge: 0; httpOnly: true; sameSite: 'lax'; secure: boolean } {
  return {
    path: '/',
    maxAge: 0,
    httpOnly: true,
    sameSite: 'lax',
    secure: production || name.startsWith('__Secure-') || name.startsWith('__Host-'),
  }
}

/** The session cookie names present, for clearing a refused one so
 *  the person's retry starts from a clean signed-out state instead
 *  of tripping the same fail-closed check forever. */
export function sessionCookieNames(pairs: readonly CookiePair[]): string[] {
  return pairs
    .filter((c) => SESSION_COOKIE_BASES.some((base) => c.name === base || c.name.startsWith(`${base}.`)))
    .map((c) => c.name)
}

/** Who the request's session JWT claims to be, with the
 *  sessionVersion it was minted under (auth.ts's token.sv; a token
 *  without one reads as 0, the jwt callback's own default), or null
 *  when there is no decodable session. Decoding proves the token was
 *  minted by this server; it does NOT prove it is still live — a
 *  password change/reset bumps the row's sessionVersion and severs
 *  provider links, and a token minted before that still decodes.
 *  Callers that act on the session (the connect-Google arbitration)
 *  must revalidate sessionVersion against the row. */
export async function resolveSessionIdentity(
  pairs: readonly CookiePair[],
  secret: string,
): Promise<SessionIdentity | null> {
  try {
    if (!secret) return null
    const session = readSessionToken(pairs)
    if (!session) return null
    const payload = await decode({ token: session.token, secret, salt: session.salt }).catch(() => null)
    const sessionUserId = (payload as { id?: unknown } | null)?.id ?? (payload as { sub?: unknown } | null)?.sub
    if (typeof sessionUserId !== 'string' || !sessionUserId) return null
    const sv = (payload as { sv?: unknown } | null)?.sv
    return { userId: sessionUserId, sessionVersion: typeof sv === 'number' && Number.isInteger(sv) ? sv : 0 }
  } catch {
    return null
  }
}

export async function resolveGoogleLinkIntent(
  pairs: readonly CookiePair[],
  secret: string,
  now: Date = new Date(),
): Promise<{ userId: string; returnTo: GoogleLinkReturn; sessionVersion: number } | null> {
  try {
    const raw = pairs.find((c) => c.name === GOOGLE_LINK_COOKIE)?.value
    if (!raw) return null
    const intent = verifyGoogleLinkIntent(raw, now)
    if (!intent || !secret) return null
    const session = await resolveSessionIdentity(pairs, secret)
    if (!session || session.userId !== intent.userId) return null
    return { ...intent, sessionVersion: session.sessionVersion }
  } catch {
    return null
  }
}
