import { prisma } from '@/lib/db'
import { sendEmail } from '@/lib/email'
import { renderTemplate, type TemplateId } from '@/lib/email-catalogue'
import { sendPasswordChanged, sendWelcome } from '@/lib/customer-mail'
import { formatAud } from '@/lib/tiers'
import { siteUrl } from '@/lib/site-url'
import { isQaAccountEmail } from '@/lib/qa-account'
import { promoterAgeGateApplies } from '@/lib/profile-shared'
import { APP_REFRESH_PURPOSE } from '@/lib/app-auth-core'
import {
  AGE_GATE_MESSAGE,
  GENERIC_RESET_MESSAGE,
  VERIFY_GATE_MESSAGE,
  type AuthPurpose,
  accountIsVerified,
  expiresAt,
  hashAuthToken,
  newAuthToken,
  tooManyTokens,
  trialReminderDue,
} from '@/lib/account-trust'

const HOUR_MS = 60 * 60 * 1000

async function recentCount(userId: string, purpose: AuthPurpose): Promise<number> {
  return prisma.authToken.count({
    where: { userId, purpose, createdAt: { gt: new Date(Date.now() - HOUR_MS) } },
  })
}

/** Creates a single-use link. Returns null when the hourly cap is already used. */
export async function issueAuthLink(userId: string, email: string, purpose: AuthPurpose, path: string, templateId: TemplateId) {
  if (isQaAccountEmail(email)) {
    console.error(`[account] not emailing a QA login for ${purpose}`)
    return { sent: false as const, limited: false as const }
  }
  if (tooManyTokens(await recentCount(userId, purpose), purpose)) {
    console.error(`[account] ${purpose} rate limit for user ${userId}`)
    return { sent: false as const, limited: true as const }
  }
  const raw = newAuthToken()
  const row = await prisma.authToken.create({
    data: { userId, purpose, tokenHash: hashAuthToken(raw), expiresAt: expiresAt(purpose) },
  })
  let result: { ok: boolean; disabled?: boolean; error?: string }
  try {
    const href = `${siteUrl()}${path}${raw}`
    const mail = renderTemplate(templateId, { href, email })
    result = await sendEmail({ to: email, subject: mail.subject, html: mail.html, text: mail.text, kind: 'transactional' })
  } catch (err) {
    console.error(`[account] ${purpose} mail threw`, err instanceof Error ? err.message : err)
    result = { ok: false, error: 'send threw' }
  }
  if (!result.ok) {
    console.error(`[account] ${purpose} mail not sent`, result.disabled ? 'email is off' : result.error ?? 'unknown')
    await prisma.authToken.delete({ where: { id: row.id } }).catch(() => {})
    return { sent: false as const, limited: false as const }
  }
  return { sent: true as const, limited: false as const }
}

export async function requestPasswordReset(emailRaw: string) {
  const email = emailRaw.trim().toLowerCase()
  if (!email.includes('@')) return { message: GENERIC_RESET_MESSAGE }
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, password: true } })
  if (user?.password) {
    await issueAuthLink(
      user.id,
      user.email,
      'PASSWORD_RESET',
      '/reset-password?token=',
      'A3',
    ).catch((err) => {
      console.error('[account] reset failed', err instanceof Error ? err.message : err)
    })
  }
  return { message: GENERIC_RESET_MESSAGE }
}

