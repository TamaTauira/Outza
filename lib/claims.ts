import { prisma } from '@/lib/db'
import { approveClaim, emailMatchesOrganiser } from '@/lib/trust'
import { queueTrustItem } from '@/lib/ops/queue'
import { assessEventClaim, claimRateLimited, registrableDomain } from '@/lib/ownership'
import { verifiedOrganiserDomain } from '@/lib/event-overrides'
import { unverifiedGate } from '@/lib/account-flow'
import { renderTemplate } from '@/lib/email-catalogue'
import { sendEmail } from '@/lib/email'
import { isQaAccountEmail } from '@/lib/qa-account'
import { safeHttpUrl } from '@/lib/safe-url'

type Me = { id: string; role: string; email: string; name: string }
const clean = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max) || null

/**
 * Organiser claim + verification. Auto-approves only when the claimant's work email shares a domain with the
 * event's own website; everything else waits for manual review in /admin/trust. Admins are approved directly.
 */
export async function submitClaim(me: Me, eventId: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const ev = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, title: true, city: true, promoterId: true, organiserUrl: true, ticketUrl: true, sourceUrl: true, venueName: true, organiserName: true } })
  if (!ev) return { status: 404, body: { error: 'Event not found' } }
  if (ev.promoterId === me.id) return { status: 200, body: { ok: true, status: 'APPROVED', created: false } }
  if (ev.promoterId && me.role !== 'ADMIN') return { status: 409, body: { error: 'This listing is already managed by an organiser. If that’s wrong, use Report a problem on the event page.' } }
  const recentClaims = await prisma.eventClaim.count({ where: { userId: me.id, createdAt: { gt: new Date(Date.now() - 24 * 3600_000) } } })
  if (claimRateLimited(recentClaims)) return { status: 429, body: { error: 'That’s a lot of claims for one day. Try again tomorrow.' } }

  const orgName = clean(b.orgName, 120) ?? clean(me.name, 120)
  if (!orgName) return { status: 400, body: { error: 'Enter your organisation name' } }
  let evidenceUrl = clean(b.evidenceUrl, 500)
  if (evidenceUrl && !/^https?:\/\//i.test(evidenceUrl)) evidenceUrl = `https://${evidenceUrl}`
  if (evidenceUrl) { const safe = safeHttpUrl(evidenceUrl); if (!safe || !/^https:\/\//i.test(safe)) return { status: 400, body: { error: 'That link doesn’t look right' } }; evidenceUrl = safe }

  const existing = await prisma.eventClaim.findUnique({ where: { eventId_userId: { eventId: ev.id, userId: me.id } } })
  if (existing?.status === 'PENDING') return { status: 200, body: { ok: true, status: 'PENDING', created: false } }

  const emailDomainMatches = emailMatchesOrganiser(me.email, [ev.organiserUrl, ev.ticketUrl, ev.sourceUrl])
  const orgDomain = await verifiedOrganiserDomain(me.id).catch(() => null)
  const orgHost = orgDomain ? registrableDomain(orgDomain) : ''
  const eventHosts = [ev.organiserUrl, ev.ticketUrl, ev.sourceUrl].filter(Boolean).map((url) => {
    try { return registrableDomain(new URL(url as string).hostname) } catch { return '' }
  })
  const existingVerifiedOrgLinked = !!orgHost && eventHosts.includes(orgHost)
  const decision = assessEventClaim({
    emailDomainMatches,
    existingVerifiedOrgLinked,
    claimedByOther: !!ev.promoterId && ev.promoterId !== me.id,
    aiScore: typeof b.aiScore === 'number' ? b.aiScore : null,
  })
  const auto = me.role === 'ADMIN' || decision.outcome === 'APPROVE'
  const data = {
    orgName,
    position: clean(b.position, 120),
    evidenceUrl,
    message: clean(b.message, 2000),
    method: decision.method === 'EXISTING_ORG' ? 'EXISTING_ORG' : decision.method === 'TRUSTED_SOURCE' ? 'TRUSTED_SOURCE' : auto ? 'EMAIL_DOMAIN' : 'MANUAL',
    status: 'PENDING',
    reviewNote: null,
    reviewedAt: null,
  }
  const claim = existing
    ? await prisma.eventClaim.update({ where: { id: existing.id }, data })
    : await prisma.eventClaim.create({ data: { ...data, eventId: ev.id, userId: me.id } })

  if (auto) {
    await approveClaim(claim.id, me.role === 'ADMIN' ? 'Added by an admin' : 'Accepted automatically: work email matches the event website')
  } else {
    await queueTrustItem({
      kind: 'EVENT_CLAIM',
      targetType: 'event_claim',
      targetId: claim.id,
      summary: `Listing claim to review: ${ev.title.slice(0, 80)}`,
    })
    // P6 (board email audit P2-7): the claimant hears that the claim
    // arrived, alongside the owner notice above — silence here is what
    // produced duplicate claims. Auto-approved claims skip P6: the
    // claimant gets the P7 decision mail from approveClaim instead.
    if (!isQaAccountEmail(me.email)) {
      try {
        const mail = renderTemplate('P6', { event: ev.title })
        await sendEmail({ to: me.email, subject: mail.subject, html: mail.html, text: mail.text, kind: 'transactional' })
      } catch (err) {
        console.error('[email] claim received notice', err instanceof Error ? err.message : err)
      }
    }
  }
  return { status: 200, body: { ok: true, status: auto ? 'APPROVED' : 'PENDING', created: !existing } }
}

export type ClaimGate = (userId: string) => Promise<{ status: number; error: string } | null>

/**
 * The one claim path both surfaces share: the event-page panel and the promoter dashboard
 * both land here, so the verified-email gate and the claim itself cannot drift apart again.
 * The gate runs first — an unverified account is refused before any claim is written —
 * then the same fields (orgName, position, evidenceUrl, message) go to submitClaim.
 */
export async function submitGatedClaim(
  me: Me,
  eventId: string,
  b: Record<string, unknown>,
  deps: { gate?: ClaimGate; submit?: typeof submitClaim } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const gate = await (deps.gate ?? unverifiedGate)(me.id)
  if (gate) return { status: gate.status, body: { error: gate.error } }
  return (deps.submit ?? submitClaim)(me, eventId, b)
}
