/**
 * Synthetic QA logins. They stay in the database for later tests and never
 * count as audience, newsletter subscribers, or reminder recipients.
 * The address shape is the flag: the user table has no separate test column.
 */
const QA_EMAIL = /^outza-tester\+qa-[a-z0-9-]+@mail\.grokbot\.com$/

export function isQaAccountEmail(email: string | null | undefined): boolean {
  return !!email && QA_EMAIL.test(email.trim().toLowerCase())
}

/**
 * Test-harness addresses beyond the strict QA-login shape: anything on the
 * harness's grokbot.com domain family (including malformed variants such as
 * mail.grokbot.comns, which cannot receive mail) and any address on a .test
 * TLD (vibepeep.test and friends, which can never receive mail). Bulk mail
 * must never be addressed to them — every attempt burns the serial SMTP
 * queue and bounces back at the sending mailbox.
 */
export function isQaOrFixtureEmail(email: string | null | undefined): boolean {
  if (isQaAccountEmail(email)) return true
  if (!email) return false
  const domain = email.trim().toLowerCase().split('@')[1] ?? ''
  return domain.includes('grokbot.com') || domain.endsWith('.test')
}

/** Prisma filter: opted-in people who are not QA accounts. */
export function liveSubscriberWhere() {
  return {
    emailOptIn: true as const,
    NOT: {
      AND: [
        { email: { startsWith: 'outza-tester+qa-' } },
        { email: { endsWith: '@mail.grokbot.com' } },
      ],
    },
  }
}
