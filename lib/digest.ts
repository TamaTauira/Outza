import { prisma } from '@/lib/db'
import { emailSendingEnabled, redactEmails } from '@/lib/email'
import { recordMailDelivery } from '@/lib/mail-log'
import { sendNewsletter } from '@/lib/newsletter'
import { runWithDigestPoolMemo } from '@/lib/newsletter/rank'
import { liveSubscriberWhere } from '@/lib/qa-account'
import { compositionSkipPaces, digestDue } from '@/lib/digest-schedule'

/**
 * Sends the subscriber their newsletter. `test` sends a copy to themselves without moving their schedule
 * or marking events as already featured.
 */
export async function sendDigest(userId: string, opts: { test?: boolean } = {}) {
  return sendNewsletter(userId, { mode: opts.test ? 'test' : 'send' })
}

/**
 * Sends newsletters to every opted-in user whose digest is due.
 * Due-ness lives in lib/digest-schedule: the weekly digest is due on a
 * Sydney Thursday once its interval has elapsed (it is sold as the
 * Thursday digest); daily / monthly run on elapsed time from lastDigestAt.
 * Hobby cron runs once a day, so this is the schedule that fits the plan.
 */
export async function runDueDigests() {
  if (!emailSendingEnabled()) {
    console.error('[digest] skipped: email sending is turned off')
    await recordMailDelivery({ kind: 'newsletter-run', status: 'disabled', error: 'Email sending is turned off' })
    return { checked: 0, sent: 0, skipped: 0, noScope: 0, blocked: 0, failed: 0, disabled: true }
  }
  const now = new Date()
  // Children's Code P0 (P0-PLAN §1.5): the digest is marketing, and an
  // unascertained subscriber is never sent to — a stored emailOptIn
  // cannot take effect until the account has a birth year on record.
  // The filter is applied here, not inside liveSubscriberWhere: the
  // helper is shared, and each send path states its own rule. The
  // watch mail (lib/watch-mail) applies the same birth-year filter to
  // its own marketing sends (watch digest, saved-event reminders);
  // moved/cancelled notices for a member's own saves are a separate
  // transactional flow, which the Code handling leaves unaffected.
  const users = await prisma.user.findMany({
    where: { ...liveSubscriberWhere(), birthYear: { not: null } },
    select: { id: true, emailFrequency: true, lastDigestAt: true },
  })
  // The latest composition skip per due subscriber (composition-skip rows
  // are the ones written with an empty subject; a disabled-send row keeps
  // its composed subject). A recent skip paces the next attempt to the
  // subscriber's cadence — lastDigestAt itself is never stamped by a skip,
  // so without this a monthly zero-signal subscriber would be re-composed
  // on every daily run.
  const dueUsers = users.filter((u) => digestDue(u.emailFrequency, u.lastDigestAt, now))
  const lastSkipRows = dueUsers.length
    ? await prisma.newsletterSend.findMany({
      where: { userId: { in: dueUsers.map((u) => u.id) }, status: 'SKIPPED', subject: '' },
      distinct: ['userId'],
      orderBy: [{ userId: 'asc' }, { sentAt: 'desc' }],
      select: { userId: true, sentAt: true },
    })
    : []
  const lastSkipAt = new Map(lastSkipRows.map((r) => [r.userId, r.sentAt]))
  let sent = 0, skipped = 0, noScope = 0, blocked = 0, failed = 0
  // One candidate-pool memo for the whole run: subscribers in the
  // same city/edition share the pool read (lib/newsletter/rank).
  await runWithDigestPoolMemo(async () => {
    for (const u of users) {
      if (!digestDue(u.emailFrequency, u.lastDigestAt, now)) { skipped++; continue }
      if (compositionSkipPaces(u.emailFrequency, lastSkipAt.get(u.id), now)) { skipped++; continue }
      try {
        const r = await sendDigest(u.id)
        if (r.ok) sent++
        else if ('noScope' in r && r.noScope) {
          // Due, but composition dropped them (no taste signal yet). Counted
          // apart from not-due skips so a run that silently drops subscribers
          // can never read as plain healthy.
          noScope++
          console.log(`[digest] ${u.id} skipped at composition: ${'error' in r ? r.error : 'no taste signal'}`)
        }
        else if ('skipped' in r && r.skipped) skipped++
        else {
          const blockedSend = 'blocked' in r && r.blocked
          const restricted = 'restricted' in r && r.restricted
          if (blockedSend) blocked++
          else failed++
          const safe = redactEmails('error' in r ? r.error : 'send failed')
          console.error(`[digest] ${u.id} ${blockedSend ? 'blocked' : restricted ? 'restricted' : 'failed'}: ${safe}`)
        }
      } catch (e: unknown) {
        failed++
        const safe = redactEmails(e instanceof Error ? e.message : 'send failed')
        console.error(`[digest] ${u.id}: ${safe}`)
        await recordMailDelivery({ kind: 'newsletter', userId: u.id, status: 'failed', error: safe })
      }
    }
  })
  const summary = { checked: users.length, sent, skipped, noScope, blocked, failed }
  console.log('[digest] done', summary)
  await recordMailDelivery({
    kind: 'newsletter-run',
    status: failed || blocked ? 'failed' : noScope ? 'partial' : 'ok',
    error: `checked=${summary.checked} sent=${sent} skipped=${skipped} noScope=${noScope} blocked=${blocked} failed=${failed}`,
  })
  return summary
}
