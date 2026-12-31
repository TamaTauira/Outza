import { HELD_BACK_TITLE_NOT, NOT_CANCELLED_STATUS_WHERE } from '@/lib/community-shared'

/**
 * Who may appear on the public promoter directory and organiser page.
 * Test, QA and unpublished accounts stay out. A personal name with no
 * organisation profile stays out. This does not change stored rows.
 */

const TEST_LABEL = /\b(qa|q\.a\.|test|probe|viewport|placeholder|dummy|sample)\b|partner check|legal check|please ignore/i
const TEST_EMAIL = /(?:^|[.+_-])(?:qa|test|probe)(?:$|[.+_@-])|@example\.(?:com|org|net)$|mailinator|yopmail/i

export function publicListingFilter() {
  return {
    // Published means approved where an approval state exists: a
    // first-listing hold or community submission still PENDING (or
    // REJECTED/REMOVED) must not make its promoter public. Ingested
    // rows carry a null state and stay published — the same arm
    // PUBLIC_EVENT_AND uses for the board.
    AND: [
      NOT_CANCELLED_STATUS_WHERE,
      HELD_BACK_TITLE_NOT,
      { OR: [{ approvalState: null }, { approvalState: 'APPROVED' }] },
      {
        OR: [
          { moderationStatus: null },
          { moderationStatus: { notIn: ['review', 'hidden'] } },
        ],
      },
    ],
    hidden: false,
    deletedAt: null,
    duplicateOfId: null,
  }
}

export function isTestPromoterLabel(value: string | null | undefined): boolean {
  const text = (value ?? '').trim()
  if (!text) return false
  return TEST_LABEL.test(text)
}

export function isTestPromoterEmail(value: string | null | undefined): boolean {
  const text = (value ?? '').trim().toLowerCase()
  if (!text) return false
  return TEST_EMAIL.test(text)
}

/** A directory row needs an organisation name, a published listing, and no test markers. */
export function isPublicPromoterProfile(input: {
  orgName: string | null | undefined
  name?: string | null
  email?: string | null
  publishedListings: number
}): boolean {
  const org = (input.orgName ?? '').trim()
  if (!org) return false
  if (input.publishedListings < 1) return false
  if (isTestPromoterLabel(org) || isTestPromoterLabel(input.name)) return false
  if (isTestPromoterEmail(input.email)) return false
  return true
}

/**
 * Follower-count filter: QA/test fixture accounts do not inflate a
 * public tally. This is the queryable subset of the label/email
 * markers above (Prisma has no regex arm); the residual is a fixture
 * whose markers match neither arm, and ordinary sybil accounts,
 * which no count filter can tell from real followers — the hourly
 * follow cap bounds how fast one account can mint follows, not how
 * many accounts exist.
 */
export function publicFollowerFilter() {
  return {
    follower: {
      NOT: [
        { email: { contains: '+qa', mode: 'insensitive' as const } },
        { email: { contains: 'qa@', mode: 'insensitive' as const } },
        { email: { contains: '+test', mode: 'insensitive' as const } },
        { email: { contains: 'test@', mode: 'insensitive' as const } },
        { email: { contains: '@example.', mode: 'insensitive' as const } },
        { name: { contains: 'qa test', mode: 'insensitive' as const } },
        { orgName: { contains: 'qa test', mode: 'insensitive' as const } },
      ],
    },
  }
}
