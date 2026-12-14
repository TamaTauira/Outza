import { cookies } from 'next/headers'
import NextAuth from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import Google from 'next-auth/providers/google'
import { PrismaAdapter } from '@auth/prisma-adapter'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/db'
import { consumerAcceptance, promoterAcceptance } from '@/lib/legal-docs'
import { ageState } from '@/lib/profile-shared'
import { recordAcceptance } from '@/lib/terms-accept'
import { isQaAccountEmail } from '@/lib/qa-account'
import { checkLoginThrottle, clearLoginFailures, logLoginThrottled, loginRequestIp, recordLoginFailure } from '@/lib/login-rate-limit'

/** How often a live session re-checks its user row (revocation, role, name). */
const SESSION_REVALIDATE_MS = 60_000

const secureCookies = process.env.NODE_ENV === 'production'
const cookieOpts = { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: secureCookies }

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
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
      allowDangerousEmailAccountLinking: true,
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
        if (!user?.password) {
          await recordLoginFailure(email, ip)
          return null
        }
        const ok = await bcrypt.compare(password, user.password)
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
      // RT-C16: only an explicit email_verified === true verifies the
      // address. A missing claim must not verify: providers that omit it
      // would otherwise mark every Google sign-in's email verified.
      if (account?.provider === 'google' && user.id && (profile as { email_verified?: boolean } | undefined)?.email_verified === true) {
        await prisma.user.updateMany({ where: { id: user.id, emailVerified: null }, data: { emailVerified: new Date() } }).catch((err) => {
          console.error('[auth] google verify', err instanceof Error ? err.message : err)
        })
      }
      if (account?.provider === 'google' && user.id) {
        const fresh = await prisma.user.findUnique({ where: { id: user.id }, select: { createdAt: true, password: true } }).catch(() => null)
        if (fresh && Date.now() - fresh.createdAt.getTime() < 120_000) {
          const intent = (await cookies()).get('vp-auth-role')?.value
          const promoter = intent === 'PROMOTER'
          if (promoter) {
            await prisma.user.update({ where: { id: user.id }, data: { role: 'PROMOTER' } }).catch((err) => {
              console.error('[auth] promoter role', err instanceof Error ? err.message : err)
            })
          }
          const needs = promoter ? [promoterAcceptance(), ...consumerAcceptance()] : consumerAcceptance()
          await recordAcceptance(user.id, needs, 'signup').catch((err) => {
            console.error('[legal] could not record Google signup acceptance', err instanceof Error ? err.message : err)
          })
          // The weekly digest box starts unticked at sign-up (Children's
          // Code P0: consent is never a pre-tick). For Google, enrolment
          // requires the offer to have been presented: the sign-up form's
          // Google button stamps the box's state into the vp-auth-digest
          // cookie, and only an explicit '1' enrols —
          // unticking is honoured, and a Google arrival at the login
          // door (no box was ever shown) is not enrolled. The account
          // must also be Google-created: a password on the row means a
          // credentials account that merely linked Google, whose own
          // sign-up answer stands. Promoters keep their own report
          // opt-ins; QA addresses are never enrolled.
          const digestChoice = (await cookies()).get('vp-auth-digest')?.value
          if (!promoter && digestChoice === '1' && !fresh.password && user.email && !isQaAccountEmail(user.email)) {
            await prisma.user.update({ where: { id: user.id }, data: { emailOptIn: true } }).catch((err) => {
              console.error('[auth] digest opt-in', err instanceof Error ? err.message : err)
            })
          }
          if (user.email) {
            const { sendWelcome } = await import('@/lib/customer-mail')
            await sendWelcome(user.email, user.name).catch((err) => console.error('[account] welcome mail', err instanceof Error ? err.message : err))
          }
        }
      }
      return true
    },
    async jwt({ token, user, trigger }) {
      if (user) {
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
