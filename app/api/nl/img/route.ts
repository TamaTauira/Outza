import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { displayMasterUrl, eventPictureFrom } from '@/lib/images/display-spec'
import { assertPublicImageUrl, categoryFillJpeg, renderEmailImageWithMeta, sourceForEmail, type EmailKind } from '@/lib/newsletter/images'
import { nlImgQuery, parseSchema } from '@/lib/api-schemas'
import { hasStoredImage, publicImageAllowed, redactCommunityPublic } from '@/lib/community-shared'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

async function placeholder(category: string, kind: EmailKind, inputWidth = 0, refusal = false) {
  const diag = { 'x-nl-img-served': 'placeholder', 'x-nl-img-input-width': String(inputWidth) }
  const rendered = await categoryFillJpeg(category || 'Event', kind)
  if (!rendered) return new NextResponse(null, { status: 404, headers: { 'x-robots-tag': 'noindex', 'cache-control': 'private, no-store', ...diag } })
  return new NextResponse(new Uint8Array(rendered.body), {
    headers: {
      'content-type': rendered.contentType,
      // A placeholder is a transient state (no usable input yet), not a
      // render: cache it briefly so a fixed source is picked up within
      // minutes instead of sticking for a day. A refusal (the row is
      // not public, or its picture is redacted) is never publicly
      // cached: the same URL must answer the real picture the moment
      // the listing becomes public, and no shared cache may hold the
      // refusal against it.
      'cache-control': refusal ? 'private, no-store' : 'public, max-age=300, s-maxage=300, stale-while-revalidate=60',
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
  if (!/^[\w-]{8,40}$/.test(id)) return placeholder('Event', kind, 0, true)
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
      return placeholder('Event', kind, 0, true)
    }
    const opened = redactCommunityPublic(event)
    const need = kind === 'thumb' ? 960 : 1200
    const picture = eventPictureFrom(opened)
    const masterWidth = picture ? picture.widths[picture.widths.length - 1] : 0
    const displayUrl = picture ? assertPublicImageUrl(displayMasterUrl(picture, 'webp')) : null
    const sourceUrl = assertPublicImageUrl(sourceForEmail(opened))
    const rawUrl = hasStoredImage(opened.imageUrl) ? assertPublicImageUrl(opened.imageUrl!.trim()) : null

    const attempts: { url: string; served: 'display' | 'source' }[] = []
    const push = (url: string | null, served: 'display' | 'source') => {
      if (url && !attempts.some((a) => a.url === url)) attempts.push({ url, served })
    }
    if (displayUrl && masterWidth >= need) {
      push(displayUrl, 'display')
      push(sourceUrl, 'source')
    } else {
      push(sourceUrl, 'source')
      push(displayUrl, 'display')
    }
    push(rawUrl, 'source')
    if (!attempts.length) return placeholder(event.category, kind, event.imageWidth ?? 0)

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
          // Recall bound: a picture pulled after serving may live
          // in a shared/browser cache for max-age (3600s) plus the
          // stale-while-revalidate window (300s) — 65 minutes at
          // most, balanced against email clients re-fetching art
          // on every open for the life of the message.
          'cache-control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=300',
          'x-robots-tag': 'noindex',
          'x-nl-img-served': attempt.served,
          'x-nl-img-input-width': String(rendered.inputWidth),
        },
      })
    }
    return placeholder(event.category, kind, inputWidth)
  } catch (err) {
    console.error('[nl/img]', err instanceof Error ? err.message : err)
    return placeholder('Event', kind, 0, true)
  }
}
