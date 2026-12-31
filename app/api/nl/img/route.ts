import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { displayMasterUrl, eventPictureFrom, parseDisplayManifest } from '@/lib/images/display-spec'
import { assertPublicImageUrl, categoryFillJpeg, renderEmailImageWithMeta, sourceForEmail, type EmailKind } from '@/lib/newsletter/images'
import { nlImgQuery, parseSchema } from '@/lib/api-schemas'
import { hasStoredImage, publicImageAllowed, redactCommunityPublic } from '@/lib/community-shared'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * One observable placeholder shape for every non-serving answer
 * (RED #788 M2): refusal (non-public/redacted), imageless,
 * render-failed, invalid id and error are indistinguishable —
 * same generic art, same private/no-store cache, same constant
 * diagnostics. No category, input-width or cache oracle.
 * Timing is declared, not hidden (RED #789 M-B): a served
 * picture fetches/renders its source and a placeholder renders
 * generic art, so response time can differ; the placeholder
 * carries a small floor (below) to blunt the cheapest
 * distinction, and no claim of timing indistinguishability is
 * made. Cache headers are a bound for compliant caches only —
 * a mail client or proxy that ignores them can hold a served
 * picture longer; there is no recall guarantee.
 */
const PLACEHOLDER_FLOOR_MS = 120
async function placeholder(kind: EmailKind) {
  const started = Date.now()
  const diag = { 'x-nl-img-served': 'placeholder', 'x-nl-img-input-width': '0' }
  const rendered = await categoryFillJpeg('Event', kind)
  const wait = PLACEHOLDER_FLOOR_MS - (Date.now() - started)
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  if (!rendered) return new NextResponse(null, { status: 404, headers: { 'x-robots-tag': 'noindex', 'cache-control': 'private, no-store', ...diag } })
  return new NextResponse(new Uint8Array(rendered.body), {
    headers: {
      'content-type': rendered.contentType,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex',
      ...diag,
    },
  })
}

/** Public JPEG for digest emails; k=og renders the same pipeline at the 1200×630 share-image size for event pages. Gmail fetches this with no cookies. Missing art is a category block, never the mascot. */
export async function GET(req: NextRequest) {
  const parsedQuery = parseSchema(nlImgQuery, { e: req.nextUrl.searchParams.get('e'), k: req.nextUrl.searchParams.get('k') })
  const k = parsedQuery.ok ? parsedQuery.data.k : null
  const kind: EmailKind = k === 'hero' ? 'hero' : k === 'og' ? 'og' : 'thumb'
  const id = parsedQuery.ok ? parsedQuery.data.e ?? '' : ''
  if (!/^[\w-]{8,40}$/.test(id)) return placeholder(kind)
  try {
    const event = await prisma.event.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        category: true,
        deletedAt: true,
        approvalState: true,
        status: true,
        duplicateOfId: true,
        hidden: true,
        moderationStatus: true,
        communityKey: true,
        locationVisibility: true,
        childrenInImage: true,
        imageKidSafe: true,
        communityFlags: true,
        venueName: true,
        venueAddress: true,
        suburb: true,
        latitude: true,
        longitude: true,
        description: true,
        imageUrl: true,
        imageColor: true,
        imageWidth: true,
        imageHeight: true,
        imageDisplay: true,
        imageAsset: { select: { sourceUrl: true, status: true } },
      },
    })
    // Input selection by frame need. The web derivative master is an
    // honest input only when its largest width meets the frame (hero/og
    // 1200, thumb 960); below that, the upgraded source is the better
    // input and the derivative drops to a fallback, ahead of the raw
    // stored URL (the pre-upgrade form, in case the upgrade 404s).
    // The public gate, exactly as every other public surface judges
    // it: a deleted, hidden, in-review, unapproved or held-back row,
    // and a community picture the redaction withholds (children /
    // school), answer the same category placeholder an imageless
    // listing gets — never the picture bytes, and never through the
    // asset/display derivatives an asset-only row still carries.
    if (!event || !publicImageAllowed(event)) {
      // Generic placeholder on refusal: the stored category of a
      // non-public row is not this door's to disclose (no oracle
      // distinguishing a held row's category from a missing id).
      return placeholder(kind)
    }
    const opened = redactCommunityPublic(event)
    const need = kind === 'thumb' ? 960 : 1200
    const picture = eventPictureFrom(opened)
    // Display binding (RED #789 M-B): the derivative serves
    // FIRST only when its manifest sourceUrl verifies against
    // the row's current imageUrl. An unbound (legacy) or
    // mismatched manifest never leads — source/raw lead and the
    // derivative is a last fallback only when unbound; a
    // mismatched manifest does not serve at all.
    const manifest = parseDisplayManifest(opened.imageDisplay)
    const displayBound = !!manifest?.sourceUrl && manifest.sourceUrl === (opened.imageUrl ?? '').trim()
    const displayMismatched = !!manifest?.sourceUrl && !displayBound
    const masterWidth = picture ? picture.widths[picture.widths.length - 1] : 0
    const displayUrl = picture && !displayMismatched ? assertPublicImageUrl(displayMasterUrl(picture, 'webp')) : null
    const sourceUrl = assertPublicImageUrl(sourceForEmail(opened))
    const rawUrl = hasStoredImage(opened.imageUrl) ? assertPublicImageUrl(opened.imageUrl!.trim()) : null

    const attempts: { url: string; served: 'display' | 'source' }[] = []
    const push = (url: string | null, served: 'display' | 'source') => {
      if (url && !attempts.some((a) => a.url === url)) attempts.push({ url, served })
    }
    if (displayUrl && displayBound && masterWidth >= need) {
      push(displayUrl, 'display')
      push(sourceUrl, 'source')
      push(rawUrl, 'source')
    } else {
      push(sourceUrl, 'source')
      push(rawUrl, 'source')
      push(displayUrl, 'display')
    }
    if (!attempts.length) return placeholder(kind)

    let inputWidth = event.imageWidth ?? 0
    for (const attempt of attempts) {
      const rendered = await renderEmailImageWithMeta(attempt.url, kind, event.imageColor)
      if (!rendered) continue
      if (rendered.inputWidth > inputWidth) inputWidth = rendered.inputWidth
      // body is null when the byte-level gate refused this input (long
      // edge under 300px): try the next input rather than upscale it.
      if (!rendered.body) continue
      return new NextResponse(new Uint8Array(rendered.body), {
        headers: {
          'content-type': rendered.contentType,
          // Compliant-cache bound only (RED #789 M-B): max-age
          // 3600s + SWR 300s for caches that honour them; mail
          // clients/proxies may hold longer. No recall guarantee.
          'cache-control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=300',
          'x-robots-tag': 'noindex',
          'x-nl-img-served': attempt.served,
          'x-nl-img-input-width': String(rendered.inputWidth),
        },
      })
    }
    return placeholder(kind)
  } catch (err) {
    console.error('[nl/img]', err instanceof Error ? err.message : err)
    return placeholder(kind)
  }
}
