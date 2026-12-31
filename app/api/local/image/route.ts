import { NextResponse } from 'next/server'
import { createHash } from 'crypto'
import sharp from 'sharp'
import { publicUrl, putObject, storagePath } from '@/lib/s3'
import { getSessionUser, unauthorized } from '@/lib/session'
import { prisma } from '@/lib/db'
import { queueLocalImage } from '@/lib/images/runner'
import { clientIpFromHeaders } from '@/lib/report-rate-limit'
import { takeAnonymousLocalImageUpload, takeLocalImageUpload } from '@/lib/local-image-upload'
import { consumeGuestUploadToken, peekGuestUploadToken } from '@/lib/guest-upload-token'

export const dynamic = 'force-dynamic'

const MAX_BYTES = 8 * 1024 * 1024
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif']

/**
 * POST multipart `image`: the lister's own photo or flyer. Re-encoded to near-lossless WebP (max 2400px, EXIF/GPS stripped)
 * so it can act as the pipeline's original, stored publicly under local-images/<sha1>.webp. Display variants are made
 * by the shared image pipeline once the listing is saved. Returns { cloud_storage_path, url }.
 *
 * Who may upload (RT-C26 — this route used to take uploads from anyone,
 * minting permanent public objects with no account, no limit and no
 * record): a signed-in lister, rate-limited per account like the promoter
 * sibling; or a guest holding the single-use token their just-created
 * listing issued (lib/guest-upload-token) — the guest forms pick the photo
 * before any account exists, so their upload rides on the listing instead,
 * and this route attaches the object straight to that listing. Everyone
 * else gets a 401. Every accepted upload writes a [local-image-upload]
 * log record; before this change an abuse run was visible only as a
 * storage bill.
 */
export async function POST(req: Request) {
  const me = await getSessionUser().catch(() => null)
  try {
    const form = await req.formData().catch(() => null)
    const listingId = typeof form?.get('listingId') === 'string' ? (form.get('listingId') as string) : ''
    const uploadToken = typeof form?.get('uploadToken') === 'string' ? (form.get('uploadToken') as string) : ''
    // The authorisation decision comes before any file handling: an
    // anonymous caller with no listing token is refused outright.
    let guest: { kind: 'local' | 'community' } | null = null
    if (!me) {
      if (!listingId || !uploadToken) return unauthorized()
      guest = await peekGuestUploadToken(uploadToken, listingId)
      if (!guest) return unauthorized()
    }
    const file = form?.get('image')
    if (!file || typeof file === 'string') return NextResponse.json({ error: 'Choose an image.' }, { status: 400 })
    if (!TYPES.includes(file.type)) return NextResponse.json({ error: 'Upload a JPG, PNG, WebP or HEIC image.' }, { status: 400 })
    if (file.size > MAX_BYTES) return NextResponse.json({ error: 'That image is over 8 MB. Choose a smaller one.' }, { status: 400 })
    // The rate limit is taken here — after the cheap rejections above, so
    // a wrong file type or an oversize file never burns quota, and before
    // the sharp decode below, whose cost is what the limit exists to cap
    // (the promoter sibling's ordering).
    if (me) {
      const rate = await takeLocalImageUpload(me.id)
      if (!rate.allowed) {
        return NextResponse.json(
          { error: rate.limitedBy === 'day' ? 'You’ve hit the daily upload limit. Try again tomorrow.' : 'You’ve uploaded a lot of images in a short stretch. Give it a bit, then try again.' },
          { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } },
        )
      }
    } else {
      const ip = clientIpFromHeaders((name) => req.headers.get(name))
      if (ip) {
        const rate = await takeAnonymousLocalImageUpload(ip)
        if (!rate.allowed) {
          return NextResponse.json(
            { error: 'You’ve uploaded a lot of images in a short stretch. Give it a bit, then try again.' },
            { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } },
          )
        }
      }
    }
    const input = Buffer.from(await file.arrayBuffer())
    const out = await sharp(input).rotate().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 92 }).toBuffer()
      .catch(() => null)
    if (!out) return NextResponse.json({ error: 'We couldn’t read that image. Try a JPG or PNG.' }, { status: 400 })
    if (guest) {
      // Spend the token only once the image is known good; the atomic
      // consume is also the replay guard — a second upload against the
      // same token, however it raced the first, is refused here.
      const spent = await consumeGuestUploadToken(uploadToken, listingId)
      if (!spent) return unauthorized()
    }
    const path = storagePath(`local-images/${createHash('sha1').update(out).digest('hex')}.webp`)
    await putObject(path, out, 'image/webp')
    if (guest) {
      if (guest.kind === 'local') {
        await prisma.localListing.update({ where: { id: listingId }, data: { imagePath: path } })
        queueLocalImage(listingId)
      } else {
        await prisma.event.update({ where: { id: listingId }, data: { imageUrl: publicUrl(path) } })
      }
    }
    console.info('[local-image-upload]', JSON.stringify({ userId: me?.id ?? null, guestKind: guest?.kind ?? null, listingId: guest ? listingId : null, at: new Date().toISOString(), path }))
    return NextResponse.json({ cloud_storage_path: path, url: publicUrl(path) })
  } catch (err: any) {
    console.error('Local image upload failed:', err?.message)
    return NextResponse.json({ error: 'Image upload failed. Try again.' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
