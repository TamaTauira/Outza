import { prisma } from '@/lib/prisma'
import { isResendTestSender } from '@/lib/email'
import { sendTemplate } from '@/lib/customer-mail'
import { LEGAL_DOCS, type LegalDocId } from '@/lib/legal-docs'
import { siteUrl } from '@/lib/site-url'
import { isQaOrFixtureEmail } from '@/lib/qa-account'
import { escapeLikePattern } from '@/lib/status-judgement'

const DOCS: LegalDocId[] = ['terms', 'privacy']

/**
 * What actually changed in each legal version, in plain words — the bullets
 * the L1/L2 notices carry. Keyed by the version being sent: a version bump
 * with no entry here must never send (see runLegalNotices), because a notice
 * that cannot say what changed is worse than no notice. Entries are seeded
 * from the documents themselves; keep them minimal and strictly true.
 */
export const TERMS_CHANGE_NOTES: Record<string, string[]> = {
  '2026-12-14': [
    'You now need to be 15 or older to hold a VibePeep account — the minimum age was 13 before.',
    'The terms now apply from the moment an account is created and the acceptance is recorded; browsing the site on its own does not make you a party to them.',
    'If a change affects promoters, we now email the account address at least 14 days before it takes effect, and a promoter who rejects it can cancel for a pro-rata refund of prepaid fees.',
  ],
}

export const PRIVACY_CHANGE_NOTES: Record<string, string[]> = {
  '2026-12-14': [
    'We now ask everyone for their year of birth when they join, whichever way they sign up, so we can confirm you are 15 or over — the minimum age has risen from 13 to 15, and under-18s get extra privacy protections.',
    'Your controls: the “Store my email opens and clicks, and use my clicks to rank my picks” setting in your account’s email settings now lets you switch off open and click tracking in our emails.',
    'Your controls: the newsletter box now starts unticked at signup and everywhere else we offer the newsletter, so you are only subscribed when you tick it yourself.',
  ],
}

/** The change notes for the version being sent, or null when none exist. */
export function changeNotesFor(doc: LegalDocId, version: string): string[] | null {
  const notes = (doc === 'terms' ? TERMS_CHANGE_NOTES : PRIVACY_CHANGE_NOTES)[version]
  // Blank bullets are not notes: [''] must fail closed (anchor, no
  // send) exactly like a missing entry, never mail an empty short
  // version.
  const cleaned = (notes ?? []).map((note) => note.trim()).filter(Boolean)
  return cleaned.length ? cleaned : null
}

/** First sight of a version anchors it and does not email. A later version sends once. */
export function legalNoticeAction(markerVersion: string | null, current: string): 'anchor' | 'send' | 'skip' {
  if (!markerVersion) return 'anchor'
  if (markerVersion === current) return 'skip'
  return 'send'
}

/**
 * One claim row per user per doc version, in the same OwnerAlert table as the
 * version marker. The unique key IS the guard: a user can only ever be claimed
 * once for a version, whichever run or retry reaches them first.
 */
export function legalNoticeClaimKey(doc: LegalDocId, version: string, userId: string): string {
  return `legal-notice:${doc}:${version}:${userId}`
}

/** Inverse of legalNoticeClaimKey: the user a claim row belongs to, or null. */
export function legalNoticeClaimUserId(key: string, doc: LegalDocId, version: string): string | null {
  const prefix = `legal-notice:${doc}:${version}:`
  return key.startsWith(prefix) && key.length > prefix.length ? key.slice(prefix.length) : null
}

function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002'
}

/**
 * Claims the notice for one user. The claim is written BEFORE the email is
 * sent; if the send fails it is released again so a later run can retry.
 * Returns false when the user was already claimed (already notified).
 */
