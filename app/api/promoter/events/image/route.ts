import { NextResponse } from 'next/server'
import { createHash } from 'crypto'
import sharp from 'sharp'
import { publicUrl, putObject, storagePath } from '@/lib/s3'
import { getSessionUser, unauthorized, forbidden, isPromoter } from '@/lib/session'
import { ageDeclarationGate } from '@/lib/account-flow'
import { takeEventImageUpload } from '@/lib/upload-rate-limit'

export const dynamic = 'force-dynamic'

const MAX_BYTES = 8 * 1024 * 1024
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif']

/**
 * POST multipart `image`: the promoter's own event photo or flyer. Same pipeline as the Local
 * listing upload (app/api/local/image): re-encoded to near-lossless WebP (max 2400px, EXIF/GPS
 * stripped) and stored publicly under event-images/<sha1>.webp. Returns { cloud_storage_path, url };
 * the form keeps the returned url as the event's image link. Uploads are rate-limited per account
 * (lib/upload-rate-limit), and an upload no saved event ever references is reaped by the finalize
 * sweep once it is a week old (lib/event-image-orphans).
 */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  try {
    const form = await req.formData().catch(() => null)
    const file = form?.get('image')
    if (!file || typeof file === 'string') return NextResponse.json({ error: 'Choose an image.' }, { status: 400 })
    if (!TYPES.includes(file.type)) return NextResponse.json({ error: 'Upload a JPG, PNG, WebP or HEIC image.' }, { status: 400 })
    if (file.size > MAX_BYTES) return NextResponse.json({ error: 'That image is over 8 MB. Choose a smaller one.' }, { status: 400 })
    // The rate limit is taken here — after the cheap rejections above, so
    // a wrong file type or an oversize file never burns quota, and before
    // the sharp decode below, whose cost is what the limit exists to cap.
    const rate = await takeEventImageUpload(me.id)
    if (!rate.allowed) {
      return NextResponse.json(
        { error: rate.limitedBy === 'day' ? 'You’ve hit the daily upload limit. Try again tomorrow.' : 'You’ve uploaded a lot of images in a short stretch. Give it a bit, then try again.' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } },
      )
    }
    const input = Buffer.from(await file.arrayBuffer())
    const out = await sharp(input).rotate().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 92 }).toBuffer()
      .catch(() => null)
    if (!out) return NextResponse.json({ error: 'We couldn’t read that image. Try a JPG or PNG.' }, { status: 400 })
    const path = storagePath(`event-images/${createHash('sha1').update(out).digest('hex')}.webp`)
    await putObject(path, out, 'image/webp')
    return NextResponse.json({ cloud_storage_path: path, url: publicUrl(path) })
  } catch (err: any) {
    console.error('Event image upload failed:', err?.message)
    return NextResponse.json({ error: 'Image upload failed. Try again.' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
