/**
 * Itineraries live on the account (B10 / R-40) with this device's copy
 * as the working cache — the same shape as Saved and Collections. Each
 * account has its own cache key; the guest key holds what a signed-out
 * visitor built on this device.
 *
 * Signing in lands the guest stops in the account (they merge into its
 * list and the guest bucket is emptied), exactly like guest saves.
 * Signing out clears nothing: the account's plan is on the account, and
 * its device cache stays keyed to that account, never shown to anyone
 * else. The old shared key is not reused.
 */

export const ITINERARY_KEY_PREFIX = 'outza-itinerary-v1'
export const LEGACY_ITINERARY_KEY = 'outza-itinerary-v1'
export const GUEST_ITINERARY_KEY = 'outza-itinerary-v1:guest'

export function itineraryStorageKey(userId: string | null | undefined): string {
  if (!userId) return GUEST_ITINERARY_KEY
  return `${ITINERARY_KEY_PREFIX}:user:${userId}`
}

/** True when a bind to an account should land the device's guest stops in it: any bind to a user other than the one already bound. */
export function guestItineraryLands(previousUserId: string | null | undefined, nextUserId: string | null | undefined): boolean {
  return !!nextUserId && previousUserId !== nextUserId
}