async function claimNotice(doc: LegalDocId, version: string, userId: string): Promise<boolean> {
  try {
    await prisma.ownerAlert.create({
      data: {
        key: legalNoticeClaimKey(doc, version, userId),
        kind: 'LEGAL_NOTICE',
        title: `${doc} ${version} notice`,
        detail: version,
      },
    })
    return true
  } catch (err) {
    if (isUniqueViolation(err)) return false
    throw err
  }
}

async function releaseClaim(doc: LegalDocId, version: string, userId: string) {
  await prisma.ownerAlert
    .delete({ where: { key: legalNoticeClaimKey(doc, version, userId) } })
    .catch((err: unknown) =>
      console.error(
        '[legal-notice] claim release failed',
        legalNoticeClaimKey(doc, version, userId),
        err instanceof Error ? err.message : err,
      ),
    )
}

/**
 * Versions are ISO dates ('2026-12-14'). A delivery can only have been a
 * notice for a version if it was sent on or after that version's date, which
 * is what keeps the delivery-log lookups below scoped to one version:
 * without the window, the next version bump would treat every past recipient
 * as already notified and the new notice would silently never send. A
 * version that is not a date disables those lookups entirely — the claim
 * loop still guarantees at-most-once, only the transition help is lost.
 */
export function legalNoticeSeedSince(version: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(version)) return null
  const since = new Date(`${version}T00:00:00.000Z`)
  return Number.isNaN(since.getTime()) ? null : since
}

/** Users with a recorded successful delivery of this template for this version. */
async function sentUserIdsForVersion(templateId: 'L1' | 'L2', since: Date): Promise<Set<string>> {
  const rows = await prisma.mailDelivery.findMany({
    where: { kind: `template-${templateId}`, status: 'sent', userId: { not: null }, createdAt: { gte: since } },
    select: { userId: true },
    distinct: ['userId'],
  })
  return new Set(
    rows.map((r: { userId: string | null }) => r.userId).filter((id: string | null): id is string => !!id),
  )
}

/**
 * The delivery log is the only record of the sends that went out before
 * per-user claims existed (the L1/L2 templates are sent by nothing else).
 * Anyone already recorded as sent for this version is claimed up front, so
 * the first run of this code does not mail them a second time for it.
 */
async function seedClaimsFromDeliveryLog(doc: LegalDocId, version: string, templateId: 'L1' | 'L2') {
  const since = legalNoticeSeedSince(version)
  if (!since) return
  const userIds = [...(await sentUserIdsForVersion(templateId, since))]
  if (!userIds.length) return
  await prisma.ownerAlert.createMany({
    data: userIds.map((userId: string) => ({
      key: legalNoticeClaimKey(doc, version, userId),
      kind: 'LEGAL_NOTICE',
      title: `${doc} ${version} notice`,
      detail: version,
    })),
    skipDuplicates: true,
  })
}

/**
 * A claim with no matching delivery record means the run that claimed it died
 * between the claim and the send (or the release after a failed send was
 * itself lost). Releasing those claims lets a later run retry those users
 * instead of leaving them silently un-notified. Runs at the end of a complete
 * phase, before the marker decision. The one seam: a send that succeeded
 * while its delivery-row write failed is indistinguishable from a crashed
 * send, so that user can be mailed once more — the same seam any
 * claim-before-send design has without provider idempotency.
 */
async function reconcileStrandedClaims(
  doc: LegalDocId,
  version: string,
  templateId: 'L1' | 'L2',
): Promise<number> {
  const since = legalNoticeSeedSince(version)
  if (!since) return 0
  const sent = await sentUserIdsForVersion(templateId, since)
  const claimRows = await prisma.ownerAlert.findMany({
    where: { kind: 'LEGAL_NOTICE', key: { startsWith: escapeLikePattern(`legal-notice:${doc}:${version}:`) } },
    select: { key: true },
  })
  const strandedKeys = claimRows
    .map((r: { key: string }) => r.key)
    .filter((key: string) => {
      const userId = legalNoticeClaimUserId(key, doc, version)
      return userId !== null && !sent.has(userId)
    })
  if (strandedKeys.length) {
    await prisma.ownerAlert.deleteMany({ where: { key: { in: strandedKeys } } })
  }
  return strandedKeys.length
}

