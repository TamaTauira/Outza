import { isQaAccountEmail } from '@/lib/qa-account'

/**
 * F1: the Google sign-up onboarding effects, relocated to the points in
 * the Auth.js flow where they can actually run.
 *
 * The verified @auth/core 0.41.3 trace: for a brand-new Google user the
 * signIn callback runs BEFORE adapter creation — the `user` it is
 * handed is built from the Google profile, and its id is not the id of
 * any row that will exist. Every onboarding effect keyed on that id in
 * the signIn callback (emailVerified stamp, promoter role, welcome
 * email) therefore matched zero rows and never ran for new Google
 * accounts. Each effect now lives at the first point that has what it
 * needs, and the decisions are the pure functions below so they can be
 * pinned without a database:
 *
 * - the emailVerified stamp runs in the jwt callback (real row id +
 *   provider account + raw profile claim, isNewUser-gated);
 * - the promoter role and the welcome email both run at age-gate
 *   completion in PATCH /api/me (red review H1: applying the role at
 *   creation, together with the creation stamp, unlocked promoter APIs
 *   before the age gate, and promoter routes have no server-side age
 *   check — so the role is deferred to the first birth-year
 *   declaration, where a Google sign-up actually completes);
 * - the welcome's first-declaration claim is atomic (red review M1):
 *   the send is conditioned on a write that only succeeds while
 *   birthYear is still null, so concurrent first declarations produce
 *   exactly one welcome.
 *
 * This module deliberately imports neither '@/lib/db' nor
 * '@prisma/client', so its test suite runs without a generated Prisma
 * client (the google-link pattern). The one db-touching helper takes a
 * minimal injectable db.
 */

/**
 * The creation-time emailVerified stamp is due only for a brand-new
 * Google sign-in where Google explicitly vouches for the address
 * (RT-C16: only `email_verified === true` stamps — a missing claim must
 * not verify). The isNewUser gate is load-bearing: the settings connect
 * flow (PR #715) also reaches the jwt callback with a user present but
 * isNewUser false, and its verify-on-link trust rule (the Google
 * mailbox must equal the account email) must not be widened by a stamp
 * keyed on creation alone.
 */
export function creationStampDue(input: {
  provider: string | null | undefined
  isNewUser: boolean | null | undefined
  emailVerifiedClaim: boolean | null | undefined
}): boolean {
  return input.provider === 'google' && input.isNewUser === true && input.emailVerifiedClaim === true
}

/** The already-loaded account row the first-declaration decision reads. */
export type FirstDeclarationRow = {
  birthYear: number | null | undefined
  password: string | null | undefined
  role: string | null | undefined
  createdAt: Date
  email: string | null | undefined
  name: string | null | undefined
}

/**
 * The effects due at an account's first birth-year declaration — the
 * one decision PATCH /api/me makes from the row it already loaded, so
 * the route passes its real inputs rather than literals (red review
 * M2). Both effects are false once a year is on record: a later edit
 * is not a first declaration and re-fires nothing.
 *
 * - applyPromoterRole (red review H1): the vp-auth-role intent is
 *   honoured only here, at gate completion — never at creation, where
 *   role + the creation stamp together unlocked promoter APIs for an
 *   account whose age was still unknown. It applies only to a
 *   Google-created account (password == null) still at the default
 *   CONSUMER role, and only within a day of creation — the same
 *   window the M1 stale-tick guard gives the digest tick, whose
 *   cookie the role cookie now shares a lifetime with; an older
 *   account declaring its year must not be re-roled by a stale intent
 *   left in a shared browser. Promoter is a self-selected role on
 *   every door, so honouring the unsigned intent grants nothing a
 *   sign-up couldn't choose directly.
 * - welcomeDue: a Google sign-up is not complete until the age step,
 *   so its welcome fires here — only for a Google-created account
 *   (a credentials account that later connected Google keeps its
 *   password and already got its welcome at the password door), only
 *   for CONSUMER or PROMOTER (partner accounts get no welcome), only
 *   with mail enabled, and never for a QA address (isQaAccountEmail —
 *   QA accounts are never audience). Whether it actually sends is
 *   decided by the atomic claim below (red review M1), not by this
 *   decision alone.
 */
export function firstDeclarationEffects(
  row: FirstDeclarationRow,
  opts: { roleIntent: string | null | undefined; now: number; mailEnabled: boolean },
): { applyPromoterRole: boolean; welcomeDue: boolean } {
  if (row.birthYear != null) return { applyPromoterRole: false, welcomeDue: false }
  const googleCreated = row.password == null
  const applyPromoterRole =
    googleCreated &&
    row.role === 'CONSUMER' &&
    opts.roleIntent === 'PROMOTER' &&
    opts.now - row.createdAt.getTime() <= 24 * 60 * 60 * 1000
  const welcomeDue =
    googleCreated &&
    (row.role === 'CONSUMER' || row.role === 'PROMOTER') &&
    opts.mailEnabled &&
    !!row.email &&
    !isQaAccountEmail(row.email)
  return { applyPromoterRole, welcomeDue }
}

/** The minimal db surface claimFirstDeclaration needs — injectable for tests. */
export type FirstDeclarationDb = {
  user: {
    updateMany(args: {
      where: { id: string; birthYear: null }
      data: Record<string, unknown>
    }): Promise<{ count: number }>
  }
}

/**
 * Claim an account's first declaration atomically (red review M1):
 * the write itself is conditioned on birthYear still being null — the
 * digest/confirm route's conditional-write pattern — so of two
 * concurrent first-declaration PATCHes exactly one wins the claim,
 * and only the winner may fire the completion effects (the welcome).
 * Returns true when this caller's write landed the declaration.
 */
export async function claimFirstDeclaration(
  db: FirstDeclarationDb,
  userId: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  const result = await db.user.updateMany({ where: { id: userId, birthYear: null }, data })
  return result.count > 0
}
