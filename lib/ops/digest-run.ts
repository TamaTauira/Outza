import { prisma } from '@/lib/db'
import { sendEmail, emailSendingEnabled, OWNER_EMAIL } from '@/lib/email'
import { digestEmail } from '@/lib/ops/digest-mail'
import { botKindLabel, loadBotWeekSummary } from '@/lib/ops/bot-summary'
import { describeDigestItems } from '@/lib/ops/describe'
import { majorDependencyTitles } from '@/lib/ops/deps'
import { ensureOpsTables } from '@/lib/ops/ensure'
import { digestTokenSecretConfigured, newDigestToken, tokenHash } from '@/lib/ops/tokens'
import { siteUrl } from '@/lib/site-url'
import { loadRuleConfig } from '@/lib/ops/decide'
import { classifyPastItems, selectActionable } from '@/lib/ops/past-items'

const SHOWN = 30
/** Oldest OPEN items scanned for the past-item guard. Well past any
 * queue size seen; beyond it the headline overstates rather than
 * understates (see selectActionable). */
const SCAN = 5000

/**
 * The items the email shows and the waiting count it headlines.
 * Past-event items are neither shown nor counted: the question they
 * ask is moot, and being oldest they otherwise head every email.
 * The resolver's expiry sweep closes them on its hourly runs; this
 * guard covers the gap before it drains them, and it shares the
 * sweep's verdict, so human-reserved classes (protected pairs,
 * claims, postponed listings, classes whose rule the owner switched
 * off) stay visible here exactly as they stay unclosed there.
 *
 * Every step of the guard — the scan-window load, the rule-switch
 * read and the classification — sits inside the try: if any of it
 * fails, the classic unfiltered email (oldest SHOWN, full count)
 * still goes out, which is never worse than before the guard
 * existed. Only if that classic load also fails does the digest
 * throw, as it always has.
 */
async function loadDigestSelection(now: Date, totalOpen: number) {
  try {
    const openWindow = await prisma.opsDigestItem.findMany({
      where: { status: 'OPEN' },
      orderBy: { createdAt: 'asc' },
      take: SCAN,
    })
    const { enabled } = await loadRuleConfig()
    const past = await classifyPastItems(openWindow, now, enabled)
    const selection = selectActionable(openWindow, new Set(past.keys()), totalOpen, SHOWN)
    return { waiting: selection.waiting, items: selection.shownItems }
  } catch (err) {
    console.error('[ops-digest] past-item guard failed', err instanceof Error ? err.message : err)
    const items = await prisma.opsDigestItem.findMany({
      where: { status: 'OPEN' },
      orderBy: { createdAt: 'asc' },
      take: SHOWN,
    })
    return { waiting: totalOpen, items }
  }
}

/**
 * Monday 9:00 am AEDT. The email leads with what the bots decided this
 * week (counts by kind plus a spot-check sample); it is skipped only
 * when nothing is waiting AND the bots handled nothing.
 */
export async function runWeeklyDigest(now = new Date()) {
  await ensureOpsTables()
  const stale = new Date(now.getTime() - 36 * 60 * 60 * 1000)
  await prisma.opsDigestItem.updateMany({
    where: { status: 'QUEUED', createdAt: { lt: stale } },
    data: { status: 'OPEN' },
  })
  const totalOpen = await prisma.opsDigestItem.count({ where: { status: 'OPEN' } })
  const { waiting, items } = await loadDigestSelection(now, totalOpen)
  // The bot summary is a safeguard, not a gate: if it fails, the classic
  // approvals email still goes out.
  const summary = await loadBotWeekSummary(now).catch((err) => {
    console.error('[ops-digest] bot summary failed', err instanceof Error ? err.message : err)
    return null
  })
  if (!waiting && !summary?.total) return { sent: false, reason: 'nothing-to-approve', waiting: 0 }
  if (!emailSendingEnabled()) return { sent: false, reason: 'email off', waiting }
  if (!digestTokenSecretConfigured()) return { sent: false, reason: 'OPS_DIGEST_SECRET or CRON_SECRET is not set', waiting }

  const home = siteUrl()
  const described = await describeDigestItems(items)
  const links = []
  for (const item of items) {
    const approve = newDigestToken(item.id, 'approve', now.getTime())
    const decline = newDigestToken(item.id, 'decline', now.getTime())
    await prisma.opsDigestToken.createMany({
      data: [
        { tokenHash: tokenHash(approve.token), itemId: item.id, action: 'approve', expiresAt: new Date(approve.payload.exp) },
        { tokenHash: tokenHash(decline.token), itemId: item.id, action: 'decline', expiresAt: new Date(decline.payload.exp) },
      ],
    })
    links.push({
      summary: described.get(item.id) ?? item.summary,
      approveUrl: `${home}/api/ops/digest?token=${encodeURIComponent(approve.token)}`,
      declineUrl: `${home}/api/ops/digest?token=${encodeURIComponent(decline.token)}`,
    })
  }
  const notes = await majorDependencyTitles()
  const mail = digestEmail({
    items: links,
    handled: summary?.total ?? 0,
    extra: Math.max(0, waiting - items.length),
    undoUrl: `${home}/admin/ops`,
    notes,
    botSummary: summary
      ? {
        total: summary.total,
        lines: summary.byKind.map((row) => ({ label: row.label, count: row.count })),
        sample: summary.sample.map((row) => ({ label: botKindLabel(row.kind), subject: row.subject, reason: row.reason })),
        adminUrl: `${home}/admin/ops`,
      }
      : undefined,
  })
  const sent = await sendEmail({ to: OWNER_EMAIL, subject: mail.subject, html: mail.html, text: mail.text, kind: 'transactional' })
  if (!sent.ok) return { sent: false, reason: sent.error ?? 'send failed', waiting }
  return { sent: true, waiting, shown: items.length, handled: summary?.total ?? 0 }
}