export async function resetPassword(rawToken: string, nextPassword: string) {
  const { passwordError } = await import('@/lib/passwords')
  const weak = passwordError(nextPassword)
  if (weak) return { ok: false as const, status: 400, error: weak }
  const tokenHash = hashAuthToken(rawToken)
  const row = await prisma.authToken.findUnique({ where: { tokenHash } })
  if (!row || row.purpose !== 'PASSWORD_RESET' || row.usedAt || row.expiresAt.getTime() <= Date.now()) {
    return { ok: false as const, status: 400, error: 'That link has expired or already been used.' }
  }
  const bcrypt = await import('bcryptjs')
  const password = await bcrypt.hash(nextPassword, 10)
  const consumed = await prisma.authToken.updateMany({
    where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  })
  if (consumed.count !== 1) return { ok: false as const, status: 400, error: 'That link has expired or already been used.' }
  await prisma.$transaction([
    prisma.user.update({ where: { id: row.userId }, data: { password, sessionVersion: { increment: 1 } } }),
    prisma.authToken.updateMany({
      where: { userId: row.userId, purpose: 'PASSWORD_RESET', usedAt: null },
      data: { usedAt: new Date() },
    }),
    // The sessionVersion bump in this same transaction kills native-app
    // ACCESS tokens on their next call; the app REFRESH tokens
    // (lib/app-auth) die in the same write, or a stolen phone session
    // would outlive the account reclaim. Deleted, not marked used:
    // usedAt means "consumed by a rotation" and nothing else, so a
    // burned token presented later reads as unknown, never as reuse.
    prisma.authToken.deleteMany({
      where: { userId: row.userId, purpose: APP_REFRESH_PURPOSE, usedAt: null },
    }),
    // A password reset is the account-reclaim path, so it also severs
    // any connected Google identity in the same transaction: an
    // account planted by someone else (with a Google identity attached
    // to it) must not stay open to them via Google after the real
    // owner reclaims it by email. The owner can reconnect Google from
    // account settings afterwards.
    prisma.account.deleteMany({ where: { userId: row.userId, provider: 'google' } }),
  ])
  const user = await prisma.user.findUnique({ where: { id: row.userId }, select: { email: true } })
  if (user?.email) await sendPasswordChanged(user.email).catch((err) => console.error('[account] password-changed mail', err instanceof Error ? err.message : err))
  return { ok: true as const }
}

export async function sendVerification(userId: string, email: string) {
  return issueAuthLink(
    userId,
    email,
    'EMAIL_VERIFY',
    '/verify-email?token=',
    'A1',
  )
}

export async function verifyEmail(rawToken: string) {
  const tokenHash = hashAuthToken(rawToken)
  const row = await prisma.authToken.findUnique({ where: { tokenHash } })
  if (!row || row.purpose !== 'EMAIL_VERIFY' || row.usedAt || row.expiresAt.getTime() <= Date.now()) {
    return { ok: false as const, status: 400, error: 'That link has expired or already been used.' }
  }
  const consumed = await prisma.authToken.updateMany({
    where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  })
  if (consumed.count !== 1) return { ok: false as const, status: 400, error: 'That link has expired or already been used.' }
  const user = await prisma.user.update({ where: { id: row.userId }, data: { emailVerified: new Date() }, select: { email: true, name: true } })
  await sendWelcome(user.email, user.name).catch((err) => console.error('[account] welcome mail', err instanceof Error ? err.message : err))
  return { ok: true as const }
}

export async function resendVerification(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true } })
  if (!user) return { ok: false as const, status: 401, error: 'Please sign in to do that.' }
  if (accountIsVerified(user.emailVerified)) return { ok: true as const, already: true as const }
  const sent = await sendVerification(userId, user.email)
  return { ok: true as const, sent: sent.sent, limited: sent.limited }
}

export async function unverifiedGate(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { emailVerified: true } })
  if (accountIsVerified(user?.emailVerified)) return null
  return { status: 403 as const, error: VERIFY_GATE_MESSAGE }
}

/**
 * The mandatory-age-step gate for promoter APIs (Children's Code
 * P0-PLAN §1.4: the floor applies to the person, not the role).
 * Mirrors unverifiedGate's shape and, like it, reads the account
 * row fresh — the session's cached ageState can lag a declaration
 * by up to a minute, and gating on it would bounce a promoter who
 * has just declared (the PR #765 split-brain class). Returns null
 * when the call may proceed: anyone who has declared a year, and
 * operator roles acting through these routes (promoterAgeGateApplies
 * carries the population rule).
 */
export async function ageDeclarationGate(user: { id: string; role?: string | null }) {
  if (user.role !== 'PROMOTER') return null
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { birthYear: true } })
  if (!promoterAgeGateApplies(user.role, row?.birthYear)) return null
  return { status: 403 as const, error: AGE_GATE_MESSAGE }
}

