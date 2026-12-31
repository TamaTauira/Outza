import 'server-only'
import { prisma } from '@/lib/db'
import { APP_USER_SELECT } from '@/lib/app-auth'
import { providerEmailVerifiesAccount } from '@/lib/account-trust'
import {
  APPLE_JWKS_MAX_BYTES,
  APPLE_JWKS_URL,
  appleJwksCacheable,
  appleJwksFetchAllowed,
  appleJwksStaleFallback,
  appleJwksUsableKeys,
  appleResolution,
  sanitiseAppleName,
  parseAppleJwksBody,
  verifyAppleIdentityToken,
  type AppleClaims,
  type AppleJwk,
  type AppleJwksCacheState,
} from '@/lib/apple-auth-core'

/**
 * Sign in with Apple, database layer for POST /api/app/v1/auth/apple.
 * The verification and resolution decisions live in
 * lib/apple-auth-core.ts; this module fetches Apple's JWKS (cached,
 * refreshed on key rotation) and resolves a verified identity to an
 * account:
 *
 * - an existing (apple, sub) link signs that account in, stamping
 *   emailVerified only when Apple's verified email IS the account's
 *   address (a relay address Apple vouches for proves nothing about a
 *   different mailbox on the row);
 * - an unlinked identity whose verified email no account holds
 *   creates the shell account a web Google sign-up creates —
 *   CONSUMER, password-less, email verified on Apple's word, birth
 *   year undeclared so the app's age step (with its under-15 closure)
 *   runs before the account is complete. The name Apple shares only
 *   on first authorization is stored then and never overwritten.
 *   Terms acceptance is not recorded at creation, mirroring the web
 *   Google door: the login door carries no acceptance act, and the
 *   app must present the same acceptance prompt the web does;
 * - an unlinked identity whose email already has an account is
 *   refused, never silently linked (the Google door's rule). A
 *   private-relay address therefore gets its own account, separate
 *   from any account under the person's real address.
 */

type AppUserDbRow = {
  id: string
  email: string
  name: string | null
  image: string | null
  role: string
  orgName: string | null
  homeCity: string
  birthYear: number | null
  emailVerified: Date | null
  sessionVersion: number
}

// Cache policy (fresh window, stale ceiling, attempt floor, empty-set
// refusal) lives as pure decisions in lib/apple-auth-core; this module
// only holds the state and runs the fetch.
const jwksState: AppleJwksCacheState = { keys: null, fetchedAt: 0, lastAttemptAt: 0 }

async function fetchAppleKeys(): Promise<AppleJwk[] | null> {
  jwksState.lastAttemptAt = Date.now()
  try {
    const res = await fetch(APPLE_JWKS_URL, { signal: AbortSignal.timeout(5000) })
    if (!res.ok || !res.body) return null
    // Bounded read: the JWKS document is a few KB of RSA keys, so
    // a declared or streamed body past the cap is refused before
    // it is buffered or parsed whole — the fetch target is fixed,
    // but its response size is not this door's to trust.
    if (Number(res.headers.get('content-length')) > APPLE_JWKS_MAX_BYTES) return null
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > APPLE_JWKS_MAX_BYTES) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    const keys = parseAppleJwksBody(new TextDecoder().decode(bytes))
    if (!keys) return null
    // An empty set is not cached (it would verify nothing while the
    // attempt floor refused the recovering retry); the previous set,
    // if any, stays for the stale fallback.
    if (!appleJwksCacheable(keys)) return null
    jwksState.keys = keys
    jwksState.fetchedAt = Date.now()
    return keys
  } catch {
    return null
  }
}

export type AppleExchangeResult =
  | { ok: true; user: AppUserDbRow; isNewAccount: boolean; isPrivateEmail: boolean }
  | { ok: false; status: 401 | 409 | 503; error: string }

const INVALID_APPLE = 'Invalid Apple sign-in.'
const NOT_CONNECTED =
  'That Apple account uses an email that already has a VibePeep account. Sign in with your email and password instead.'
const NO_EMAIL =
  'Apple did not share an email address, so we cannot create an account. Try again and share your email, or sign in with your email and password.'

/**
 * Verify an Apple identity token and resolve it to an account,
 * creating the shell account when the resolution policy allows.
 * Fails closed throughout: an unreachable JWKS is a 503 (honest, and
 * no oracle for token validity), anything unverifiable a generic 401.
 */
