/** Shared (client-safe) image pipeline constants and payload helpers. */

/**
 * Binding URL normalisation (RED 791 M2): the same picture spelled
 * with a trailing slash, host casing, a default port, percent-
 * encoding or query-parameter order is the same source; a
 * different host/path/query value is not. Signed query values are
 * preserved (sorted by key only), never dropped.
 */
export function normaliseBindingUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    url.hostname = url.hostname.toLowerCase().replace(/\.$/, '')
    if ((url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80')) url.port = ''
    // Fragment never changes the fetched picture; userinfo
    // does change the credential the source was fetched with,
    // so it is part of the binding (RED 792 M2) — a credentialed
    // spelling never matches the bare host spelling.
    url.hash = ''
    // Credentials canonicalise (percent-spellings decode then
    // re-encode) and hash (RED 793 M4): the binding string
    // itself never carries a password into a manifest or log.
    const canonCred = (v: string) => { try { return encodeURIComponent(decodeURIComponent(v)) } catch { return v } }
    let userinfo = ''
    if (url.username) {
      const cred = `${canonCred(url.username)}${url.password ? `:${canonCred(url.password)}` : ''}`
      let hash = 0xcbf29ce484222325n
      for (let i = 0; i < cred.length; i++) { hash ^= BigInt(cred.charCodeAt(i)); hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn }
      userinfo = `cred-${hash.toString(16)}@`
    }
    let path = url.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/'
    try { path = path.split('/').map((seg) => encodeURIComponent(decodeURIComponent(seg))).join('/') } catch { /* keep raw path */ }
    const params = [...url.searchParams.entries()].sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv))
    const query = params.length ? `?${new URLSearchParams(params).toString()}` : ''
    return `${url.protocol}//${userinfo}${url.host}${path}${query}`
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

export function bindingUrlsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normaliseBindingUrl(a)
  const right = normaliseBindingUrl(b)
  return !!left && !!right && left === right
}

export type VariantKind = 'card' | 'featured' | 'hero' | 'square'

/** Target output sizes. The largest width is the spec size; smaller widths are responsive variants. */
export const VARIANTS: Record<VariantKind, { w: number; h: number; widths: number[] }> = {
  card: { w: 800, h: 600, widths: [400, 800] },
  featured: { w: 1600, h: 900, widths: [800, 1600] },
  hero: { w: 1920, h: 1080, widths: [960, 1920] },
  square: { w: 800, h: 800, widths: [400, 800] },
}

export const FORMATS = ['avif', 'webp'] as const

/** Stored in ImageAsset.variants */
export interface VariantManifest {
  base: string // public URL folder
  sizes: Partial<Record<VariantKind, number[]>>
  v?: number
  /** Safe holding signal only: source below the card minimum (LOW_RES). */
  lowQuality?: boolean
}

export interface ClientImage {
  /** Pipeline status; public payloads strip it (publicImageAsset). */
  status?: string
  width: number | null
  height: number | null
  variants: VariantManifest | null
}

export const imageAssetSelect = { status: true, width: true, height: true, variants: true, sourceUrl: true } as const

export function variantUrl(m: VariantManifest, kind: VariantKind, w: number, fmt: string) {
  return `${m.base}/${kind}-${w}.${fmt}`
}

export function srcSet(m: VariantManifest, kind: VariantKind, fmt: string): string | null {
  const ws = m.sizes[kind]
  if (!ws?.length) return null
  return ws.map((w) => `${variantUrl(m, kind, w, fmt)} ${w}w`).join(', ')
}

/**
 * The asset as a public payload may carry it: dimensions and the
 * variant manifest a client resolves URLs from. The pipeline status
 * (pending/ready/failed) is internal state and never leaves; an
 * asset whose variants are not ready is null.
 */
export function publicImageAsset(
  asset: { status?: string | null; width?: number | null; height?: number | null; variants?: unknown; sourceUrl?: string | null } | null | undefined,
  // Required, not opt-in (RED 791 M2): a caller that cannot name
  // the current source gets no asset, by type and at runtime.
  expectedSourceUrl: string | null | undefined,
): { width: number | null; height: number | null; variants: VariantManifest; lowQuality?: boolean } | null {
  if (!asset || !['OK', 'ENHANCED', 'LOW_RES', 'REVIEW'].includes(asset.status ?? '')) return null
  if (!bindingUrlsMatch(asset.sourceUrl, expectedSourceUrl)) return null
  // LOW_RES is pipeline status, but the holding decision it drives is
  // public behaviour: expose it as a bare boolean (asset level, and
  // inside variants where the app resolver already reads it) with no
  // other internal state. Even with no servable variants the signal
  // must survive, or a tiny source renders instead of holding art.
  const lowQuality = asset.status === 'LOW_RES'
  const variants = asset.variants as VariantManifest | null
  if (!variants || typeof variants !== 'object' || typeof variants.base !== 'string' || !variants.base) {
    return lowQuality
      ? { width: asset.width ?? null, height: asset.height ?? null, variants: { base: '', sizes: {}, lowQuality: true }, lowQuality: true }
      : null
  }
  const sizes: VariantManifest['sizes'] = {}
  for (const kind of ['card', 'featured', 'hero', 'square'] as const) {
    const widths = variants.sizes?.[kind]
    if (Array.isArray(widths)) {
      const clean = widths.filter((w) => Number.isFinite(w) && w > 0)
      if (clean.length) sizes[kind] = clean
    }
  }
  if (!Object.keys(sizes).length) {
    return lowQuality
      ? { width: asset.width ?? null, height: asset.height ?? null, variants: { base: '', sizes: {}, lowQuality: true }, lowQuality: true }
      : null
  }
  return {
    width: asset.width ?? null,
    height: asset.height ?? null,
    variants: { base: variants.base, sizes, ...(typeof variants.v === 'number' ? { v: variants.v } : {}), ...(lowQuality ? { lowQuality: true } : {}) },
    ...(lowQuality ? { lowQuality: true } : {}),
  }
}
