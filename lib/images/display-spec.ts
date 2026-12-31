/** Client-safe display-image contract. Derivatives are 480/960/1440, never upscaled. */

import { storedPhotoIsLowQuality } from './listing-photo'
import { publicImageAsset } from './spec'

export const DISPLAY_WIDTHS = [480, 960, 1440] as const
export const DISPLAY_VERSION = 1

export interface DisplayManifest {
  v: number
  pending?: boolean
  failed?: boolean
  attempts?: number
  hash?: string
  /** Stored imageUrl this derivative was built from (RED #789 M-B). */
  sourceUrl?: string
  base?: string
  widths?: number[]
  /** Source artwork is below the card minimum. The page shows holding art instead. */
  lowQuality?: boolean
}

export interface EventPicture {
  width: number | null
  height: number | null
  color: string | null
  blur: string | null
  base: string
  widths: number[]
  /** True when the stored source is too small to show on a card. */
  lowQuality: boolean
}

/** Marks a row whose source image just changed. The resize cron picks these up and ignores older rows. */
export const displayPendingData = {
  imageWidth: null,
  imageHeight: null,
  imageColor: null,
  imageBlur: null,
  imageDisplay: { v: DISPLAY_VERSION, pending: true, attempts: 0 } satisfies DisplayManifest,
}

export const eventPictureSelect = {
  imageWidth: true,
  imageHeight: true,
  imageColor: true,
  imageBlur: true,
  imageDisplay: true,
} as const

/** Widths we can honestly serve. A source narrower than 480 stays at its own width. */
export function displayWidths(naturalWidth: number): number[] {
  if (!Number.isFinite(naturalWidth) || naturalWidth < 32) return []
  const fit = DISPLAY_WIDTHS.filter((w) => w <= naturalWidth)
  if (fit.length) return [...fit]
  return [Math.round(naturalWidth)]
}

export function parseDisplayManifest(value: unknown): DisplayManifest | null {
  if (!value || typeof value !== 'object') return null
  const row = value as DisplayManifest
  if (row.v !== DISPLAY_VERSION) return null
  // Derivative binding (RED #788 M2): a servable manifest must
  // carry its source hash and the base must be that hash's
  // folder — a manifest whose base points at another picture's
  // derivatives is not bound and never serves.
  if (row.base && !row.pending && !row.failed) {
    if (!row.hash || !row.base.replace(/\/$/, '').endsWith(`/${row.hash}`)) return null
  }
  return row
}

/** A manifest serves only bound to the current imageUrl,
 * trimmed both sides; legacy unbound never serves (RED #790 M2). */
export function displayManifestBound(manifest: DisplayManifest | null, imageUrl: string | null | undefined): boolean {
  return !!manifest?.sourceUrl?.trim() && !!imageUrl?.trim()
    && manifest.sourceUrl.trim() === imageUrl.trim()
}

export function eventPictureFrom(row: {
  imageUrl?: string | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageColor?: string | null
  imageBlur?: string | null
  imageDisplay?: unknown
} | null | undefined): EventPicture | null {
  const manifest = parseDisplayManifest(row?.imageDisplay)
  // Bound only: mismatch is a replaced picture's derivative,
  // legacy unbound is unverifiable, and an omitted imageUrl
  // fails closed — none of them serve (RED #790 M2).
  if (!displayManifestBound(manifest, row?.imageUrl)) return null
  const widths = (manifest?.widths ?? []).filter((w) => Number.isFinite(w) && w > 0)
  if (!manifest || manifest.pending || !manifest.base || !widths.length) return null
  const width = row?.imageWidth ?? null
  const height = row?.imageHeight ?? null
  return {
    width,
    height,
    color: row?.imageColor ?? null,
    blur: row?.imageBlur ?? null,
    base: manifest.base.replace(/\/$/, ''),
    widths,
    lowQuality: storedPhotoIsLowQuality(width, height),
  }
}

/** Columns written for a finished derivative. The original imageUrl is not one of them. */
export function displayColumnPatch(input: {
  width: number
  height: number
  color: string
  blur: string
  display: DisplayManifest
}) {
  return {
    imageWidth: input.width,
    imageHeight: input.height,
    imageColor: input.color,
    imageBlur: input.blur,
    imageDisplay: input.display,
  }
}

export function displayFileUrl(base: string, width: number, format: 'avif' | 'webp'): string {
  return `${base.replace(/\/$/, '')}/w${width}.${format}`
}

/** Largest stored file. next/image resizes down from this; it is never wider than the source. */
export function displayMasterUrl(picture: EventPicture, format: 'avif' | 'webp' = 'webp'): string {
  const width = picture.widths[picture.widths.length - 1]
  return displayFileUrl(picture.base, width, format)
}

/**
 * Rough storage for a dry-run. Three widths, AVIF plus WebP, about 24KB a file
 * once posters that are already small drop the wider steps.
 */
export function estimateDisplayStorage(uniqueImages: number): { files: number; bytes: number } {
  const count = Math.max(0, Math.floor(uniqueImages))
  const files = count * DISPLAY_WIDTHS.length * 2
  return { files, bytes: files * 24 * 1024 }
}

/**
 * The manifest as a public payload may carry it: only what a client
 * needs to resolve derivative URLs (version, base, widths, the
 * low-quality flag). The pipeline's internal state — pending/failed,
 * attempt count, source hash — never leaves the server; a manifest
 * with no servable base (still pending, or failed) is null, exactly
 * as eventPictureFrom already treats it.
 */
export function publicDisplayManifest(value: unknown, imageUrl?: string | null): DisplayManifest | null {
  const manifest = parseDisplayManifest(value)
  if (!displayManifestBound(manifest, imageUrl)) return null
  if (!manifest || manifest.pending || manifest.failed || !manifest.base) return null
  const widths = (manifest.widths ?? []).filter((w) => Number.isFinite(w) && w > 0)
  if (!widths.length) return null
  return {
    v: manifest.v,
    base: manifest.base,
    widths,
    ...(manifest.lowQuality ? { lowQuality: true } : {}),
  }
}

/**
 * The one public shaping point for a row's image manifests, shared by
 * board, detail + related rail, home rail and app cards: a redacted
 * or absent image (imageUrl null) nulls both derivative manifests —
 * their bases construct URLs of the same picture — and a kept image
 * carries only the public manifest shapes (base/widths/sizes plus the
 * lowQuality holding boolean), never pipeline status, pending,
 * attempts or source hash. Nested content included: sanitising is
 * by reconstruction (publicDisplayManifest / publicImageAsset pick
 * fields), so unknown nested keys cannot ride along.
 */
export function sanitisePublicImage<T extends { imageUrl?: string | null; imageDisplay?: unknown; imageAsset?: unknown; imageWidth?: number | null; imageHeight?: number | null; imageColor?: string | null; imageBlur?: string | null }>(row: T): T {
  // Picture-derived fields clear with the picture: the blur is a
  // miniature of the redacted image and colour/dimensions describe
  // it, so none may ride along when imageUrl is absent/redacted.
  // A whitespace-only imageUrl is an absent image: the manifests and
  // blur are that absent picture and clear with it.
  if (!row.imageUrl?.trim()) return { ...row, imageUrl: null, imageDisplay: null, imageAsset: null, imageWidth: null, imageHeight: null, imageColor: null, imageBlur: null }
  return {
    ...row,
    imageDisplay: publicDisplayManifest(row.imageDisplay, row.imageUrl),
    imageAsset: publicImageAsset(row.imageAsset as Parameters<typeof publicImageAsset>[0], row.imageUrl),
  }
}