/**
 * A send phase is deliberately bounded: the owner-alerts function is capped at
 * 300 seconds and shares it with the ideas digest and the health checks, and
 * the serial SMTP queue makes a full recipient list too slow to finish inside
 * one run. Claims make a bounded run safe — the next run resumes at the
 * frontier instead of starting again from the first account.
 */
const MAX_SEND_ATTEMPTS_PER_DOC = 60
const SEND_PHASE_BUDGET_MS = 120_000
export const RECIPIENT_PAGE_SIZE = 500

/**
 * One page of recipients in stable (createdAt, id) order. A short page is
 * the end of the set; a full page may have more behind it, so the walk
 * always probes one page further rather than guessing from the page size.
 */
export function recipientPage<T extends { id: string }>(
  users: T[],
  pageSize: number,
): { users: T[]; nextCursor: string | null; exhausted: boolean } {
  const exhausted = users.length < pageSize
  return {
    users,
    nextCursor: exhausted || users.length === 0 ? null : users[users.length - 1].id,
    exhausted,
  }
}

/**
 * Walks every recipient exactly once, page by page in the fetcher's stable
 * order, until the set is exhausted or `visit` returns 'stop' (the phase
 * bounds). `exhausted` is true only when every user was visited and the
 * final page came back short — anything else means the phase was cut short
 * and must be reported as truncated.
 */
export async function walkRecipients<T extends { id: string }>(
  fetchPage: (cursor: string | null) => Promise<T[]>,
  pageSize: number,
  visit: (user: T) => Promise<'continue' | 'stop'>,
): Promise<{ exhausted: boolean; visited: number }> {
  let cursor: string | null = null
  let visited = 0
  for (;;) {
    const page = recipientPage(await fetchPage(cursor), pageSize)
    for (const user of page.users) {
      visited += 1
      if ((await visit(user)) === 'stop') return { exhausted: false, visited }
    }
    if (page.exhausted) return { exhausted: true, visited }
    cursor = page.nextCursor
  }
}

/**
 * When the terms or privacy version changes, tell account holders once.
 * The version already on the site is anchored, so this deploy does not mail anyone.
 * The shared Resend test sender cannot reach customers, so that transport does not send.
 *
 * "Once" is per user per version, enforced by the claim rows above: the old
 * code stamped only a single global marker after the whole loop, so any run
 * cut short before the loop finished mailed the same people again next hour.
 */
