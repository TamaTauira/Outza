import 'server-only'
import { cookies } from 'next/headers'
import NextAuth from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import Google from 'next-auth/providers/google'
import { PrismaAdapter } from '@auth/prisma-adapter'
import { prisma } from '@/lib/db'
import { ageState } from '@/lib/profile-shared'
import { checkLoginThrottle, clearLoginFailures, logLoginThrottled, loginRequestIp, recordLoginFailure } from '@/lib/login-rate-limit'
import { creationStampDue } from '@/lib/google-onboarding'
import { armGoogleLinkGuard, runWithGoogleLinkGuardStore, withAccountTokensStripped } from '@/lib/auth-adapter'
import { GOOGLE_LINK_COOKIE, cookieClearOptions, hasSessionCookie, linkIntentOutcome, resolveGoogleLinkIntent, resolveSessionIdentity, sessionCookieNames } from '@/lib/google-link'
import { comparePasswordOrDummy } from '@/lib/credential-timing'
import { providerEmailVerifiesAccount } from '@/lib/account-trust'

/** How often a live session re-checks its user row (revocation, role, name). */
const SESSION_REVALIDATE_MS = 60_000

const secureCookies = process.env.NODE_ENV === 'production'
const cookieOpts = { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: secureCookies }

const nextAuth = NextAuth({
  // F-07: the wrapper stops the adapter persisting the Account
  // table's OAuth tokens (refresh/access/id), which nothing in the
  // app ever reads back — see lib/auth-adapter.ts. The guarded
  // linker is the atomic half of the connect-Google sever check:
  // when the signIn callback armed a guard, the link insert runs in
  // the same transaction that re-checks sessionVersion under the
  // user row's lock (the no-op updateMany takes the lock; a
  // password change/reset that already bumped the version makes it
  // match zero rows, and one still in flight waits on the lock and
  // then severs this link in its own transaction). Zero rows throws,
  // so core never completes a link onto a severed session.
  adapter: withAccountTokensStripped(PrismaAdapter(prisma), async (account, guard) =>
    prisma.$transaction(async (tx) => {
      const locked = await tx.user.updateMany({
        where: { id: guard.userId, sessionVersion: guard.sessionVersion },
        data: { sessionVersion: guard.sessionVersion },
      })
      if (locked.count !== 1) throw new Error('[auth] google link refused: session no longer live')
      return tx.account.create({
        data: account as Parameters<typeof tx.account.create>[0]['data'],
      })
    }),
  ),
  session: { strategy: 'jwt' },
  trustHost: true,
  pages: { signIn: '/login' },
  cookies: {
    state: { name: 'authjs.state', options: cookieOpts },
    pkceCodeVerifier: { name: 'authjs.pkce.code_verifier', options: cookieOpts },
  },
  logger: {
    error(error) { console.error('[auth]', error) },
  },
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      // Deliberately NO allowDangerousEmailAccountLinking (owner decision
      // 2026-12-14): a Google sign-in whose email matches a password
      // account must not silently merge into it — a planted password
      // account would otherwise be handed to whoever later arrives via
      // Google, password and all. Core answers that collision with
      // OAuthAccountNotLinked, and the login door explains it. Joining
      // Google to an account happens only deliberately, from account
      // settings (see the signIn callback's connect branch).
    }),
    Credentials({
      credentials: { email: { label: 'Email' }, password: { label: 'Password', type: 'password' } },
      async authorize(creds, request) {
        const email = String(creds?.email ?? '').trim().toLowerCase()
        const password = String(creds?.password ?? '')
        if (!email || !password) return null
        // RT-C29: this door shares the failure throttle with
        // /api/auth/login (lib/login-rate-limit) — the browser sign-in
        // comes through here, so a limit that lived only on the check
        // endpoint would be walked around. A throttled attempt is refused
        // as an ordinary failed sign-in: Auth.js owns this door's
        // response shape, and a distinct throttle signal would hand
        // probers an oracle. The trip is logged by logLoginThrottled.
        const ip = loginRequestIp(request as { headers?: { get(name: string): string | null } } | undefined)
        const throttle = await checkLoginThrottle(email, ip)
        if (throttle.throttled) {
          logLoginThrottled(throttle)
          return null
        }
        const user = await prisma.user.findUnique({ where: { email } })
        // F-15: one compare per attempt, against a dummy hash when the
        // address is unknown or password-less, so refusal timing does
        // not enumerate accounts.
        const ok = await comparePasswordOrDummy(password, user?.password)
        if (!ok) {
          await recordLoginFailure(email, ip)
          return null
        }
        await clearLoginFailures(email)
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          sessionVersion: user.sessionVersion,
          emailVerified: user.emailVerified,
        }
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      if (account?.provider === 'google' && account.providerAccountId) {
        // Connect-Google arbitration (lib/google-link). The settings
        // surfaces mint a signed intent cookie naming the account that
        // asked to connect; core then links an unlinked identity to the
        // session holder and refuses one owned by another account. The
        // intent exists so the answer lands back in settings with a
        // clear message, and so a connect never runs the sign-up
        // onboarding further down. It is honoured ONLY when the
        // request's session JWT decodes to the account the intent
        // names (resolveGoogleLinkIntent): a leftover, borrowed or
        // planted intent can never arbitrate — or stamp anything — for
        // a different or absent session. A failed ownership lookup
        // refuses the connect inside settings: falling through to
        // ordinary handling would let core link on an unchecked
        // session, which is exactly what the intent exists to gate.
        const store = await cookies()
        const authSecret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || ''
        const intent = await resolveGoogleLinkIntent(store.getAll(), authSecret)
        if (intent) {
          let linked: { userId: string } | null = null
          let owner: { email: string; sessionVersion: number } | null = null
          let lookupFailed = false
          try {
            linked = await prisma.account.findUnique({
              where: { provider_providerAccountId: { provider: 'google', providerAccountId: account.providerAccountId } },
              select: { userId: true },
            })
            owner = await prisma.user.findUnique({
              where: { id: intent.userId },
              select: { email: true, sessionVersion: true },
            })
          } catch (err) {
            lookupFailed = true
            console.error('[auth] google link lookup', err instanceof Error ? err.message : err)
          }
          {
            // Single-use: burn the intent whatever the outcome, so it
            // can never replay against a later sign-in or silently
            // re-link an identity the person just disconnected.
            try {
              store.set(GOOGLE_LINK_COOKIE, '', cookieClearOptions(GOOGLE_LINK_COOKIE, secureCookies))
            } catch {
              // Some callback contexts expose a read-only cookie store;
              // the settings page and disconnect also clear it.
            }
            if (lookupFailed) return `${intent.returnTo}?google=expired`
            // Sever revalidation: a password change/reset since the
            // session (and intent) were minted bumped sessionVersion
            // and severed provider links. The old session JWT still
            // decodes to this account, so without this check an
            // in-flight connect could re-link a provider identity
            // straight back onto the reclaimed account. A stale (or
            // vanished) owner is refused inside settings, never
            // waved through to core linking.
            if (!owner || owner.sessionVersion !== intent.sessionVersion) {
              return `${intent.returnTo}?google=expired`
            }
            const outcome = linkIntentOutcome(intent.userId, linked?.userId ?? null)
            if (outcome === 'connected') return `${intent.returnTo}?google=connected`
            if (outcome === 'inuse') return `${intent.returnTo}?google=inuse`
            // 'link': core links the identity to the session holder
            // next — and the resolver above has proven the session
            // holder IS the account the intent names. When the Google
            // mailbox is that account's own address and Google vouches
            // for it, controlling that inbox is proven, so the address
            // counts as verified — the same trust the stamp below
            // places in a linked account's own sign-in.
            const googleEmail = typeof profile?.email === 'string' ? profile.email.trim().toLowerCase() : ''
            if (googleEmail && (profile as { email_verified?: boolean } | undefined)?.email_verified === true) {
              if (owner.email.trim().toLowerCase() === googleEmail) {
                await prisma.user.updateMany({ where: { id: intent.userId, emailVerified: null }, data: { emailVerified: new Date() } }).catch((err: unknown) => {
                  console.error('[auth] google link verify', err instanceof Error ? err.message : err)
                })
              }
            }
            // Arm the atomic guard for core's linkAccount call: the
            // sessionVersion validated above is re-checked under
            // the user row's lock in the link's own transaction, so
            // a sever landing between here and the insert cannot be
            // re-linked over. Outside the handler store there is no
            // atomic check to arm, so the connect refuses instead.
            if (!armGoogleLinkGuard({ userId: intent.userId, sessionVersion: intent.sessionVersion, provider: 'google', providerAccountId: account.providerAccountId })) {
              return `${intent.returnTo}?google=expired`
            }
            return true
          }
        }
      }
      // The same sever revalidation without an intent cookie: core
      // links an unlinked Google identity to whoever holds the
      // session, and a session minted before a password change/reset
      // still decodes after the sever. Fail closed on every doubt:
      // a session cookie that is present but undecodable (forged,
      // chunk-gapped, minted under a rotated or empty secret), a
      // lookup error, a vanished row, or a sessionVersion mismatch
      // all refuse rather than let an unchecked session arbitrate a
      // link. Only NO session cookie at all is the ordinary Google
      // sign-in. A refused cookie is cleared so the retry starts
      // signed-out instead of tripping this check forever. A live
      // session arms the atomic link guard, exactly as the intent
      // path does.
      if (account?.provider === 'google' && account.providerAccountId) {
        const store = await cookies()
        const pairs = store.getAll()
        if (hasSessionCookie(pairs)) {
          const session = await resolveSessionIdentity(
            pairs,
            process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || '',
          )
          const row = session
            ? await prisma.user
                .findUnique({ where: { id: session.userId }, select: { sessionVersion: true } })
                .catch(() => undefined)
            : undefined
          if (!session || row === undefined || row === null || row.sessionVersion !== session.sessionVersion) {
            try {
              // The clear must carry the attributes the cookie was
              // set with (cookieClearOptions): a bare clear of a
              // __Secure- session cookie is dropped by the browser
              // for want of Secure, the refused cookie survives,
              // and every Google retry loops into this refusal.
              for (const name of sessionCookieNames(pairs)) store.set(name, '', cookieClearOptions(name, secureCookies))
            } catch {
              // Read-only cookie store in some callback contexts.
            }
            return '/login?error=SessionExpired'
          }
          if (!armGoogleLinkGuard({ userId: session.userId, sessionVersion: session.sessionVersion, provider: 'google', providerAccountId: account.providerAccountId })) {
            return '/login?error=SessionExpired'
          }
        }
      }
      // RT-C16: only an explicit email_verified === true verifies the
      // address. A missing claim must not verify: providers that omit it
      // would otherwise mark every Google sign-in's email verified.
      // And the mailbox Google vouches for must BE the account's own
      // address (providerEmailVerifiesAccount, the Apple door's rule):
      // a linked Google identity can carry a different mailbox from
      // the account row, and stamping on that basis would clear the
      // publish gate for an address nobody proved control of.
      if (account?.provider === 'google' && user.id && (profile as { email_verified?: boolean } | undefined)?.email_verified === true && providerEmailVerifiesAccount(profile?.email, user.email)) {
        await prisma.user.updateMany({ where: { id: user.id, emailVerified: null }, data: { emailVerified: new Date() } }).catch((err) => {
          console.error('[auth] google verify', err instanceof Error ? err.message : err)
        })
      }
      // F1: the fresh-Google-user onboarding block that used to stand
      // here was dead for brand-new users. Core runs this callback
      // BEFORE the adapter creates the row, with a `user` built from the Google
      // profile whose id is not the id of any row that will exist — so
      // its promoter-role update, terms-acceptance record and welcome
      // email all keyed on an id that matched zero rows. Each effect
      // now lives where it can actually run (lib/google-onboarding):
      // - the creation emailVerified stamp is in the jwt callback,
      //   gated on isNewUser (the stamp above stays for returning
      //   users);
      // - the promoter role is NOT applied at creation (red review
      //   H1): creation-time role plus the creation stamp together
      //   unlocked promoter APIs before the age gate, and promoter
      //   routes have no server-side age check — so the vp-auth-role
      //   intent is read and applied at age-gate completion in
      //   PATCH /api/me, alongside the welcome;
      // - the welcome email is sent at age-gate completion in
      //   PATCH /api/me, where a Google sign-up actually completes;
      // - terms acceptance is NOT recorded here or at creation: the
      //   login door carries no acceptance act to record, and the
      //   LegalAcceptPrompt records an explicit acceptance (context
      //   'login') for whatever the account's role leaves outstanding.
      // Digest enrolment likewise stays deferred to the age step: the
      // weekly digest box starts unticked at sign-up (Children's Code
      // P0: consent is never a pre-tick), and a Google sign-up's answer
      // rides the vp-auth-digest cookie the form's button stamps. It is
      // deliberately NOT applied at creation: a fresh Google account is
      // activation-pending until its birth year is declared at the age
      // step (P0-PLAN §1.2), and enrolment is inoperative until
      // activation completes. The age step reads the cookie and applies
      // an affirmative '1' in the same write as the year — so the tick
      // takes effect exactly when the account activates, and an
      // under-15 declaration (which deletes the shell) never enrols
      // anyone. QA addresses are never enrolled: /api/me forces
      // emailOptIn off for them, so the age step's write cannot enrol a
      // QA account either.
      return true
    },
    async jwt({ token, user, account, profile, trigger, isNewUser }) {
      if (user) {
        // F1: the creation emailVerified stamp lives here because this
        // is the first post-creation point that simultaneously has the
        // REAL row id, the provider account and the raw profile claim —
        // in the signIn callback the id was a profile id that matched
        // no row. The isNewUser gate keeps the settings connect flow's
        // trust rule untouched: it also reaches this callback with a
        // user present but isNewUser false, and its verify-on-link rule
        // (mailbox must equal the account email) must not be widened.
        // RT-C16 still holds: only an explicit email_verified === true
        // stamps. Placed before the row read so the fresh token already
        // reflects the stamp.
        if (creationStampDue({ provider: account?.provider, isNewUser, emailVerifiedClaim: (profile as { email_verified?: boolean } | undefined)?.email_verified }) && providerEmailVerifiesAccount(profile?.email, user.email)) {
          await prisma.user.updateMany({ where: { id: user.id, emailVerified: null }, data: { emailVerified: new Date() } }).catch((err) => {
            console.error('[auth] google verify', err instanceof Error ? err.message : err)
          })
        }
        token.id = user.id as string
        const row = await prisma.user.findUnique({
          where: { id: user.id as string },
          select: { role: true, sessionVersion: true, emailVerified: true, emailBannerDismissedAt: true, birthYear: true },
        }).catch(() => null)
        // Fail closed: no row read, no age state — protective gates treat
        // the session as unascertained until a revalidation reads the year.
        token.ageState = row ? ageState(row.birthYear) : 'unascertained'
        token.role = row?.role ?? (user as { role?: string }).role ?? 'CONSUMER'
        token.sv = row?.sessionVersion ?? (user as { sessionVersion?: number }).sessionVersion ?? 0
        token.emailVerified = row ? !!row.emailVerified : !!(user as { emailVerified?: Date | null }).emailVerified
        token.emailBannerDismissed = row ? !!row.emailBannerDismissedAt : false
        token.svAt = Date.now()
        return token
      }
      if (!token.id) return token
      // Re-checking the user row on every resolution put a database query on
      // the hottest path in the app: every /api/auth/session fetch and every
      // server auth() call (pages, /api/me, and most other API routes). Under
      // database load that query queued for seconds, so signed-in state took
      // 10-20s to appear after a page load (E2E-22) — and because the query
      // had no catch, a transient database error failed the whole session
      // read and the visitor looked signed out until a later retry landed.
      // The row is now re-checked at most once a minute on the persisted
      // token (the client session fetch re-issues the cookie on page loads;
      // server components cannot set cookies, so their checks simply run
      // the query as before). A failed check keeps the current token, and
      // stamps the attempt too — otherwise every request would retry the
      // same timing-out query for as long as the database stays down. A
      // sessionVersion bump (password reset, account closure) still revokes
      // the session, within a minute instead of on the very next request.
      // An explicit session update() (trigger 'update') bypasses the gate:
      // the client calls it immediately after a deliberate change — the
      // consumer-to-promoter role flip in BecomePromoter — so the new role
      // (and sessionVersion / emailVerified) must be re-read on that call,
      // not up to a minute later, or the promoter page keeps re-rendering
      // the flip form for a user the database already calls a promoter.
      const svAt = typeof token.svAt === 'number' ? token.svAt : 0
      if (trigger !== 'update' && Date.now() - svAt < SESSION_REVALIDATE_MS) return token
      const row = await prisma.user.findUnique({
        where: { id: token.id },
        select: { sessionVersion: true, role: true, name: true, emailVerified: true, emailBannerDismissedAt: true, birthYear: true },
      }).catch(() => undefined)
      if (row === undefined) {
        token.svAt = Date.now()
        return token
      }
      if (!row || row.sessionVersion !== (typeof token.sv === 'number' ? token.sv : 0)) {
        // Revoked: the account is gone, or its sessionVersion moved on
        // (password change/reset, account closure). Returning null ends
        // the session outright, as the note above promises. The earlier
        // in-place strip (id '', name/email kept) left a permanent
        // zombie instead: the chrome presented the person as signed in
        // while every protected API answered 401, the session could not
        // even change its own password to recover, and /account crashed
        // on the half-profile (P1-020 / DTR-1 / P1-021).
        return null
      }
      token.role = row.role
      token.name = row.name
      token.emailVerified = !!row.emailVerified
      token.emailBannerDismissed = !!row.emailBannerDismissedAt
      token.ageState = ageState(row.birthYear)
      token.svAt = Date.now()
      return token
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id || ''
        session.user.role = token.role
        session.user.verified = !!token.emailVerified
        session.user.emailBannerDismissed = !!token.emailBannerDismissed
        session.user.ageState = token.ageState ?? 'unascertained'
      }
      return session
    },
    async redirect({ url, baseUrl }) {
      if (url.startsWith('/')) return `${baseUrl}${url}`
      try { if (new URL(url).origin === baseUrl) return url } catch { /* ignore */ }
      return baseUrl
    },
  },
})

export const { auth, signIn, signOut } = nextAuth

// The handlers run inside the link-guard store for the whole
// request, so the guard the signIn callback arms is still in scope
// when core calls the adapter's linkAccount afterwards.
export const handlers = {
  GET: (req: Parameters<typeof nextAuth.handlers.GET>[0]) =>
    runWithGoogleLinkGuardStore(() => nextAuth.handlers.GET(req)),
  POST: (req: Parameters<typeof nextAuth.handlers.POST>[0]) =>
    runWithGoogleLinkGuardStore(() => nextAuth.handlers.POST(req)),
}
