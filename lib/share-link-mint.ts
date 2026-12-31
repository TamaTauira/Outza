/**
 * Whether a promoter tracked link may be minted for an event.
 * Pure (community-shared is client-safe), so the judgement is
 * unit-testable without the database.
 *
 * Resolution (/s/[code]) deliberately discloses nothing for a
 * non-public event: it redirects to the home page rather than
 * leaking a held-back, hidden or in-review listing's slug. A
 * link minted for such an event is therefore a broken artefact
 * from birth — it lands home until the listing goes public,
 * with nothing telling the promoter why (outputs audit,
 * 1 Jan 2027). Minting refuses instead, with the reason, and
 * the promoter mints in seconds once the listing is live.
 *
 * Duplicate copies are judged by the route's async door check
 * (the canonical target must be public); this pure half covers
 * every other arm and returns null for a duplicate so the
 * route can run that check.
 */
import { isCancelledStatus, isPublicEventRow, titleHeldBack } from '@/lib/community-shared'

export type ShareLinkMintRow = {
  title?: string | null
  deletedAt?: Date | string | null
  approvalState?: string | null
  hidden?: boolean | null
  moderationStatus?: string | null
  status?: string | null
  duplicateOfId?: string | null
}

export const SHARE_LINK_NOT_PUBLIC_ERROR =
  'That listing is not public yet, so a tracked link would land on the home page. Publish it (or wait for its review to finish), then mint the link.'

/** The refusal reason, or null when minting may proceed. */
export function shareLinkMintBlock(row: ShareLinkMintRow | null | undefined): string | null {
  if (!row || row.deletedAt) return SHARE_LINK_NOT_PUBLIC_ERROR
  if (row.duplicateOfId) return null
  // Cancelled-but-otherwise-public resolves to its generic
  // listing path, so it may mint; every other non-public arm
  // (hidden, in review, unapproved, held-back title) refuses.
  if (isCancelledStatus(row.status)) {
    const otherwisePublic = (!row.approvalState || row.approvalState === 'APPROVED')
      && !row.hidden
      && row.moderationStatus !== 'review'
      && row.moderationStatus !== 'hidden'
      && !titleHeldBack(row.title)
    return otherwisePublic ? null : SHARE_LINK_NOT_PUBLIC_ERROR
  }
  return isPublicEventRow(row) ? null : SHARE_LINK_NOT_PUBLIC_ERROR
}
