import { createHash, randomBytes } from 'crypto'

/** Password-reset links last about an hour. */
export const RESET_TTL_MS = 60 * 60 * 1000
/** Email-verification links last about a day. */
export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000
export const RESET_MAX_PER_HOUR = 3
export const VERIFY_MAX_PER_HOUR = 3

export const GENERIC_RESET_MESSAGE = 'If an account exists for that email, we’ll send a reset link. It works once and expires in about an hour.'
export const VERIFY_GATE_MESSAGE = 'Verify your email before you publish or pay. You can still browse and save.'
export const AGE_GATE_MESSAGE = 'Add your year of birth to use the promoter tools. You can still browse and save.'

export type AuthPurpose = 'PASSWORD_RESET' | 'EMAIL_VERIFY'

export function authTokenPepper(env: Record<string, string | undefined> = process.env): string {
  return env.AUTH_SECRET?.trim() || env.NEXTAUTH_SECRET?.trim() || 'vibepeep-auth-token'
}

export function hashAuthToken(raw: string, pepper = authTokenPepper()): string {
  return createHash('sha256').update(`${pepper}:${raw}`).digest('hex')
}

export function newAuthToken(): string {
  return randomBytes(32).toString('base64url')
}

export function expiresAt(purpose: AuthPurpose, now = Date.now()): Date {
  return new Date(now + (purpose === 'PASSWORD_RESET' ? RESET_TTL_MS : VERIFY_TTL_MS))
}

export function tooManyTokens(recentCount: number, purpose: AuthPurpose): boolean {
  const max = purpose === 'PASSWORD_RESET' ? RESET_MAX_PER_HOUR : VERIFY_MAX_PER_HOUR
  return recentCount >= max
}

/** Normalise an address the way account rows store it. */
export function normaliseEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

/**
 * Whether a provider-vouched mailbox may stamp THIS account verified:
 * only when the mailbox the provider vouches for IS the account's own
 * address. A linked provider identity can carry a different mailbox
 * from the account row (connect-Google deliberately allows linking a
 * Google account whose address differs), so "Google/Apple verified
 * some mailbox" proves nothing about the account's address — stamping
 * on that basis would let an unverified promoter account clear the
 * publish gate by linking their own provider account under another
 * mailbox. Every provider stamp (web Google returning + creation, app
 * Google, app Apple) goes through this one comparison.
 */
export function providerEmailVerifiesAccount(claimEmail: unknown, accountEmail: unknown): boolean {
  const claim = normaliseEmail(claimEmail)
  return !!claim && claim === normaliseEmail(accountEmail)
}

/**
 * The one email-shape rule for account creation (web/app register and
 * the Apple shell account). Deliberately stricter than the old
 * /^\S+@\S+\.\S+$/, which accepted addresses like a@b..c, a..b@c.d
 * and 300-character locals: one @, a dotted domain of alphanumerics
 * and interior hyphens ending in a letters-only TLD of 2+, no
 * leading/trailing/consecutive dots in the local part, and the RFC
 * size ceilings (64-char local, 254 total). Shape only — deliverability
 * is what the verification email proves.
 */
export function isValidEmailShape(email: string): boolean {
  if (!email || email.length > 254) return false
  const at = email.indexOf('@')
  if (at <= 0 || at !== email.lastIndexOf('@')) return false
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false
  const labels = domain.split('.')
  if (labels.length < 2) return false
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return false
    if (!/^[A-Za-z0-9-]+$/.test(label)) return false
  }
  return /^[A-Za-z]{2,}$/.test(labels[labels.length - 1])
}

export function accountIsVerified(emailVerified: Date | null | undefined): boolean {
  return emailVerified instanceof Date && !Number.isNaN(emailVerified.getTime())
}

/**
 * Whether a promoter listing write needs a verified email. Publishing does:
 * creating with publish set, pressing Publish on a draft, or editing a
 * listing that is already live. Saving a draft does not — a create without
 * publish is stored hidden (listingHiddenOnCreate), and hidden rows sit off
 * every public surface (PUBLIC_EVENT_AND in lib/community-shared, and the
 * event page loader), so a draft stays private by its status, not by the gate.
 */
export function listingWriteNeedsVerification(input: { publish?: unknown; currentlyHidden?: boolean | null }): boolean {
  if (input.publish === true) return true
  return input.currentlyHidden === false
}

/** One calendar month. Override with TRIAL_PERIOD_DAYS (1–90). */
export const DEFAULT_TRIAL_DAYS = 30

export function trialPeriodDays(env: Record<string, string | undefined> = process.env): number {
  const raw = env.TRIAL_PERIOD_DAYS?.trim()
  if (!raw) return DEFAULT_TRIAL_DAYS
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 90) return DEFAULT_TRIAL_DAYS
  return n
}

export function trialEligible(trialUsedAt: Date | null | undefined): boolean {
  return !trialUsedAt
}

export function trialAccess(input: {
  stripeConfigured: boolean
  status: string | null | undefined
  periodEnd: Date | null | undefined
  now?: Date
}): boolean {
  if (!input.stripeConfigured) return false
  if (input.status !== 'TRIALING' && input.status !== 'ACTIVE') return false
  if (input.periodEnd && input.periodEnd.getTime() <= (input.now ?? new Date()).getTime()) return false
  return true
}

/** True in the three days before a trial ends, and not after it has ended. */
export function trialReminderDue(periodEnd: Date, now = new Date(), leadDays = 3): boolean {
  const ms = periodEnd.getTime() - now.getTime()
  return ms > 0 && ms <= leadDays * 24 * 60 * 60 * 1000
}

export function trialConsentCopy(days: number, eligible: boolean): string {
  if (!eligible) {
    return 'This account has already used its free month. The plan price is charged today in AUD, then the same amount each month until you cancel.'
  }
  return `The first ${days} days are free. After that the plan price is charged in AUD, then the same amount each month until you cancel. Cancel before the free month ends and you will not be charged.`
}
