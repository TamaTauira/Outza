import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { displayMasterUrl, eventPictureFrom } from '@/lib/images/display-spec'
import { assertPublicImageUrl, categoryFillJpeg, renderEmailImageWithMeta, sourceForEmail, type EmailKind } from '@/lib/newsletter/images'
import { nlImgQuery, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

async function placeholder(category: string, kind: EmailKind, inputWidth = 0) {
  const diag = { 'x-nl-img-served': 'placeholder', 'x-nl-img-input-width': String(inputWidth) }
  const rendered = await categoryFillJpeg(category || 'Event', kind)
  if (!rendered) return new NextResponse(null, { status: 404, headers: { 'x-robots-tag': 'noindex', ...diag } })
  return new NextResponse(new Uint8Array(rendered.body), {
    headers: {
      'content-type': rendered.contentType,
      // A placeholder is a transient state (no usable input yet), not a
      // render: cache it briefly so a fixed source is picked up within
      // minutes instead of sticking for a day.
      'cache-control': 'public, max-age=300',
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
  if (!/^[\w-]{8,40}$/.test(id)) return placeholder('Event', kind)
  try {
    const event = await prisma.event.findUnique({
      where: { id },
      select: {
        id: true,
        category: true,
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
    const need = kind === 'thumb' ? 960 : 1200
    const picture = event ? eventPictureFrom(event) : null
    const masterWidth = picture ? picture.widths[picture.widths.length - 1] : 0
    const displayUrl = picture ? assertPublicImageUrl(displayMasterUrl(picture, 'webp')) : null
    const sourceUrl = event ? assertPublicImageUrl(sourceForEmail(event)) : null
    const rawUrl = event?.imageUrl ? assertPublicImageUrl(event.imageUrl) : null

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
    if (!attempts.length) return placeholder(event?.category ?? 'Event', kind, event?.imageWidth ?? 0)

    let inputWidth = event?.imageWidth ?? 0
    for (const attempt of attempts) {
      const rendered = await renderEmailImageWithMeta(attempt.url, kind, event?.imageColor)
      if (!rendered) continue
      if (rendered.inputWidth > inputWidth) inputWidth = rendered.inputWidth
      // body is null when the byte-level gate refused this input (long
      // edge under 300px): try the next input rather than upscale it.
      if (!rendered.body) continue
      return new NextResponse(new Uint8Array(rendered.body), {
        headers: {
          'content-type': rendered.contentType,
          'cache-control': 'public, max-age=86400',
          'x-robots-tag': 'noindex',
          'x-nl-img-served': attempt.served,
          'x-nl-img-input-width': String(rendered.inputWidth),
        },
      })
    }
    return placeholder(event?.category ?? 'Event', kind, inputWidth)
  } catch (err) {
    console.error('[nl/img]', err instanceof Error ? err.message : err)
    return placeholder('Event', kind)
  }
}
