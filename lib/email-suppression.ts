import { configuredTestInbox } from '@/lib/email-test-inbox'
import { normaliseEmailIdentity } from '@/lib/email-normalise'

async function lookupSuppression(email: string): Promise<boolean> {
  const { prisma } = await import('@/lib/db')
  const row = await prisma.emailSuppression.findUnique({ where: { email }, select: { email: true } })
  return !!row
}

/**
 * Counts a suppression lookup failure in the delivery log, so a silent DB
 * failure cannot masquerade as a clean list. Recording must never break or
 * block the send it is reporting on, so every failure here is swallowed.
 */
async function recordSuppressionLookupFailure(message: string): Promise<void> {
  try {
    const { recordMailDelivery } = await import('@/lib/mail-log')
    await recordMailDelivery({ kind: 'suppression-lookup-failed', status: 'failed', error: message })
  } catch {
    // The log failing must never break the send.
  }
}

export type SuppressionDeps = {
  lookup?: (email: string) => Promise<boolean>
  recordFailure?: (message: string) => Promise<void>
}

/**
 * True when a bounce or complaint has suppressed this address. A failed
 * lookup fails open (the send proceeds) but is logged at error level and
 * counted via recordMailDelivery — never silently.
 */
export async function emailSuppressed(to: string, deps: SuppressionDeps = {}): Promise<boolean> {
  const email = to.trim().toLowerCase()
  if (!email) return false
  const inbox = configuredTestInbox()
  if (inbox && email === inbox) return false
  const lookup = deps.lookup ?? (process.env.DATABASE_URL ? lookupSuppression : null)
  if (!lookup) return false
  try {
    if (await lookup(email)) return true
    // A suppressed inbox stays suppressed at its plus-tag / Gmail
    // dot variants: check the normalised identity too, so a variant
    // address cannot walk around the suppression list.
    const normalised = normaliseEmailIdentity(email)
    return normalised !== email ? await lookup(normalised) : false
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[email] suppression lookup failed; failing open', message)
    try {
      await (deps.recordFailure ?? recordSuppressionLookupFailure)(message)
    } catch {
      // A failure in the failure logging itself must never break the send.
    }
    return false
  }
}
