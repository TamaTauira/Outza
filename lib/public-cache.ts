import { PUBLIC_EVENT_TAG, SUBURB_EVENT_TAG } from '@/lib/http-cache'

/**
 * Drop the shared listings cache after ingest.
 * CDN responses still expire on their s-maxage (at most 10 minutes).
 */
export async function invalidatePublicEvents(): Promise<void> {
  const { revalidateTag } = await import('next/cache')
  // Next 16 requires a cache profile. `max` follows the route's own revalidate window.
  revalidateTag(PUBLIC_EVENT_TAG, 'max')
}

/**
 * Drop the warm-only entries (suburb lists/totals, topic
 * totals, city/topic landing data). Only the totals warm
 * calls this, immediately before refilling them: renders
 * cannot refill those families, so invalidating them anywhere
 * else leaves the counts and lists serving last-good forms
 * until the next warm (up to 48 hours under the ingest
 * cadence). See SUBURB_EVENT_TAG.
 */
export async function invalidateSuburbEvents(): Promise<void> {
  const { revalidateTag } = await import('next/cache')
  revalidateTag(SUBURB_EVENT_TAG, 'max')
}
