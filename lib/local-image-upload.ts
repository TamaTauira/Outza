import { createHash } from 'node:crypto'
import { takeRateLimit, UPLOAD_WINDOW_DAY_MS, UPLOAD_WINDOW_HOUR_MS, type EventImageUploadVerdict } from '@/lib/upload-rate-limit'

/**
 * Rate limits for POST /api/local/image (RT-C26), mirroring the promoter
 * event image sibling (lib/upload-rate-limit's takeEventImageUpload):
 * the same generous per-account windows for signed-in listers, under this
 * route's own key namespace, and a much tighter per-IP allowance for the
 * guest-token path — a guest upload is bound to one created listing, and
 * no household legitimately attaches photos to more than a handful of
 * fresh listings in an hour. Both fail open on counter errors, like the
 * rest of the family: the authorisation decision (session or token) is
 * the route's real gate, and a broken counter must not take down listing
 * photos. Keys carry hashes, never raw ids or addresses.
 */

export const LOCAL_IMAGE_UPLOAD_LIMIT_PER_HOUR = 60
export const LOCAL_IMAGE_UPLOAD_LIMIT_PER_DAY = 300
export const LOCAL_IMAGE_ANON_LIMIT_PER_HOUR = 10
export const LOCAL_IMAGE_ANON_LIMIT_PER_DAY = 60

async function takePair(keyBase: string, perHour: number, perDay: number): Promise<EventImageUploadVerdict> {
  const hour = await takeRateLimit(`${keyBase}:hour`, perHour, UPLOAD_WINDOW_HOUR_MS)
  if (!hour.allowed) return { ...hour, limitedBy: 'hour' }
  const day = await takeRateLimit(`${keyBase}:day`, perDay, UPLOAD_WINDOW_DAY_MS)
  if (!day.allowed) return { ...day, limitedBy: 'day' }
  return day
}

export async function takeLocalImageUpload(userId: string): Promise<EventImageUploadVerdict> {
  try {
    return await takePair(`local-image:${userId}`, LOCAL_IMAGE_UPLOAD_LIMIT_PER_HOUR, LOCAL_IMAGE_UPLOAD_LIMIT_PER_DAY)
  } catch (err) {
    console.error('[local-image-upload] counter failed; allowing upload', err instanceof Error ? err.message : err)
    return { allowed: true, retryAfterSec: 0, count: 0 }
  }
}

export async function takeAnonymousLocalImageUpload(ip: string): Promise<EventImageUploadVerdict> {
  try {
    const ipHash = createHash('sha256').update(ip).digest('hex').slice(0, 32)
    return await takePair(`local-image:anon:${ipHash}`, LOCAL_IMAGE_ANON_LIMIT_PER_HOUR, LOCAL_IMAGE_ANON_LIMIT_PER_DAY)
  } catch (err) {
    console.error('[local-image-upload] anonymous counter failed; allowing upload', err instanceof Error ? err.message : err)
    return { allowed: true, retryAfterSec: 0, count: 0 }
  }
}
