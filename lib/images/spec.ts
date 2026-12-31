/** Shared (client-safe) image pipeline constants and payload helpers. */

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
  expectedSourceUrl?: string | null,
): { width: number | null; height: number | null; variants: VariantManifest; lowQuality?: boolean } | null {
  if (!asset || !['OK', 'ENHANCED', 'LOW_RES', 'REVIEW'].includes(asset.status ?? '')) return null
  // Binding (RED #790 M2): when the caller names the current
  // source, the asset must be that source's derivative, trimmed
  // both sides; unbound/mismatched/omitted fails closed. The
  // sourceUrl itself never rides the public shape.
  if (expectedSourceUrl !== undefined) {
    if (!asset.sourceUrl?.trim() || !expectedSourceUrl?.trim()
      || asset.sourceUrl.trim() !== expectedSourceUrl.trim()) return null
  }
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
