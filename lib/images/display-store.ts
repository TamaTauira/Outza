import crypto from 'crypto'
import { prisma } from '@/lib/prisma'
import { putObject, publicUrl, storagePath } from '@/lib/s3'
import { buildDisplayFromBuffer } from './display-build'
import { DISPLAY_VERSION, displayColumnPatch, displayManifestBound, parseDisplayManifest } from './display-spec'
import { storedPhotoIsLowQuality } from './listing-photo'
import { safeFetch } from '@/lib/safe-fetch'
import { bestSourceUrl } from './source-url'

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const MAX_BYTES = 20 * 1024 * 1024
const MAX_ATTEMPTS = 3

async function download(url: string): Promise<Buffer> {
  // SSRF guard (F-02): see pipeline.ts — same shared safeFetch, same scheme
  // policy (http and https, as before).
  const res = await safeFetch(url, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > MAX_BYTES) throw new Error('image too large')
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_BYTES) throw new Error('image too large')
  if (buf.length < 32) throw new Error('empty image')
  return buf
}

/**
 * Download the event's source image and store 480/960/1440 AVIF and WebP.
 * Ingest only resizes a pending row. The backfill passes force so an older row can be filled too.
 * The update never includes imageUrl.
 */
export async function prepareEventDisplay(eventId: string, opts: { force?: boolean; evenIfLocked?: boolean } = {}): Promise<'stored' | 'skipped' | 'failed'> {
  const ev = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, imageUrl: true, imageLocked: true, imageWidth: true, imageDisplay: true },
  })
  const manifest = parseDisplayManifest(ev?.imageDisplay)
  if (!ev?.imageUrl) return 'skipped'
  if (ev.imageLocked && !opts.evenIfLocked) return 'skipped'
  if (!opts.force && !manifest?.pending) return 'skipped'
  if (!opts.force && (manifest?.attempts ?? 0) >= MAX_ATTEMPTS) return 'skipped'
  if (ev.imageWidth && manifest?.base && manifest.widths?.length && !manifest.pending && !manifest.failed && displayManifestBound(manifest, ev.imageUrl)) return 'skipped'

  try {
    // Download and build from the best source the platform serves
    // (bestSourceUrl upgrades, e.g. a stored Moshtix x140x140 thumbnail to
    // the x600x600 ceiling). If the upgraded URL fails to download OR to
    // build, retry once from the stored URL, so an upgrade can never
    // leave a row worse off than it was.
    const upgraded = bestSourceUrl(ev.imageUrl)
    let bytes: Buffer
    let built: Awaited<ReturnType<typeof buildDisplayFromBuffer>>
    try {
      bytes = await download(upgraded ?? ev.imageUrl)
      built = await buildDisplayFromBuffer(bytes)
    } catch (err) {
      if (!upgraded || upgraded === ev.imageUrl) throw err
      bytes = await download(ev.imageUrl)
      built = await buildDisplayFromBuffer(bytes)
    }
    const hash = crypto.createHash('sha1').update(bytes).digest('hex')
    const folder = storagePath(`event-display/${hash}`)
    await Promise.all(built.files.flatMap((file) => [
      putObject(`${folder}/w${file.width}.avif`, file.avif, 'image/avif'),
      putObject(`${folder}/w${file.width}.webp`, file.webp, 'image/webp'),
    ]))
    const written = await prisma.event.updateMany({
      where: { id: eventId, imageUrl: ev.imageUrl },
      data: displayColumnPatch({
        width: built.width,
        height: built.height,
        color: built.color,
        blur: built.blur,
        display: {
          v: DISPLAY_VERSION,
          pending: false,
          hash,
          sourceUrl: ev.imageUrl.trim(),
          base: publicUrl(folder),
          widths: built.widths,
          attempts: (manifest?.attempts ?? 0) + 1,
          lowQuality: storedPhotoIsLowQuality(built.width, built.height),
        },
      }),
    })
    return written.count ? 'stored' : 'skipped'
  } catch (err) {
    const attempts = (manifest?.attempts ?? 0) + 1
    const giveUp = opts.force || attempts >= MAX_ATTEMPTS
    // Mark failed only while the row still has no stored width. A width is
    // written solely by the success patch above, so if another run stored
    // a derivative for this row while this run was working, the failure
    // must not overwrite it — the row is done, not failed.
    const marked = await prisma.event.updateMany({
      where: { id: eventId, imageUrl: ev.imageUrl, imageWidth: null },
      data: {
        imageDisplay: {
          v: DISPLAY_VERSION,
          pending: giveUp ? false : true,
          failed: giveUp,
          attempts,
        },
      },
    }).catch(() => null)
    console.error('[images] display resize failed', eventId, err instanceof Error ? err.message : err)
    return marked && marked.count === 0 ? 'skipped' : 'failed'
  }
}

/** Resize rows this deploy marked pending. Older rows have a null manifest and are not selected. */
export async function flushPendingDisplays(opts: { limit?: number; budgetMs?: number } = {}): Promise<number> {
  const limit = opts.limit ?? 8
  const deadline = Date.now() + (opts.budgetMs ?? 12_000)
  const rows = await prisma.event.findMany({
    where: { imageUrl: { not: null }, imageDisplay: { path: ['pending'], equals: true } },
    select: { id: true, imageDisplay: true },
    orderBy: { updatedAt: 'desc' },
    take: Math.max(limit, 1) * 2,
  })
  let done = 0
  for (const row of rows) {
    if (done >= limit || Date.now() > deadline) break
    const manifest = parseDisplayManifest(row.imageDisplay)
    if ((manifest?.attempts ?? 0) >= MAX_ATTEMPTS) continue
    const outcome = await prepareEventDisplay(row.id)
    if (outcome === 'stored') done += 1
  }
  return done
}
