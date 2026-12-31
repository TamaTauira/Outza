import { CANONICAL_SITE_URL } from '@/lib/site-url'
import { BRAND_MASCOT_EMAIL } from '@/lib/brand'
import { categoryColor, categoryInk } from '@/lib/categories'
import { loadSharp } from '@/lib/images/pipeline'
import { bestSourceUrl } from '@/lib/images/source-url'
import { BROWSER_UA } from '@/lib/event-store'
import { placeholderAbsolute, type PlaceholderSlot } from '@/lib/placeholders'
import { parseDisplayManifest } from '@/lib/images/display-spec'
import { storedPhotoIsLowQuality } from '@/lib/images/listing-photo'
import { safeFetch } from '@/lib/safe-fetch'

/**
 * Email images are absolute https URLs on the canonical host.
 * Source photos are rendered to JPEG (16:9 hero, 4:3 thumb), never cropped:
 * the poster sits whole and centred on the frame and the leftover gap is
 * filled by the site's edge melt, baked into the pixels server-side (email
 * clients cannot run the site's CSS melt) — the poster's own edge strips
 * mirrored outward, blurred harder with distance, fading toward the edge
 * colour at the frame edge.
 * A listing with no photo uses its genre placeholder at that same frame.
 * Nothing is inlined as a data URI.
 */
export const EMAIL_SIZES = { hero: { w: 1200, h: 675 }, thumb: { w: 960, h: 720 }, og: { w: 1200, h: 630 } } as const
export const EMAIL_IMAGE_FILL = '#141414'
export type EmailKind = keyof typeof EMAIL_SIZES

/** Mascot PNG on the canonical host. One sign-off in the digest, never an event thumbnail. A listing with no photo uses genre placeholder art instead. */
export const MASCOT_EMAIL_URL = `${CANONICAL_SITE_URL}${BRAND_MASCOT_EMAIL}`

export interface ImgSource { id?: string; category?: string | null; subTags?: string[] | null; imageUrl: string | null; imageWidth?: number | null; imageDisplay?: unknown; updatedAt?: Date | string | null; imageAsset?: { id?: string; originalPath?: string | null; sourceUrl: string; isPublic?: boolean; status: string } | null }

/**
 * Version token for the email image URL. It leads with a render version,
 * bumped whenever the serving pipeline changes what a URL returns (the
 * Moshtix x600 upgrade changed the route's input without touching any
 * stored field, so a stored-field token alone would have kept serving
 * the cached blurry render). Then the derivative manifest hash when one
 * is stored, else the stored source width, else the row's update stamp.
 * A changed token produces a changed URL, so a corrected image busts the
 * CDN and email-proxy caches on the next send.
 */
const EMAIL_IMAGE_RENDER_VERSION = 'r3'

export function emailImageVersion(ev: ImgSource): string {
  const manifest = parseDisplayManifest(ev.imageDisplay)
  if (manifest?.hash) return `${EMAIL_IMAGE_RENDER_VERSION}.${manifest.hash}`
  if (typeof ev.imageWidth === 'number' && ev.imageWidth > 0) return `${EMAIL_IMAGE_RENDER_VERSION}.w${ev.imageWidth}`
  if (ev.updatedAt) {
    const ts = new Date(ev.updatedAt).getTime()
    if (Number.isFinite(ts) && ts > 0) return `${EMAIL_IMAGE_RENDER_VERSION}.u${ts}`
  }
  return EMAIL_IMAGE_RENDER_VERSION
}

/** Absolute https URL. Source art is resized to JPEG; a missing picture uses the genre placeholder. */
export function emailImageSrc(ev: ImgSource, kind: EmailKind): string {
  // Asset-only is imageless: a derivative without a stored imageUrl
  // is the redacted/absent picture, so the mail carries the genre
  // placeholder and never even points at the image door for it.
  // Whitespace-only imageUrl is absent too.
  if (ev.id && ev.imageUrl?.trim()) {
    const q = new URLSearchParams({ e: ev.id, k: kind })
    const v = emailImageVersion(ev)
    if (v) q.set('v', v)
    return `${CANONICAL_SITE_URL}/api/nl/img?${q}`
  }
  const slot: PlaceholderSlot = kind === 'thumb' ? 'card' : 'hero'
  return placeholderAbsolute(ev.category, slot, CANONICAL_SITE_URL, ev.subTags)
}

