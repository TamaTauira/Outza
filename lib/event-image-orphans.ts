import { prisma } from '@/lib/prisma'
import { deleteFile, listObjects, storagePath } from '@/lib/s3'

/**
 * Orphaned promoter event image uploads: the upload endpoint
 * (app/api/promoter/events/image) stores the re-encoded photo in the
 * bucket the moment the promoter picks it, before the event is saved.
 * An upload whose form is abandoned — or whose event is later deleted —
 * is referenced by nothing and would sit in the bucket forever. This
 * pass reaps those, as one of the finalize chunk's post-steps, on the
 * same discipline as lib/retirement.ts and lib/link-health.ts:
 *
 * - Only the exact upload shape is ever a candidate: a file directly
 *   under event-images/ named <sha1 of its bytes>.webp. The image
 *   pipeline's own store lives under event-images/<contentHash>/… —
 *   folders are never candidates, so processed originals and variants
 *   cannot be touched.
 * - A candidate is deleted only when NOTHING references its content
 *   hash: no live event's imageUrl or gallery, no image asset still
 *   linked to a live event or listing, no account avatar. References
 *   are matched by the hash in the file name, not by full URL, so a
 *   storage base-URL change since upload cannot unprotect a live image.
 * - Age is the second lock: nothing younger than
 *   EVENT_IMAGE_ORPHAN_MIN_AGE_MS (7 days) is deleted, however
 *   unreferenced — an edit form holds the returned URL in the browser
 *   until save, and a week is far beyond any form session, retry loop
 *   or clock disagreement between the bucket and this process.
 * - The pass deletes nothing when the bucket listing is incomplete
 *   (listing failed or hit the page cap): a partial listing would make
 *   live images look orphaned. Deletions per run are capped, oldest
 *   first, so a first run against a large backlog drains gradually.
 *
 * The planner is pure and unit-tested; the pass is the only effectful
 * part. Deleting the upload file never breaks a processed event image:
 * the pipeline keeps its own original and variants under its folder.
 */

export const EVENT_IMAGE_ORPHAN_BUDGET_MS = 60_000
export const EVENT_IMAGE_ORPHAN_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const EVENT_IMAGE_ORPHAN_MAX_DELETIONS = 200

const UPLOAD_NAME = /^([0-9a-f]{40})\.webp$/

/** The content hash an uploaded-image URL points at, or null when the URL is not one. */
export function uploadHashFromUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const at = url.indexOf('/event-images/')
  if (at < 0) return null
  const tail = url.slice(at + '/event-images/'.length).split(/[?#]/)[0]
  const m = UPLOAD_NAME.exec(tail)
  return m ? m[1] : null
}

export type StoredUploadObject = { key: string; lastModified: Date }

export type OrphanPlan = {
  /** Bucket keys to delete, oldest first, capped at maxDeletions. */
  deleteKeys: string[]
  referenced: number
  tooYoung: number
  /** Keys under the prefix that are not the upload shape (pipeline folders, anything else). */
  otherShape: number
  /** Candidates left undeleted only because the per-run cap was reached. */
  capped: number
}

export function planEventImageOrphans(opts: {
  objects: StoredUploadObject[]
  referencedHashes: ReadonlySet<string>
  /** Bucket prefix the upload files live under, e.g. storagePath('event-images/'). */
  prefix: string
  now: Date
  minAgeMs?: number
  maxDeletions?: number
}): OrphanPlan {
  const minAgeMs = opts.minAgeMs ?? EVENT_IMAGE_ORPHAN_MIN_AGE_MS
  const maxDeletions = opts.maxDeletions ?? EVENT_IMAGE_ORPHAN_MAX_DELETIONS
  const cutoff = opts.now.getTime() - minAgeMs
  let referenced = 0
  let tooYoung = 0
  let otherShape = 0
  const orphans: StoredUploadObject[] = []
  for (const obj of opts.objects) {
    if (!obj.key.startsWith(opts.prefix)) { otherShape++; continue }
    const m = UPLOAD_NAME.exec(obj.key.slice(opts.prefix.length))
    if (!m) { otherShape++; continue }
    if (opts.referencedHashes.has(m[1])) { referenced++; continue }
    if (obj.lastModified.getTime() > cutoff) { tooYoung++; continue }
    orphans.push(obj)
  }
  orphans.sort((a, b) => a.lastModified.getTime() - b.lastModified.getTime())
  return {
    deleteKeys: orphans.slice(0, maxDeletions).map((o) => o.key),
    referenced,
    tooYoung,
    otherShape,
    capped: Math.max(0, orphans.length - maxDeletions),
  }
}

/** Every content hash a live row still points at. See the module comment for the sources. */
async function referencedUploadHashes(): Promise<Set<string>> {
  const hashes = new Set<string>()
  const add = (url: string | null | undefined) => {
    const h = uploadHashFromUrl(url)
    if (h) hashes.add(h)
  }
  const [eventImages, galleryRows, assets, users] = await Promise.all([
    prisma.event.findMany({
      where: { deletedAt: null, imageUrl: { contains: '/event-images/' } },
      select: { imageUrl: true },
    }),
    prisma.$queryRaw<{ galleryUrls: string[] }[]>`
      SELECT "galleryUrls" FROM "Event"
      WHERE "deletedAt" IS NULL AND "galleryUrls"::text LIKE '%/event-images/%'
    `,
    prisma.imageAsset.findMany({
      where: {
        sourceUrl: { contains: '/event-images/' },
        OR: [{ events: { some: { deletedAt: null } } }, { localListings: { some: {} } }],
      },
      select: { sourceUrl: true },
    }),
    prisma.user.findMany({
      where: { image: { contains: '/event-images/' } },
      select: { image: true },
    }),
  ])
  for (const e of eventImages) add(e.imageUrl)
  for (const row of galleryRows) for (const url of row.galleryUrls ?? []) add(url)
  for (const a of assets) add(a.sourceUrl)
  for (const u of users) add(u.image)
  return hashes
}

export type OrphanPassResult = { listed: number; deleted: number; referenced: number; tooYoung: number; otherShape: number; capped: number }

/**
 * One orphan-reaping pass. Never throws on a bad listing — an incomplete
 * listing deletes nothing (see the module comment); deletion failures are
 * counted and logged, and the next pass retries what is still there.
 */
export async function runEventImageOrphanPass(now = new Date()): Promise<OrphanPassResult> {
  const prefix = storagePath('event-images/')
  const listing = await listObjects(prefix)
  if (!listing.complete) {
    console.log(`[event-image-orphans] listing incomplete (${listing.objects.length} objects seen); deleting nothing`)
    return { listed: listing.objects.length, deleted: 0, referenced: 0, tooYoung: 0, otherShape: 0, capped: 0 }
  }
  const referencedHashes = await referencedUploadHashes()
  const plan = planEventImageOrphans({ objects: listing.objects, referencedHashes, prefix, now })
  let deleted = 0
  for (const key of plan.deleteKeys) {
    try {
      await deleteFile(key)
      deleted++
    } catch (err) {
      console.error('[event-image-orphans] delete failed for', key, err instanceof Error ? err.message : err)
    }
  }
  console.log(`[event-image-orphans] listed ${listing.objects.length}: deleted ${deleted}, kept ${plan.referenced} referenced, ${plan.tooYoung} too young, ${plan.otherShape} other shapes, ${plan.capped} over the per-run cap`)
  return { listed: listing.objects.length, deleted, referenced: plan.referenced, tooYoung: plan.tooYoung, otherShape: plan.otherShape, capped: plan.capped }
}