export async function exchangeAppleIdentityToken(input: {
  identityToken: string
  rawNonce: string | null
  name: unknown
  audiences: readonly string[]
}): Promise<AppleExchangeResult> {
  const now = Date.now()
  let keys: readonly AppleJwk[] | null = appleJwksUsableKeys(jwksState, now)
  if (!keys) {
    keys = appleJwksFetchAllowed(jwksState, now) ? await fetchAppleKeys() : null
    // Stale-cache fallback: a JWKS fetch failure with a previous key
    // set on hand verifies against the stale set rather than refusing
    // every sign-in — but only inside the set's hard age ceiling
    // (appleJwksStaleFallback): a set Apple rotated away from a day
    // ago must not keep verifying. A cold cache, or a set past its
    // ceiling, plus a failed fetch is an honest 503.
    if (!keys) keys = appleJwksStaleFallback(jwksState, Date.now())
    if (!keys) {
      return { ok: false, status: 503, error: 'Apple sign-in is not available right now. Try again in a little while.' }
    }
  }
  let verified = verifyAppleIdentityToken(input.identityToken, input.audiences, keys, input.rawNonce)
  if (!verified.ok && verified.reason === 'unknown-key') {
    // Apple rotated keys since the cache filled: refresh once (subject
    // to the attempt floor, which runs from the last attempt whether
    // it succeeded or not) and retry. A still-unknown kid after a
    // fresh fetch is just an invalid token.
    if (appleJwksFetchAllowed(jwksState, Date.now())) {
      const fresh = await fetchAppleKeys()
      if (fresh) {
        verified = verifyAppleIdentityToken(input.identityToken, input.audiences, fresh, input.rawNonce)
      }
    }
  }
  if (!verified.ok) return { ok: false, status: 401, error: INVALID_APPLE }
  return resolveAppleClaims(verified.claims, input.name)
}

async function resolveAppleClaims(claims: AppleClaims, rawName: unknown): Promise<AppleExchangeResult> {
  const linked = await prisma.account.findUnique({
    where: { provider_providerAccountId: { provider: 'apple', providerAccountId: claims.sub } },
    select: { userId: true },
  })
  const emailAccount = !linked && claims.email
    ? await prisma.user.findUnique({ where: { email: claims.email }, select: { id: true } })
    : null
  const resolution = appleResolution({
    linkedUserId: linked?.userId ?? null,
    email: claims.email,
    emailAccountExists: !!emailAccount,
  })
  if (resolution === 'email-conflict') return { ok: false, status: 409, error: NOT_CONNECTED }
  if (resolution === 'no-email') return { ok: false, status: 409, error: NO_EMAIL }
  if (resolution === 'sign-in' && linked) {
    const user = await prisma.user.findUnique({ where: { id: linked.userId }, select: APP_USER_SELECT })
    if (!user) return { ok: false, status: 409, error: NOT_CONNECTED }
    // Returning-user stamp, narrower than the Google door's: only
    // when the mailbox Apple vouches for is the account's own address.
    if (!user.emailVerified && claims.emailVerified && providerEmailVerifiesAccount(claims.email, user.email)) {
      const stamped = new Date()
      const written = await prisma.user
        .updateMany({ where: { id: user.id, emailVerified: null }, data: { emailVerified: stamped } })
        .catch((err) => {
          console.error('[app-auth] apple verify', err instanceof Error ? err.message : err)
          return null
        })
      // The payload claims verified only when the write actually
      // landed — never a verified state the database does not hold.
      if (written && written.count === 1) {
        return { ok: true, user: { ...user, emailVerified: stamped }, isNewAccount: false, isPrivateEmail: claims.isPrivateEmail }
      }
      // A zero-row stamp usually means a concurrent verify landed
      // first (the where clause requires emailVerified: null):
      // reread rather than report the stale unverified state.
      const reread = await prisma.user
        .findUnique({ where: { id: user.id }, select: { emailVerified: true } })
        .catch(() => null)
      if (reread?.emailVerified) {
        return { ok: true, user: { ...user, emailVerified: reread.emailVerified }, isNewAccount: false, isPrivateEmail: claims.isPrivateEmail }
      }
    }
    return { ok: true, user, isNewAccount: false, isPrivateEmail: claims.isPrivateEmail }
  }
  // Create: the shell account. emailVerified is stamped on Apple's
  // word (validateAppleClaims already refused an unverified email),
  // birthYear stays null for the age step, and the first-auth name is
  // the only name this door ever writes.
  try {
    const user = await prisma.user.create({
      data: {
        email: claims.email as string,
        name: sanitiseAppleName(rawName),
        emailVerified: new Date(),
        accounts: {
          create: { type: 'oauth', provider: 'apple', providerAccountId: claims.sub },
        },
      },
      select: APP_USER_SELECT,
    })
    return { ok: true, user, isNewAccount: true, isPrivateEmail: claims.isPrivateEmail }
  } catch (err) {
    // A concurrent first sign-in for the same Apple identity (or the
    // same email registering by password) won the race: re-resolve
    // once against the rows that now exist rather than answering 500.
    if ((err as { code?: unknown })?.code === 'P2002') {
      const relinked = await prisma.account.findUnique({
        where: { provider_providerAccountId: { provider: 'apple', providerAccountId: claims.sub } },
        select: { userId: true },
      })
      if (relinked) {
        const user = await prisma.user.findUnique({ where: { id: relinked.userId }, select: APP_USER_SELECT })
        if (user) return { ok: true, user, isNewAccount: false, isPrivateEmail: claims.isPrivateEmail }
      }
      return { ok: false, status: 409, error: NOT_CONNECTED }
    }
    throw err
  }
}
