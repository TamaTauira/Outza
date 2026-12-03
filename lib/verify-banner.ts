/**
 * Server-side dismissal state for the consumer confirm-email banner (FB2 / H6).
 *
 * The dismissal used to live only in localStorage on one device, so the
 * banner came back on every other device and whenever site data was
 * cleared. It now also lives on the account, stored with the codebase's
 * existing WatchNotice marker pattern (the same pattern as REMINDER-ARM /
 * REMINDER-OFF in app/api/me): one marker row per account, written and
 * read only through app/api/me/verify-banner for the signed-in person.
 * Reminder mail only ever queries its own kinds (REMINDER, REMINDER-ARM,
 * REMINDER-OFF), so this kind can never leak into a reminder send.
 */
export const VERIFY_BANNER_KIND = 'VERIFY-BANNER'

/** Account-scoped marker, mirroring the REMINDER-ARM account marker. */
export const VERIFY_BANNER_EVENT_ID = 'account'

/**
 * Whether the consumer banner shows. Verification itself still hides it
 * (the session's verified flag), a dismissal — device-local or the
 * server-side account marker — hides it for good, and it stays a
 * not-minute-one nag: it waits until the person has saved something
 * (R-54). It also never renders over the Ask overlay: while Ask is open
 * the banner stays out of the way and returns when Ask closes. The
 * promoter (embed) variant does not use this decision.
 */
export function consumerVerifyBannerVisible(input: {
  verified: boolean
  dismissed: boolean
  savedCount: number
  askOpen?: boolean
}): boolean {
  if (input.verified) return false
  if (input.dismissed) return false
  if (input.askOpen) return false
  return input.savedCount > 0
}
