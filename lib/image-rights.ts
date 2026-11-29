/**
 * Rights attestation for uploaded images — the ask Local listings make
 * ("I took this photo or I have permission to publish it."), enforced for
 * Local in parseCommunity (lib/community-shared.ts) and mirrored here for
 * promoter event listings. The answer is enforced at write time and never
 * stored, the same as Local.
 */

/** Server error for an unattested upload — parseCommunity's exact sentence. */
export const IMAGE_RIGHTS_SERVER_ERROR = 'Confirm you can use that photo, or remove it.'

/**
 * True for a URL produced by the event image upload pipeline: its objects are
 * stored under event-images/ with a content-hash name (sha1 hex, .webp — see
 * app/api/promoter/events/image/route.ts), whatever the bucket's folder
 * prefix or public base. The shape is pinned in the attestation tests so a
 * pipeline naming change flags this matcher for review.
 */
export function isEventImageUpload(url: string): boolean {
  try {
    return /\/event-images\/[0-9a-f]{40}\.webp$/.test(new URL(url).pathname)
  } catch {
    return false
  }
}

/**
 * The gate: a newly attached uploaded image needs imageRights === true.
 * A pasted link is not an upload and is never gated; an image the listing
 * already has (currentImageUrl) is not newly attached, so an ordinary edit
 * that leaves the image alone is not re-gated.
 */
export function imageRightsGate(input: { imageUrl: string | null; imageRights: unknown; currentImageUrl?: string | null }): string | null {
  const { imageUrl, imageRights, currentImageUrl } = input
  if (!imageUrl || imageUrl === currentImageUrl) return null
  if (!isEventImageUpload(imageUrl)) return null
  return imageRights === true ? null : IMAGE_RIGHTS_SERVER_ERROR
}
