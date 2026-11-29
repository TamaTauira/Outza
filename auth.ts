import { cookies } from 'next/headers'
import NextAuth from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import Google from 'next-auth/providers/google'
import { PrismaAdapter } from '@auth/prisma-adapter'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/db'
import { consumerAcceptance, promoterAcceptance } from '@/lib/legal-docs'
import { recordAcceptance } from '@/lib/terms-accept'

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
      async authorize(creds) {
        const email = String(creds?.email ?? '').trim().toLowerCase()
        const password = String(creds?.password ?? '')
        if (!email || !password) return null
        const user = await prisma.user.findUnique({ where: { email } })
        if (!user?.password) return null
        const ok = await bcrypt.compare(password, user.password)
        if (!ok) return null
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
      if (account?.provider === 'google' && user.id && (profile as { email_verified?: boolean } | undefined)?.email_verified !== false) {
        await prisma.user.updateMany({ where: { id: user.id, emailVerified: null }, data: { emailVerified: new Date() } }).catch((err) => {
          console.error('[auth] google verify', err instanceof Error ? err.message : err)
        })
      }
      if (account?.provider === 'google' && user.id) {
        const fresh = await prisma.user.findUnique({ where: { id: user.id }, select: { createdAt: true } }).catch(() => null)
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
          if (user.email) {
            const { sendWelcome } = await import('@/lib/customer-mail')
            await sendWelcome(user.email, user.name).catch((err) => console.error('[account] welcome mail', err instanceof Error ? err.message : err))
          }
        }
      }
      return true
    },
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id as string
        const row = await prisma.user.findUnique({
          where: { id: user.id as string },
          select: { role: true, sessionVersion: true, emailVerified: true },
        }).catch(() => null)
        token.role = row?.role ?? (user as { role?: string }).role ?? 'CONSUMER'
        token.sv = row?.sessionVersion ?? (user as { sessionVersion?: number }).sessionVersion ?? 0
        token.emailVerified = row ? !!row.emailVerified : !!(user as { emailVerified?: Date | null }).emailVerified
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
      const svAt = typeof token.svAt === 'number' ? token.svAt : 0
      if (Date.now() - svAt < SESSION_REVALIDATE_MS) return token
      const row = await prisma.user.findUnique({
        where: { id: token.id },
        select: { sessionVersion: true, role: true, name: true, emailVerified: true },
      }).catch(() => undefined)
      if (row === undefined) {
        token.svAt = Date.now()
        return token
      }
      if (!row || row.sessionVersion !== (typeof token.sv === 'number' ? token.sv : 0)) {
        token.id = ''
        token.role = undefined
        token.emailVerified = false
        return token
      }
      token.role = row.role
      token.name = row.name
      token.emailVerified = !!row.emailVerified
      token.svAt = Date.now()
      return token
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id || ''
        session.user.role = token.role
        session.user.verified = !!token.emailVerified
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
