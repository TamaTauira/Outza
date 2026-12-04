/** A listing photo for a square card. Genre holding art is chosen by the image component when this is empty. */
import { imageUrlHasFilenameText } from '@/lib/images/listing-photo'

/**
 * Known stock / placeholder sources — the same set the Local ingest
 * gate rejects (STOCK in lib/local-images.ts). A photo served from
 * one of these hosts is a generic placeholder, not the listing's own
 * picture, so the card falls back to the category holding image
 * instead of showing it (audit v4 N10). This is a source test only:
 * a genuine organiser upload that merely *looks* generic (e.g. a
 * plain sky photo on a real event host) cannot be detected from its
 * URL and is not judged here.
 */
const STOCK_SOURCE = /picsum\.photos|placehold\.co|via\.placeholder\.com|source\.unsplash\.com|\/placeholders\//i

export function cardPhoto(url?: string | null): string | null {
  if (!url || !/^https?:\/\//i.test(url) || STOCK_SOURCE.test(url)) return null
  if (imageUrlHasFilenameText(url)) return null
  return url
}