export async function runLegalNotices() {
  const results: {
    doc: string
    action: string
    sent?: number
    alreadyNotified?: number
    failed?: number
    stranded?: number
    truncated?: boolean
  }[] = []
  for (const doc of DOCS) {
    const version = LEGAL_DOCS[doc].version
    const key = `legal-notice:${doc}`
    const marker = await prisma.ownerAlert.findUnique({ where: { key } })
    const action = legalNoticeAction(marker?.detail ?? null, version)
    if (action === 'anchor') {
      await prisma.ownerAlert.create({
        data: { key, kind: 'LEGAL_NOTICE', title: `${doc} ${version}`, detail: version, lastEmailedAt: new Date() },
      })
      results.push({ doc, action })
      continue
    }
    if (action === 'skip') {
      results.push({ doc, action })
      continue
    }
    // A version with no change notes anchors instead of sending: the notice
    // exists to say what changed, so a bump nobody wrote notes for produces
    // zero sends and a loud, durable anchor record — never a send with
    // empty or boilerplate bullets. The version marker stays on the old
    // version, so every later run re-checks (and re-logs) until notes land.
    const notes = changeNotesFor(doc, version)
    if (!notes) {
      console.error(`[legal-notice] no change notes for ${doc} ${version} — anchored, not sending`)
      // The anchor record is bookkeeping: a failure to write it (beyond the
      // expected already-recorded unique violation) must not abort the run
      // — the zero-send guarantee comes from this check's position, not
      // from the record. Log and continue.
      try {
        await prisma.ownerAlert.create({
          data: {
            key: `legal-notice:${doc}:no-notes:${version}`,
            kind: 'LEGAL_NOTICE',
            title: `${doc} ${version} has no change notes — notice held`,
            detail: version,
          },
        })
      } catch (err) {
        if (!isUniqueViolation(err)) {
          console.error('[legal-notice] no-notes anchor record failed', doc, version, err instanceof Error ? err.message : err)
        }
      }
      results.push({ doc, action: 'anchored-no-notes' })
      continue
    }
    if (isResendTestSender()) {
      results.push({ doc, action: 'held' })
      continue
    }
    const templateId = doc === 'terms' ? ('L1' as const) : ('L2' as const)
    await seedClaimsFromDeliveryLog(doc, version, templateId)
    let sent = 0
    let alreadyNotified = 0
    let failed = 0
    let examined = 0
    const startedAt = Date.now()
    const href = `${siteUrl()}${LEGAL_DOCS[doc].path}`
    // Page through ALL account holders in stable (createdAt, id) order: the
    // old single take-500 query never examined accounts beyond the oldest
    // 500, so a version could never finish notifying. The phase bounds
    // still stop the walk early; that stop is reported as truncated below.
    const { exhausted } = await walkRecipients(
      (cursor: string | null) =>
        prisma.user.findMany({
          select: { id: true, email: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: RECIPIENT_PAGE_SIZE,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        }),
      RECIPIENT_PAGE_SIZE,
      async (user: { id: string; email: string }) => {
        if (isQaOrFixtureEmail(user.email)) return 'continue' as const
        if (
          examined > 0 &&
          (sent + failed >= MAX_SEND_ATTEMPTS_PER_DOC || Date.now() - startedAt > SEND_PHASE_BUDGET_MS)
        ) {
          return 'stop' as const
        }
        examined += 1
        const fresh = await claimNotice(doc, version, user.id)
        if (!fresh) {
          alreadyNotified += 1
          return 'continue' as const
        }
        let delivered = false
        try {
          const result =
            doc === 'terms'
              ? await sendTemplate('L1', user.email, { href, bullets: notes }, user.id)
              : await sendTemplate('L2', user.email, { href, bullets: notes }, user.id)
          delivered = result.ok
        } catch (err) {
          console.error(
            '[legal-notice] send threw',
            doc,
            version,
            err instanceof Error ? err.message : err,
          )
        }
        if (delivered) {
          sent += 1
        } else {
          failed += 1
          await releaseClaim(doc, version, user.id)
        }
        return 'continue' as const
      },
    )
    // The phase counts as truncated unless the walk reached the end of the
    // recipient set: a phase stopped early by the attempt or budget bounds
    // has accounts it never examined, so the marker cannot seal over them.
    const truncated = !exhausted
    const stranded = truncated ? 0 : await reconcileStrandedClaims(doc, version, templateId)
    // The global marker only advances when the whole list has been worked
    // with nothing left failed or stranded: from then on the fast path skips
    // in one read. Otherwise the old marker stays, and the claim rows carry
    // the per-user state into the next run instead.
    if (!truncated && failed === 0 && stranded === 0) {
      await prisma.ownerAlert.update({
        where: { key },
        data: { detail: version, title: `${doc} ${version}`, lastEmailedAt: new Date(), lastSeen: new Date() },
      })
    }
    console.log('[legal-notice]', JSON.stringify({ doc, version, sent, alreadyNotified, failed, stranded, truncated }))
    results.push({ doc, action: 'send', sent, alreadyNotified, failed, stranded, truncated })
  }
  return results
}
