import { prisma } from '@/lib/db'
import { LOCAL_LISTING_SCRUB, listingNeedsTakeDown } from '@/lib/account-data'

/**
 * The account-deletion transaction, shared by the two doors that end
 * an account: the member's own close-account flow
 * (app/api/me/close — which adds its email-confirmation step and the
 * account-closed email around this) and the Children's Code age step
 * (app/api/me PATCH: an unascertained account that declares an
 * under-15 year is hard-deleted, P0-PLAN §1.2).
 *
 * Relations with a cascade or SetNull rule in the schema are handled
 * by the user delete itself. Everything that can hold the person's
 * data WITHOUT such a rule is scrubbed, detached or deleted first,
 * inside the same transaction, so a failure anywhere leaves the
 * account fully intact.
 */
export async function deleteAccountWithData(user: { id: string; email: string; name?: string | null }): Promise<void> {
  const email = user.email.toLowerCase()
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
      where: { OR: [{ userId: user.id }, { contactEmail: email }] },
      select: { id: true, title: true, description: true, contactEmail: true, organiserName: true },
    })
    for (const l of locals) {
      const embeds = listingNeedsTakeDown([l.title, l.description], [email, user.name, l.organiserName, l.contactEmail])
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
      where: { OR: [{ promoterId: user.id }, { contactEmail: email }] },
      select: { id: true, title: true, description: true, contactEmail: true, organiserName: true, communityKey: true, deletedAt: true },
    })
    for (const e of community) {
      const embeds = listingNeedsTakeDown([e.title, e.description], [email, user.name, e.organiserName, e.contactEmail])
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
    await tx.communityTemplate.deleteMany({ where: { OR: [{ userId: user.id }, { ownerEmail: email }] } })
    await tx.googleBusinessConnection.deleteMany({ where: { userId: user.id } })
    await tx.newsletterSend.deleteMany({ where: { userId: user.id } })
    await tx.togetherVote.deleteMany({ where: { userId: user.id } })
    await tx.togetherItem.updateMany({ where: { addedById: user.id }, data: { addedById: null } })
    await tx.sponsorshipLead.deleteMany({ where: { OR: [{ userId: user.id }, { email }] } })
    await tx.contactMessage.deleteMany({ where: { email } })
    await tx.verificationToken.deleteMany({ where: { identifier: email } })
    await tx.communityCode.deleteMany({ where: { email } })
    await tx.emailVerificationCode.deleteMany({ where: { email } })

    // Rows whose link SetNulls on delete but which keep the person's own
    // words or address: clear the personal fields, keep the row's purpose.
    await tx.suggestion.updateMany({ where: { userId: user.id }, data: { name: null, email: null } })
    await tx.eventReport.updateMany({ where: { OR: [{ userId: user.id }, { email: { equals: email, mode: 'insensitive' } }] }, data: { email: null } })
    await tx.localListingReport.updateMany({ where: { OR: [{ userId: user.id }, { email: { equals: email, mode: 'insensitive' } }] }, data: { email: null } })
    await tx.mailDelivery.updateMany({ where: { userId: user.id }, data: { userId: null } })
    await tx.intelAuditLog.updateMany({ where: { userId: user.id }, data: { userId: null } })

    // Last: the delete itself. Cascades remove accounts, sessions, auth
    // tokens, saves, attendances, collections, the itinerary, friendships,
    // follows, claims and the billing-linked rows; SetNull links detach.
    await tx.user.delete({ where: { id: user.id } })
  })
}