export function sourceForEmail(ev: ImgSource): string | null {
  if (!ev.imageUrl?.trim()) return null
  const asset = ev.imageAsset
  if (asset?.status === 'FAILED') return bestSourceUrl(ev.imageUrl.trim())
  // Derivative binding (RED #788 M2): the asset's source only
  // serves when it is bound to the row's current imageUrl — a
  // stale asset from a replaced picture never resurrects it.
  const bound = asset?.sourceUrl && (asset.sourceUrl === ev.imageUrl.trim()
    || bestSourceUrl(asset.sourceUrl) === bestSourceUrl(ev.imageUrl.trim()))
  return bestSourceUrl(bound ? asset!.sourceUrl! : ev.imageUrl.trim())
}

/** https image URL that is safe to fetch server-side. Rejects SVG, data URIs, and private hosts. */
export function assertPublicImageUrl(raw: string | null | undefined): string | null {
  if (!raw || raw.startsWith('data:')) return null
  let u: URL
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'https:' || u.username || u.password) return null
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost') || host === 'metadata.google.internal' || host === '::1') return null
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (ip) {
    const a = Number(ip[1])
    const b = Number(ip[2])
    if (a === 10 || a === 127 || a === 0 || a >= 224) return null
    if (a === 169 && b === 254) return null
    if (a === 172 && b >= 16 && b <= 31) return null
    if (a === 192 && b === 168) return null
    if (a === 100 && b >= 64 && b <= 127) return null
  }
  if (u.pathname.toLowerCase().endsWith('.svg')) return null
  return u.toString()
}

async function fetchBytes(url: string) {
  if (!assertPublicImageUrl(url)) throw new Error('blocked image url')
  // SSRF guard (F-03): assertPublicImageUrl above only checks the literal
  // URL. safeFetch adds what it could not do: resolve the hostname and
  // reject private answers (or rebinding to one), and re-run BOTH checks —
  // DNS and the assertPublicImageUrl rules (https-only, no credentials,
  // .svg block, literal-IP ranges) via extraCheck — on every redirect hop,
  // not just the final URL. Scheme policy stays https-only, as before.
  const res = await safeFetch(url, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'image/jpeg,image/png,image/webp,image/*' },
    signal: AbortSignal.timeout(15000),
    schemes: ['https:'],
    extraCheck: (u) => assertPublicImageUrl(u.toString()) !== null,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 512 || buf.length > 8 * 1024 * 1024) throw new Error('bad size')
  return buf
}

function escapeXml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c))
}

/**
 * Fixed-size JPEG used when a digest image URL cannot be rendered.
 * A category-coloured block, not the mascot, so every thumbnail stays the same shape.
 */
export async function categoryFillJpeg(label: string, kind: EmailKind): Promise<{ body: Buffer; contentType: string } | null> {
  const sharp = await loadSharp()
  if (!sharp) return null
  const { w, h } = EMAIL_SIZES[kind]
  const bg = categoryColor(label)
  const ink = categoryInk(bg)
  const text = escapeXml((label || 'Event').trim() || 'Event')
  const fontSize = kind === 'thumb' ? 36 : 64
  const solid = () => sharp({ create: { width: w, height: h, channels: 3, background: bg } }).jpeg({ quality: 82 }).toBuffer()
  try {
    const svg = Buffer.from(
      `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" fill="${ink}" font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="700">${text}</text></svg>`,
    )
    const jpg = await sharp({ create: { width: w, height: h, channels: 3, background: bg } })
      .composite([{ input: svg, top: 0, left: 0 }])
      .jpeg({ quality: 82 })
      .toBuffer()
    return { body: jpg, contentType: 'image/jpeg' }
  } catch {
    try {
      return { body: await solid(), contentType: 'image/jpeg' }
    } catch {
      return null
    }
  }
}