export async function runTrialReminders() {
  const now = new Date()
  const horizon = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)
  const rows = await prisma.organiserSubscription.findMany({
    where: {
      status: 'TRIALING',
      // Already-cancelled trials will not be charged: reminding them of
      // a coming charge would be a false claim.
      cancelAtPeriodEnd: false,
      trialRemindedAt: null,
      currentPeriodEnd: { gt: now, lte: horizon },
    },
    include: { user: { select: { email: true, name: true } }, plan: { select: { name: true, monthlyCents: true } } },
    take: 50,
  })
  let sent = 0
  let skipped = 0
  for (const row of rows) {
    if (!row.currentPeriodEnd || !trialReminderDue(row.currentPeriodEnd, now)) { skipped++; continue }
    if (row.cancelAtPeriodEnd) { skipped++; continue }
    if (isQaAccountEmail(row.user.email)) { skipped++; continue }
    // The reminder exists to state the coming charge, so the amount must be
    // the amount this subscription will actually be charged when the trial
    // ends:
    // - a pending plan change that takes effect on or before the charge
    //   date (the period end) makes the PENDING plan's price the charge;
    // - otherwise the amount recorded on the subscription itself is the
    //   charge (it was copied from the plan price when the plan was set);
    // - the current plan's catalogue price is only a last-resort fallback.
    // No determinable amount → no send (fail closed, the catalogue's
    // required-field behaviour), never a blank or guessed figure in front
    // of a first charge.
    let cents: number | null = null
    if (row.pendingPlanId && row.pendingPlanAt && row.pendingPlanAt.getTime() <= row.currentPeriodEnd.getTime()) {
      // The pending plan IS the coming charge, so its price must be
      // known exactly: a lookup error or a missing plan fails closed —
      // never fall back to the old amount, which would state a charge
      // that will not happen.
      let pending: { monthlyCents: number } | null = null
      try {
        pending = await prisma.subscriptionPlan.findUnique({
          where: { id: row.pendingPlanId },
          select: { monthlyCents: true },
        })
      } catch (err) {
        console.error('[trial] reminder skipped: pending plan lookup failed for subscription', row.id, err instanceof Error ? err.message : err)
        skipped++
        continue
      }
      if (!pending) {
        console.error('[trial] reminder skipped: pending plan not found for subscription', row.id, row.pendingPlanId)
        skipped++
        continue
      }
      if (pending.monthlyCents <= 0) {
        // A $0 pending plan means no charge is coming. The P19 copy
        // states a charge, so it must not send — and the skip is logged
        // with its reason, never a silent vanish.
        console.error('[trial] reminder skipped: pending plan is $0, no charge coming for subscription', row.id)
        skipped++
        continue
      }
      cents = pending.monthlyCents
    }
    if (cents === null) cents = row.amountCents ?? row.plan?.monthlyCents ?? null
    const amount = typeof cents === 'number' && cents > 0 ? formatAud(cents) : null
    if (!amount) {
      console.error('[trial] reminder skipped: no plan price for subscription', row.id)
      skipped++
      continue
    }
    const when = row.currentPeriodEnd.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' })
    try {
      const { sendTemplate } = await import('@/lib/customer-mail')
      const result = await sendTemplate('P19', row.user.email, {
        when,
        amount,
        plan: row.plan?.name,
        href: `${siteUrl()}/promoter?tab=billing`,
      }, row.userId)
      if (!result.ok) {
        const why = 'disabled' in result && result.disabled ? 'email is off' : 'error' in result && result.error ? result.error : 'unknown'
        console.error('[trial] reminder not sent', why)
        skipped++
        continue
      }
      await prisma.organiserSubscription.update({ where: { id: row.id }, data: { trialRemindedAt: now } })
      sent++
    } catch (err) {
      console.error('[trial] reminder failed', err instanceof Error ? err.message : err)
      skipped++
    }
  }
  return { checked: rows.length, sent, skipped }
}
