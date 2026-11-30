import { prisma } from '@/lib/prisma'
import { deleteFile, listObjects, storagePath } from '@/lib/s3'
import { sourceOverBudget } from '@/lib/source-budget'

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
 *   under event-images/ named <sha1 of its bytes>.webp. The listing is
 *   taken with a '/' delimiter, so the image pipeline's own store under
 *   event-images/<contentHash>/… never even appears as objects — and
 *   the planner's anchored name check would refuse those keys anyway.
 *   Processed originals and variants cannot be touched.
 * - A candidate is deleted only when NOTHING references its content
 *   hash: no live event's imageUrl or gallery, no local listing still
 *   in date whose source picture it is (the board import copies event
 *   images into LocalListing.sourceImageUrl), no image asset still
 *   linked to a live event or listing (by sourceUrl, or by contentHash
 *   — the pipeline's hash of the bytes it fetched, which for an upload
 *   is the upload's own name), and no account avatar. References are
 *   matched by the hash in the file name, not by full URL, so a storage
 *   base-URL change since upload cannot unprotect a live image.
 * - References are gathered TWICE: once to plan, and again immediately
 *   before deleting. A reference created while the pass runs — an event
 *   saved mid-pass pointing at an older upload — lands in the second
 *   gathering and protects its image. The accepted residual is a
 *   reference created during the delete loop itself (bounded by the
 *   delete deadline below): it would take a ≥7-day-old, currently
 *   unreferenced upload acquiring a reference inside that ≤45-second
 *   window, and the next pass cannot restore a file already gone.
 * - Age is the second lock: nothing younger than
 *   EVENT_IMAGE_ORPHAN_MIN_AGE_MS (7 days) is deleted, however
 *   unreferenced — an edit form holds the returned URL in the browser
 *   until save, and a week is far beyond any form session, retry loop
 *   or clock disagreement between the bucket and this process.
 * - The pass deletes nothing when the bucket listing is incomplete
 *   (truncated at the page cap): a partial listing would make live
 *   images look orphaned. Deletions per run are capped, oldest first,
 *   so a first run against a large backlog drains gradually.
 * - The pass cooperates with finalize's budget: it checks
 *   sourceOverBudget() before deleting and throughout the delete loop,
 *   and stops at its own earlier deadline, so a timed-out budget never
 *   leaves it deleting unattended underneath a finished invocation.
 *
 * One accepted trade-off, stated plainly: soft-deleted events do not
 * protect their uploads. An event soft-deleted, reaped after 7 days and
 * later restored comes back without its uploaded photo (the public
 * image component falls back to holding art). Deleting the upload file
 * never breaks a PROCESSED event image: the pipeline keeps its own
 * original and variants under its folder.
 *
 * The planner and the hash extractors are pure and unit-tested; the
 * pass is the only effectful part.
 */

export const EVENT_IMAGE_ORPHAN_BUDGET_MS = 60_000
export const EVENT_IMAGE_ORPHAN_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const EVENT_IMAGE_ORPHAN_MAX_DELETIONS = 200
/** Deletes stop this long after the pass starts, inside the budget above. */
export const EVENT_IMAGE_ORPHAN_DELETE_DEADLINE_MS = 45_000

const UPLOAD_NAME = /^([0-9a-f]{40})\.webp$/
const UPLOAD_IN_TEXT = /\/event-images\/([0-9a-f]{40})\.webp/g

/** The content hash an uploaded-image URL points at, or null when the URL is not one. */
export function uploadHashFromUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const at = url.indexOf('/event-images/')
  if (at < 0) return null
  const tail = url.slice(at + '/event-images/'.length).split(/[?#]/)[0]
  const m = UPLOAD_NAME.exec(tail)
  return m ? m[1] : null
}

/**
 * Every upload hash mentioned anywhere in a blob of text — a stored
 * gallery array read as text, a JSON manifest, a page of URLs. Used for
 * the gallery, whose raw text form the pass reads directly rather than
 * trusting the driver to decode a Postgres array into a JS array.
 * Folder URLs (…/<hash>/original.webp) never match: the name must end
 * the path segment, exactly as in uploadHashFromUrl.
 */
export function uploadHashesFromText(text: string | null | undefined): string[] {
  if (!text) return []
  const found = new Set<string>()
  for (const m of text.matchAll(UPLOAD_IN_TEXT)) found.add(m[1])
  return [...found]
}

/** The content hash of a bucket key under the upload prefix, or null when it is not an upload file. */
export function uploadHashFromKey(key: string, prefix: string): string | null {
  if (!key.startsWith(prefix)) return null
  const m = UPLOAD_NAME.exec(key.slice(prefix.length))
  return m ? m[1] : null
}

export type StoredUploadObject = { key: string; lastModified: Date }

export type OrphanPlan = {
  /** Bucket keys to delete, oldest first, capped at maxDeletions. */
  deleteKeys: string[]
  referenced: number
  tooYoung: number
  /** Keys under the prefix that are not the upload shape (anything else that ever lands there). */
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
    const hash = uploadHashFromKey(obj.key, opts.prefix)
    if (!hash) { otherShape++; continue }
    if (opts.referencedHashes.has(hash)) { referenced++; continue }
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

/**
 * Every content hash a live row still points at. See the module comment
 * for the sources. `candidateHashes` scopes the asset contentHash lookup
 * (the one source that is not itself URL-shaped).
 */
async function referencedUploadHashes(candidateHashes: ReadonlySet<string>, now: Date): Promise<Set<string>> {
  // A local listing that displays — or is queued to display — its
  // picture: not rejected or removed, not a duplicate (the primary
  // carries its own reference), and still in date. Mirrors the
  // live-listing shape lib/local-import.ts uses, widened to PENDING: a
  // listing in the moderation queue can be approved at any moment while
  // it is in date, and its picture must survive until then. Anything
  // outside this shape never displays, so it must not pin an upload
  // forever.
  const liveListing = { status: { in: ['PENDING', 'APPROVED'] }, duplicateOfId: null, expiresAt: { gte: now } }
  const hashes = new Set<string>()
  const add = (url: string | null | undefined) => {
    const h = uploadHashFromUrl(url)
    if (h) hashes.add(h)
  }
  const [eventImages, galleryRows, assets, assetHashes, users, listings] = await Promise.all([
    prisma.event.findMany({
      where: { deletedAt: null, imageUrl: { contains: '/event-images/' } },
      select: { imageUrl: true },
    }),
    // Read as text on purpose: the extraction below works on the array's
    // text form, so the pass never depends on how the driver decodes a
    // Postgres array in a raw query.
    prisma.$queryRaw<{ galleryText: string }[]>`
      SELECT "galleryUrls"::text AS "galleryText" FROM "Event"
      WHERE "deletedAt" IS NULL
        AND COALESCE(array_length("galleryUrls", 1), 0) > 0
        AND "galleryUrls"::text LIKE '%/event-images/%'
    `,
    prisma.imageAsset.findMany({
      where: {
        sourceUrl: { contains: '/event-images/' },
        OR: [{ events: { some: { deletedAt: null } } }, { localListings: { some: liveListing } }],
      },
      select: { sourceUrl: true },
    }),
    candidateHashes.size
      ? prisma.imageAsset.findMany({
          where: {
            contentHash: { in: [...candidateHashes] },
            OR: [{ events: { some: { deletedAt: null } } }, { localListings: { some: liveListing } }],
          },
          select: { contentHash: true },
        })
      : Promise.resolve([] as { contentHash: string | null }[]),
    prisma.user.findMany({
      where: { image: { contains: '/event-images/' } },
      select: { image: true },
    }),
    prisma.localListing.findMany({
      where: { sourceImageUrl: { contains: '/event-images/' }, ...liveListing },
      select: { sourceImageUrl: true },
    }),
  ])
  for (const e of eventImages) add(e.imageUrl)
  for (const row of galleryRows) for (const h of uploadHashesFromText(row.galleryText)) hashes.add(h)
  for (const a of assets) add(a.sourceUrl)
  for (const a of assetHashes) if (a.contentHash) hashes.add(a.contentHash)
  for (const u of users) add(u.image)
  for (const l of listings) add(l.sourceImageUrl)
  return hashes
}

export type OrphanPassResult = { listed: number; deleted: number; referenced: number; tooYoung: number; otherShape: number; capped: number }

/**
 * One orphan-reaping pass. Contract: a failure while listing or gathering
 * references throws BEFORE anything is deleted (the finalize budget
 * wrapper records it as a post-step error and the cycle survives); a
 * listing that completes but is truncated returns normally and deletes
 * nothing; individual delete failures are counted and logged, and the
 * next pass retries whatever is still there.
 */
export async function runEventImageOrphanPass(now = new Date()): Promise<OrphanPassResult> {
  const startedAt = Date.now()
  const prefix = storagePath('event-images/')
  // Delimiter '/': only top-level keys come back as objects. The pipeline's
  // folders collapse into common prefixes, so the page cap counts uploads,
  // not the pipeline's (far more numerous) folder objects.
  const listing = await listObjects(prefix, { maxPages: 50, delimiter: '/' })
  if (!listing.complete) {
    console.log(`[event-image-orphans] listing incomplete (${listing.objects.length} objects seen); deleting nothing`)
    return { listed: listing.objects.length, deleted: 0, referenced: 0, tooYoung: 0, otherShape: 0, capped: 0 }
  }
  const candidateHashes = new Set<string>()
  for (const obj of listing.objects) {
    const h = uploadHashFromKey(obj.key, prefix)
    if (h) candidateHashes.add(h)
  }
  const referencedHashes = await referencedUploadHashes(candidateHashes, now)
  if (sourceOverBudget()) {
    console.log('[event-image-orphans] budget reached during reference gathering; deleting nothing this pass')
    return { listed: listing.objects.length, deleted: 0, referenced: 0, tooYoung: 0, otherShape: 0, capped: 0 }
  }
  const plan = planEventImageOrphans({ objects: listing.objects, referencedHashes, prefix, now })
  let deleteKeys = plan.deleteKeys
  if (deleteKeys.length && sourceOverBudget()) {
    console.log('[event-image-orphans] budget reached before deletes; deleting nothing this pass')
    deleteKeys = []
  } else if (deleteKeys.length) {
    // Fresh eyes immediately before deleting: a reference created while
    // this pass was gathering (an event saved with an older upload, a
    // listing imported) protects its image after all. The filter fails
    // closed — a key whose hash cannot be read back is kept, never
    // deleted on a guess.
    const fresh = await referencedUploadHashes(candidateHashes, now)
    deleteKeys = deleteKeys.filter((key) => {
      const h = uploadHashFromKey(key, prefix)
      return !!h && !fresh.has(h)
    })
  }
  let deleted = 0
  let stoppedEarly = false
  for (const key of deleteKeys) {
    if (sourceOverBudget() || Date.now() - startedAt > EVENT_IMAGE_ORPHAN_DELETE_DEADLINE_MS) { stoppedEarly = true; break }
    try {
      await deleteFile(key)
      deleted++
    } catch (err) {
      console.error('[event-image-orphans] delete failed for', key, err instanceof Error ? err.message : err)
    }
  }
  console.log(`[event-image-orphans] listed ${listing.objects.length}: deleted ${deleted}, kept ${plan.referenced} referenced, ${plan.tooYoung} too young, ${plan.otherShape} other shapes, ${plan.capped} over the per-run cap${stoppedEarly ? ', delete loop stopped at the budget/deadline' : ''}`)
  return { listed: listing.objects.length, deleted, referenced: plan.referenced, tooYoung: plan.tooYoung, otherShape: plan.otherShape, capped: plan.capped }
}