export function emailFillColor(color: string | null | undefined): { r: number; g: number; b: number } {
  const match = /^#?([0-9a-fA-F]{6})$/.exec((color ?? '').trim())
  if (!match) return { r: 0x14, g: 0x14, b: 0x14 }
  const n = parseInt(match[1], 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

type SharpFn = NonNullable<Awaited<ReturnType<typeof loadSharp>>>
type Rgb = { r: number; g: number; b: number }

/** One mirrored edge strip of the poster, stretched to its band's size. */
async function meltStrip(
  sharp: SharpFn,
  poster: Buffer,
  region: { left: number; top: number; width: number; height: number },
  mirror: 'flip' | 'flop',
  outW: number,
  outH: number,
): Promise<Buffer> {
  const s = sharp(poster).extract(region)
  return (mirror === 'flip' ? s.flip() : s.flop()).resize(outW, outH, { fit: 'fill' }).png().toBuffer()
}

/** Mean colour of the poster's four edge strips — the colour the melt fades toward. */
async function posterEdgeColor(sharp: SharpFn, poster: Buffer, pw: number, ph: number): Promise<Rgb | null> {
  try {
    const t = Math.max(1, Math.min(8, ph))
    const s = Math.max(1, Math.min(8, pw))
    const strips = [
      { left: 0, top: 0, width: pw, height: t },
      { left: 0, top: ph - t, width: pw, height: t },
      { left: 0, top: 0, width: s, height: ph },
      { left: pw - s, top: 0, width: s, height: ph },
    ]
    let r = 0, g = 0, b = 0
    for (const region of strips) {
      const stats = await sharp(poster).extract(region).stats()
      // Grayscale sources report a single channel; reuse it for g/b.
      const ch = stats.channels
      r += ch[0].mean
      g += (ch[1] ?? ch[0]).mean
      b += (ch[2] ?? ch[0]).mean
    }
    return { r: Math.round(r / strips.length), g: Math.round(g / strips.length), b: Math.round(b / strips.length) }
  } catch {
    return null
  }
}

/** White PNG whose alpha runs 1 at the seam edge to 0 at the frame edge, for the soft layer's distance mask. */
async function seamAlphaPng(sharp: SharpFn, width: number, height: number, side: 'top' | 'bottom' | 'left' | 'right'): Promise<Buffer> {
  const coords = {
    top: 'x1="0" y1="1" x2="0" y2="0"',
    bottom: 'x1="0" y1="0" x2="0" y2="1"',
    left: 'x1="1" y1="0" x2="0" y2="0"',
    right: 'x1="0" y1="0" x2="1" y2="0"',
  }[side]
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" gradientUnits="objectBoundingBox" ${coords}><stop offset="0" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect width="${width}" height="${height}" fill="url(#g)"/></svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

/** SVG overlay fading each band from transparent at the seam to the edge colour at the frame edge. */
function distanceFadeSvg(w: number, h: number, gapX: number, gapY: number, edge: Rgb): Buffer {
  const rgb = `rgb(${edge.r},${edge.g},${edge.b})`
  const defs: string[] = []
  const rects: string[] = []
  if (gapY > 0) {
    defs.push(`<linearGradient id="ft" gradientUnits="userSpaceOnUse" x1="0" y1="${gapY}" x2="0" y2="0"><stop offset="0" stop-color="${rgb}" stop-opacity="0"/><stop offset="1" stop-color="${rgb}" stop-opacity="0.4"/></linearGradient>`)
    defs.push(`<linearGradient id="fb" gradientUnits="userSpaceOnUse" x1="0" y1="${h - gapY}" x2="0" y2="${h}"><stop offset="0" stop-color="${rgb}" stop-opacity="0"/><stop offset="1" stop-color="${rgb}" stop-opacity="0.4"/></linearGradient>`)
    rects.push(`<rect x="0" y="0" width="${w}" height="${gapY}" fill="url(#ft)"/>`)
    rects.push(`<rect x="0" y="${h - gapY}" width="${w}" height="${gapY}" fill="url(#fb)"/>`)
  }
  if (gapX > 0) {
    defs.push(`<linearGradient id="fl" gradientUnits="userSpaceOnUse" x1="${gapX}" y1="0" x2="0" y2="0"><stop offset="0" stop-color="${rgb}" stop-opacity="0"/><stop offset="1" stop-color="${rgb}" stop-opacity="0.4"/></linearGradient>`)
    defs.push(`<linearGradient id="fr" gradientUnits="userSpaceOnUse" x1="${w - gapX}" y1="0" x2="${w}" y2="0"><stop offset="0" stop-color="${rgb}" stop-opacity="0"/><stop offset="1" stop-color="${rgb}" stop-opacity="0.4"/></linearGradient>`)
    rects.push(`<rect x="0" y="0" width="${gapX}" height="${h}" fill="url(#fl)"/>`)
    rects.push(`<rect x="${w - gapX}" y="0" width="${gapX}" height="${h}" fill="url(#fr)"/>`)
  }
  return Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><defs>${defs.join('')}</defs>${rects.join('')}</svg>`)
}

/**
 * The site's poster + edge-melt treatment baked into a w×h canvas:
 * the poster whole and centred; each gap band filled by the poster's own
 * edge strip mirrored outward — a deep layer stretched across the band
 * and blurred with the site's gap-scaled radius, a soft layer near the
 * seam blurred lightly and masked out with distance — and a fade toward
 * the edge colour at the frame edge. Mirrors the CSS melt in
 * app/globals.css (.vp-photo) as closely as pixels allow.
 */
async function renderEmailMelt(sharp: SharpFn, buf: Buffer, w: number, h: number, color?: string | null): Promise<Buffer> {
  // Dimensions from a fresh pipeline with nothing queued: metadata()
  // describes the stored bitmap, so EXIF orientation is applied by hand
  // here and by .rotate() in the poster resize below — never both.
  const meta = await sharp(buf).metadata()
  let W = meta.width ?? 0
  let H = meta.height ?? 0
  if ((meta.orientation ?? 1) >= 5) [W, H] = [H, W]
  if (!W || !H) throw new Error('source has no dimensions')
  const scale = Math.min(w / W, h / H)
  const pw = Math.max(1, Math.round(W * scale))
  const ph = Math.max(1, Math.round(H * scale))
  const px = Math.round((w - pw) / 2)
  const py = Math.round((h - ph) / 2)
  const poster = await sharp(buf).rotate().resize(pw, ph, { fit: 'fill' }).png().toBuffer()
  const gapX = px
  const gapY = py
  if (gapX === 0 && gapY === 0) return sharp(poster).jpeg({ quality: 82 }).toBuffer()

  const edge = (await posterEdgeColor(sharp, poster, pw, ph)) ?? emailFillColor(color)
  const stripDepthY = Math.max(1, Math.min(gapY || 1, ph))
  const stripDepthX = Math.max(1, Math.min(gapX || 1, pw))

  // Deep layer: mirrored strips stretched across each band, painted in
  // the CSS order (top, bottom, then left/right over the corners).
  const deep: { input: Buffer; left: number; top: number }[] = []
  if (gapY > 0) {
    deep.push({ input: await meltStrip(sharp, poster, { left: 0, top: 0, width: pw, height: stripDepthY }, 'flip', w, gapY), left: 0, top: 0 })
    deep.push({ input: await meltStrip(sharp, poster, { left: 0, top: ph - stripDepthY, width: pw, height: stripDepthY }, 'flip', w, gapY), left: 0, top: h - gapY })
  }
  if (gapX > 0) {
    deep.push({ input: await meltStrip(sharp, poster, { left: 0, top: 0, width: stripDepthX, height: ph }, 'flop', gapX, h), left: 0, top: 0 })
    deep.push({ input: await meltStrip(sharp, poster, { left: pw - stripDepthX, top: 0, width: stripDepthX, height: ph }, 'flop', gapX, h), left: w - gapX, top: 0 })
  }
  let bg = await sharp({ create: { width: w, height: h, channels: 3, background: edge } }).composite(deep).png().toBuffer()
  // The site's deep blur: radius grows with the band, plus the wide-band
  // term past a 40px gap. CSS blur radius ≈ 2σ for sharp.
  const gap = Math.max(gapX, gapY)
  const wide = Math.min(1, Math.max(0, (gap - 40) / 40))
  const radius = Math.min(46, Math.max(20, gap * 0.45)) + wide * Math.min(gap * 0.4, 54)
  bg = await sharp(bg).blur(Math.max(1, radius / 2)).png().toBuffer()
  bg = await sharp(bg).composite([{ input: distanceFadeSvg(w, h, gapX, gapY, edge), left: 0, top: 0 }]).png().toBuffer()

  // Soft layer: the mirrored strip again, blurred lightly, alpha fading
  // from the seam to nothing at the frame edge.
  const soft: { input: Buffer; left: number; top: number }[] = []
  const softStrip = async (
    region: { left: number; top: number; width: number; height: number },
    mirror: 'flip' | 'flop',
    outW: number,
    outH: number,
    side: 'top' | 'bottom' | 'left' | 'right',
  ) => {
    const strip = await meltStrip(sharp, poster, region, mirror, outW, outH)
    const blurred = await sharp(strip).blur(1.5).png().toBuffer()
    return sharp(blurred).composite([{ input: await seamAlphaPng(sharp, outW, outH, side), left: 0, top: 0, blend: 'dest-in' }]).png().toBuffer()
  }
  if (gapY > 0) {
    soft.push({ input: await softStrip({ left: 0, top: 0, width: pw, height: stripDepthY }, 'flip', w, gapY, 'top'), left: 0, top: 0 })
    soft.push({ input: await softStrip({ left: 0, top: ph - stripDepthY, width: pw, height: stripDepthY }, 'flip', w, gapY, 'bottom'), left: 0, top: h - gapY })
  }
  if (gapX > 0) {
    soft.push({ input: await softStrip({ left: 0, top: 0, width: stripDepthX, height: ph }, 'flop', gapX, h, 'left'), left: 0, top: 0 })
    soft.push({ input: await softStrip({ left: pw - stripDepthX, top: 0, width: stripDepthX, height: ph }, 'flop', gapX, h, 'right'), left: w - gapX, top: 0 })
  }
  const composed = await sharp(bg)
    .composite([...soft, { input: poster, left: px, top: py }])
    .jpeg({ quality: 82 })
    .toBuffer()
  return composed
}

export interface EmailImageRender {
  /** Null when the byte-level gate refused the input (see below). */
  body: Buffer | null
  contentType: string
  /** Natural size of the fetched input, after EXIF orientation. */
  inputWidth: number
  inputHeight: number
}

/**
 * renderEmailImage with the input's measured size attached, and the
 * byte-level quality gate the web already applies: an input whose long
 * edge is under the 300px floor (storedPhotoIsLowQuality) is never
 * upscaled into an email frame. The gate measures the fetched bytes, so
 * it holds whatever the database believes about the source. A refused
 * input returns body: null with its real dimensions, so the caller can
 * fall back to another input or serve the category placeholder, exactly
 * as web cards show holding art for the same source.
 */
export async function renderEmailImageWithMeta(src: string, kind: EmailKind, color?: string | null): Promise<EmailImageRender | null> {
  let buf: Buffer
  try {
    buf = await fetchBytes(src)
  } catch {
    return null
  }
  if (buf.subarray(0, 300).toString('utf8').toLowerCase().includes('<svg')) return null
  const sharp = await loadSharp()
  if (!sharp) return null
  let W = 0
  let H = 0
  try {
    const meta = await sharp(buf).metadata()
    W = meta.width ?? 0
    H = meta.height ?? 0
    if ((meta.orientation ?? 1) >= 5) [W, H] = [H, W]
  } catch {
    return null
  }
  if (!W || !H) return null
  if (storedPhotoIsLowQuality(W, H)) return { body: null, contentType: 'image/jpeg', inputWidth: W, inputHeight: H }
  const { w, h } = EMAIL_SIZES[kind]
  try {
    const melted = await renderEmailMelt(sharp, buf, w, h, color)
    return { body: melted, contentType: 'image/jpeg', inputWidth: W, inputHeight: H }
  } catch {
    try {
      const jpg = await sharp(buf).rotate().resize(w, h, { fit: 'contain', background: emailFillColor(color), position: 'centre' }).jpeg({ quality: 82 }).toBuffer()
      return { body: jpg, contentType: 'image/jpeg', inputWidth: W, inputHeight: H }
    } catch {
      return null
    }
  }
}

/**
 * JPEG for the public email-image route.
 * The poster is shown whole and centred with the edge melt baked into
 * the file (Outlook ignores object-fit, and no email client runs the
 * site's CSS melt). If the melt cannot be built for a source, the
 * previous flat letterbox on imageColor (or a dark fill) is used; a
 * source that cannot be fetched or decoded at all still falls through
 * to the route's category placeholder, exactly as before.
 */
export async function renderEmailImage(src: string, kind: EmailKind, color?: string | null): Promise<{ body: Buffer; contentType: string } | null> {
  const rendered = await renderEmailImageWithMeta(src, kind, color)
  return rendered?.body ? { body: rendered.body, contentType: rendered.contentType } : null
}

/** @deprecated Prefer emailImageSrc. Returns the canonical route, not a data URI. */
export async function emailImage(ev: ImgSource, kind: EmailKind): Promise<string | null> {
  return emailImageSrc(ev, kind)
}
