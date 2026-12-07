import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { LOCAL_LISTING_SCRUB, listingNeedsTakeDown } from '@/lib/account-data'

export const dynamic = 'force-dynamic'

/**
 * Permanently deletes the signed-in account. The body must repeat the account email.
 *
 * Relations with a cascade or SetNull rule in the schema are handled by the
 * user delete itself. Everything that can hold the person's data WITHOUT such
 * a rule is scrubbed, detached or deleted first, inside the same transaction,
 * so a failure anywhere leaves the account fully intact. The account-closed
 * email is sent only after the transaction has committed: a failed delete
 * must never be announced as a closed account.
 */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const b = await req.json().catch(() => ({}))
  const confirm = String(b.confirm ?? '').trim().toLowerCase()
  if (!me.email || confirm !== me.email.toLowerCase()) {
    return NextResponse.json({ error: 'Type your account email to close it' }, { status: 400 })
  }
  const email = me.email.toLowerCase()
  try {
    await prisma.$transaction(async (tx) => {
      // Local listings have no User relation: without this pass they would
      // stay live with the lister's contact email, name and IP hash under a
      // dangling userId. Listings submitted signed-out carry no userId at
      // all, so the pass also matches on the contact email (stored
      // lowercased, matching the normalised account email above). Scrub the submitter fields and detach ownership.
      // A listing whose own text carries the contact details cannot be
      // scrubbed field by field, so it is taken down (status REMOVED, the
      // LocalListing remove convention) instead of staying public.
      const locals = await tx.localListing.findMany({
        where: { OR: [{ userId: me.id }, { contactEmail: email }] },
        select: { id: true, title: true, description: true, contactEmail: true, organiserName: true },
      })
      for (const l of locals) {
        const embeds = listingNeedsTakeDown([l.title, l.description], [email, me.name, l.organiserName, l.contactEmail])
        await tx.localListing.update({
          where: { id: l.id },
          data: {
            userId: null,
            ipHash: null,
            ...LOCAL_LISTING_SCRUB,
            ...(embeds ? { status: 'REMOVED' } : {}),
          },
        })
      }

      // Community listings are Event rows. The promoter link SetNulls on the
      // user delete, but the private contact email, the manage-link hash and
      // the submit IP hash sit on the row itself and would survive it.
      const community = await tx.event.findMany({
        where: { OR: [{ promoterId: me.id }, { contactEmail: email }] },
        select: { id: true, title: true, description: true, contactEmail: true, organiserName: true, communityKey: true, deletedAt: true },
      })
      for (const e of community) {
        const embeds = listingNeedsTakeDown([e.title, e.description], [email, me.name, e.organiserName, e.contactEmail])
        const takeDown = embeds && e.communityKey != null && e.deletedAt == null
        await tx.event.update({
          where: { id: e.id },
          data: {
            contactEmail: null,
            manageTokenHash: null,
            submitIpHash: null,
            organiserName: null,
            ...(takeDown ? { approvalState: 'REMOVED', deletedAt: new Date() } : {}),
          },
        })
      }

      // Rows with no User relation at all, keyed by userId or email.
      await tx.communityTemplate.deleteMany({ where: { OR: [{ userId: me.id }, { ownerEmail: email }] } })
      await tx.googleBusinessConnection.deleteMany({ where: { userId: me.id } })
      await tx.newsletterSend.deleteMany({ where: { userId: me.id } })
      await tx.togetherVote.deleteMany({ where: { userId: me.id } })
      await tx.togetherItem.updateMany({ where: { addedById: me.id }, data: { addedById: null } })
      await tx.sponsorshipLead.deleteMany({ where: { OR: [{ userId: me.id }, { email }] } })
      await tx.contactMessage.deleteMany({ where: { email } })
      await tx.verificationToken.deleteMany({ where: { identifier: email } })
      await tx.communityCode.deleteMany({ where: { email } })
      await tx.emailVerificationCode.deleteMany({ where: { email } })

      // Rows whose link SetNulls on delete but which keep the person's own
      // words or address: clear the personal fields, keep the row's purpose.
      await tx.suggestion.updateMany({ where: { userId: me.id }, data: { name: null, email: null } })
      await tx.eventReport.updateMany({ where: { OR: [{ userId: me.id }, { email: { equals: email, mode: 'insensitive' } }] }, data: { email: null } })
      await tx.localListingReport.updateMany({ where: { OR: [{ userId: me.id }, { email: { equals: email, mode: 'insensitive' } }] }, data: { email: null } })
      await tx.mailDelivery.updateMany({ where: { userId: me.id }, data: { userId: null } })
      await tx.intelAuditLog.updateMany({ where: { userId: me.id }, data: { userId: null } })

      // Last: the delete itself. Cascades remove accounts, sessions, auth
      // tokens, saves, attendances, collections, the itinerary, friendships,
      // follows, claims and the billing-linked rows; SetNull links detach.
      await tx.user.delete({ where: { id: me.id } })
    })
  } catch (err) {
    console.error('[account] close failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not close account' }, { status: 500 })
  }
  const { sendAccountClosed } = await import('@/lib/customer-mail')
  await sendAccountClosed(me.email).catch((err) => console.error('[account] closed mail', err instanceof Error ? err.message : err))
  return NextResponse.json({ ok: true })
}
