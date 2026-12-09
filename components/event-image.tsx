'use client'

import { useState, type CSSProperties } from 'react'
import Image from 'next/image'
import { variantUrl, type ClientImage, type VariantKind } from '@/lib/images/spec'
import { displayFileUrl, displayMasterUrl, type EventPicture } from '@/lib/images/display-spec'
import { cn } from '@/lib/utils'
import { bestSourceUrl, canOptimizeImage, displaySourceUrl, ticketmasterSrcSet } from '@/lib/images/source-url-client'
import { placeholderPath, type PlaceholderSlot } from '@/lib/placeholders'
import { bitmapIsLowQuality, declaredPhotoIsLowQuality, hasStoredPhotoSize, imageUrlHasFilenameText, storedPhotoIsLowQuality } from '@/lib/images/listing-photo'

interface Props {
  image?: ClientImage | null
  /** Source artwork URL - used until the optimised variants exist */
  src?: string | null
  kind: VariantKind
  alt: string
  sizes: string
  priority?: boolean
  /** Compact fallback (small cards) */
  compact?: boolean
  /** Kept for callers. Photos are contained over the edge-melt fill, never cropped. */
  crop?: boolean
  /** Fill the frame with the photo (object-cover, no edge melt). The rail cards use it: their 4:3 frame crops instead of letterboxing over the melt. */
  fillFrame?: boolean
  /** Unused. Category colour used to paint a band behind the photo. */
  accent?: string
  /** Genre used to pick the placeholder artwork when the event has no picture. */
  category?: string | null
  /** The event's subTags: a Market or stage-performance tag picks the dedicated holding scene. */
  subTags?: string[] | null
  /** Which holding-image file to use when the listing has no picture. */
  slot?: PlaceholderSlot
  /** Second holding image, used from 640px up. The event hero switches 16:9 → 3:1 here. */
  wideSlot?: PlaceholderSlot
  className?: string
  /** Resized AVIF/WebP plus blur and natural size, when ingest has stored them. */
  picture?: EventPicture | null
  /** Source pixel size when the derivative manifest is not ready yet. */
  sourceWidth?: number | null
  sourceHeight?: number | null
}

/** One sizes string per slot, so a card does not ask for a hero-width file. */
export function eventImageSizes(slot: 'card' | 'rail' | 'sheet' | 'page' | 'board' | 'featured'): string {
  switch (slot) {
    case 'rail':
      return '(min-width: 1280px) 220px, 200px'
    case 'sheet':
      return '(max-width: 639px) 100vw, 720px'
    case 'page':
      return '(max-width: 1023px) calc(100vw - 2rem), 720px'
    case 'board':
      return '(max-width: 767px) calc(100vw - 2rem), (max-width: 1279px) 40vw, 280px'
    case 'featured':
      return '(max-width: 1023px) min(78vw, 320px), 320px'
    default:
      return '(max-width: 767px) calc(100vw - 2rem), (max-width: 1279px) 32vw, 400px'
  }
}

/**
 * Fills its parent. A real photo sits sharp and whole — never cropped —
 * centred in the frame: the fit layer takes the photo's own aspect ratio
 * (the --vp-ratio custom property, wired in globals.css) and the sharp layer
 * is object-contain, so the full poster always shows. Whatever frame is left
 * is filled by the edge melt: copies of the photo flipped across each edge
 * of the fit layer, blurred harder the further they travel, so the poster's
 * own edges appear to melt into the frame.
 * Holding art is only for a missing picture or a genuinely tiny one.
 */
export function EventImage({
  image,
  src: rawSrc,
  kind,
  alt,
  sizes,
  priority,
  fillFrame,
  category,
  subTags,
  slot,
  wideSlot,
  className,
  picture: pictureProp,
  sourceWidth,
  sourceHeight,
}: Props) {
  const stored = bestSourceUrl(rawSrc) ?? rawSrc ?? null
  // Filename-as-artwork (C3): an image whose URL carries the baked-in
  // filename pattern is never staged; the holding image renders instead.
  const filenameArtwork = imageUrlHasFilenameText(rawSrc) || imageUrlHasFilenameText(pictureProp?.base)
  const displayWidth = kind === 'hero' ? 1200 : kind === 'featured' ? 800 : kind === 'square' ? 200 : 640
  const src = displaySourceUrl(stored, displayWidth) ?? stored
  const manifest = image?.variants ?? null
  const variantWidths = manifest?.sizes?.[kind]
  const hasVariants = !!variantWidths?.length
  const width = pictureProp?.width ?? sourceWidth ?? null
  const height = pictureProp?.height ?? sourceHeight ?? null
  const knownSize = hasStoredPhotoSize(width, height)
  const storedLow = storedPhotoIsLowQuality(width, height)
  const urlLow = declaredPhotoIsLowQuality(src)
  const masterWidth = pictureProp?.widths?.length ? pictureProp.widths[pictureProp.widths.length - 1] : 0
  const slotFloor = kind === 'hero' ? 960 : kind === 'square' ? 320 : 640
  const derivativeSmall = masterWidth > 0 && masterWidth < slotFloor
  const stage = (storedLow || urlLow || filenameArtwork)
    ? null
    : derivativeSmall && src
      ? { src, optimized: canOptimizeImage(src), srcSet: ticketmasterSrcSet(src) }
      : pictureProp && !pictureProp.lowQuality
        ? { src: displayMasterUrl(pictureProp, 'webp'), optimized: false, srcSet: pictureSrcSet(pictureProp) }
        : hasVariants && manifest && variantWidths
          ? { src: variantUrl(manifest, kind, variantWidths[variantWidths.length - 1], 'webp'), optimized: false, srcSet: undefined }
          : src
            ? { src, optimized: canOptimizeImage(src), srcSet: ticketmasterSrcSet(src) }
            : null
  const [probeKey, setProbeKey] = useState('')
  const [probeBad, setProbeBad] = useState(false)
  const [probeRatio, setProbeRatio] = useState<number | null>(null)
  const [directFor, setDirectFor] = useState('')
  const [brokenFor, setBrokenFor] = useState('')

  const identity = stage?.src ?? ''
  const probed = probeKey === identity
  const low = storedLow || urlLow || (probed && probeBad)
  // Once the bitmap itself has been measured it outranks the stored
  // dimensions: the melt mirrors the fit box's edges, so a stale stored
  // ratio would put the seam where the photo's edge is not. Before the
  // probe lands, the stored ratio still sizes the first paint.
  const ratio = (probed ? probeRatio : null) ?? ratioOf(width, height)
  const waiting = !low && !knownSize && !!stage && !probed
  const broken = brokenFor === identity
  const modest = !!(width && width >= 300 && width < 800)
  const optimized = !!stage?.optimized && directFor !== identity

  if (low || !stage || broken) {
    return (
      <HoldingImage
        alt={alt}
        category={category}
        subTags={subTags}
        slot={slot}
        wideSlot={wideSlot}
        kind={kind}
        priority={priority}
        className={className}
      />
    )
  }

  const onMeasured = (img: HTMLImageElement | null) => {
    if (!img) {
      if (stage.optimized && directFor !== identity) {
        setDirectFor(identity)
        return
      }
      setProbeKey(identity)
      setProbeBad(false)
      setProbeRatio(null)
      setBrokenFor(identity)
      return
    }
    const nextRatio = img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : null
    setProbeKey(identity)
    setProbeBad(knownSize ? false : bitmapIsLowQuality(img))
    setProbeRatio(nextRatio)
  }

  // The melt copies load a fixed-width rendition through the same image
  // optimizer the sharp layer uses, never the stage's raw source: for an
  // optimizable source that source is the full-size original (a
  // multi-megapixel file), and the copies are lazy-loaded, so on a slow
  // connection the original was still in flight long after the sharp
  // layer's small rendition had painted — leaving the bands bare surface
  // (a white slab in light theme) until it landed. The width is the
  // rendition the sharp layer typically displays for the slot, device
  // pixels included — a blurred fill needs no more. The gate mirrors
  // StageImage's own optimizer condition (optimized, and no srcSet —
  // a srcSet stage is served direct), and when the optimizer has been
  // bypassed after an error (directFor) the copies follow the sharp
  // layer back to the direct source.
  const meltWidth = kind === 'hero' ? 1200 : kind === 'square' ? 640 : 1080
  const meltSrc = optimized && !stage.srcSet
    ? `/_next/image?url=${encodeURIComponent(stage.src)}&w=${meltWidth}&q=75`
    : stage.src

  const photoStyle: Record<string, string> = {}
  if (modest && width) photoStyle['--vp-nat'] = String(width)
  if (ratio) photoStyle['--vp-ratio'] = String(ratio)

  return (
    <span
      className={cn('vp-photo', waiting && 'is-pending', ratio && 'has-ratio')}
      data-modest={modest || undefined}
      style={Object.keys(photoStyle).length ? (photoStyle as CSSProperties) : undefined}
      aria-busy={waiting || undefined}
    >
      {fillFrame ? (
        <StageImage
          src={stage.src}
          srcSet={stage.srcSet}
          alt={alt}
          sizes={sizes}
          optimized={optimized}
          priority={priority}
          className={cn('vp-photo-feather', className)}
          cover
          onLoad={onMeasured}
          onError={() => onMeasured(null)}
        />
      ) : (
        <>
          <span className="vp-photo-melt" aria-hidden>
            {MELT_SIDES.flatMap((side) => [
              <MeltImage key={`${side}-deep`} src={meltSrc} side={side} depth="deep" priority={priority} />,
              <MeltImage key={`${side}-soft`} src={meltSrc} side={side} depth="soft" priority={priority} />,
            ])}
          </span>
          <span className={cn('vp-photo-fit', !ratio && 'is-open')}>
            <StageImage
              src={stage.src}
              srcSet={stage.srcSet}
              alt={alt}
              sizes={sizes}
              optimized={optimized}
              priority={priority}
              className={cn('vp-photo-feather', className)}
              onLoad={onMeasured}
              onError={() => onMeasured(null)}
            />
          </span>
        </>
      )}
    </span>
  )
}

function pictureSrcSet(picture: EventPicture): string {
  return picture.widths.map((w) => `${displayFileUrl(picture.base, w, 'webp')} ${w}w`).join(', ')
}

function ratioOf(width?: number | null, height?: number | null): number | null {
  if (!width || !height || width < 1 || height < 1) return null
  return width / height
}

function StageImage({
  src,
  srcSet,
  alt,
  sizes,
  optimized,
  priority,
  className,
  cover,
  onLoad,
  onError,
}: {
  src: string
  srcSet?: string | null
  alt: string
  sizes: string
  optimized: boolean
  priority?: boolean
  cover?: boolean
  className?: string
  onLoad?: (img: HTMLImageElement) => void
  onError?: () => void
}) {
  // The sharp layer is contained, so the whole photo shows uncropped over
  // the edge-melt fill — unless the caller fills the frame (cover), where
  // the photo crops to the frame and no melt shows behind it.
  const fit = cn(cover ? 'object-cover' : 'object-contain', className)
  if (optimized && !srcSet) {
    return (
      <Image
        src={src}
        alt={alt}
        fill
        sizes={sizes}
        quality={75}
        priority={!!priority}
        className={fit}
        onLoad={onLoad ? (event) => onLoad(event.currentTarget) : undefined}
        onError={onError}
      />
    )
  }
  return (
    <img
      src={src}
      srcSet={srcSet || undefined}
      sizes={srcSet ? sizes : undefined}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={priority ? 'high' : 'auto'}
      className={cn('absolute inset-0 h-full w-full', fit)}
      onLoad={onLoad ? (event) => onLoad(event.currentTarget) : undefined}
      onError={onError}
    />
  )
}

const MELT_SIDES = ['top', 'bottom', 'left', 'right'] as const

/**
 * One edge-melt copy of the photo. globals.css parks every copy on the fit
 * layer's box and flips it across one edge of that box, so the photo's own
 * edge rows mirror into the gap band on that side. The deep copy is blurred
 * hard and stretched past the frame edge by the width of the band it has
 * to cross, so the melt always reaches the frame edge; the soft copy is
 * blurred lightly and masked out with distance from the seam. Together
 * they read as the blur ramping up as the melt travels. Pure CSS geometry
 * — no measuring, no per-card script. The copies load one fixed-width
 * rendition of the stage's source (built in EventImage): they are always
 * shown blurred, so the responsive srcSet would be wasted bytes in the
 * HTML nine times over, and the raw original would leave the bands
 * unpainted while a multi-megapixel file downloads.
 *
 * Each copy is a span carrying the positioning and the flip, holding a
 * .vp-melt-core span with two imgs of the photo: the main copy on the
 * half of the core that matches the span's box and a twin mirrored
 * across the seam edge on the other half (globals.css places them per
 * side). The core carries the filter and the mask. A CSS blur fades an
 * element's own alpha at its bitmap edges — the kernel averages the
 * photo with the transparent exterior — and the band is painted
 * entirely from the copy's edge rows, so a lone copy washes toward the
 * surface colour across the whole band instead of reading as the
 * photo's own edge. The twin gives the blur continuous mirrored
 * content across that edge, so the band keeps full strength — and
 * because the twin sits inside the filtered core's own box, engines
 * that clip overflowing content out of a filter group (WebKit) blur
 * the same group as everyone else. The twin itself lands behind the
 * sharp layer and is never seen directly.
 */
function MeltImage({
  src,
  side,
  depth,
  priority,
}: {
  src: string
  side: (typeof MELT_SIDES)[number]
  depth: 'deep' | 'soft'
  priority?: boolean
}) {
  return (
    <span className={cn('vp-melt-img', `vp-melt-${side}`, `vp-melt-${depth}`)}>
      <span className="vp-melt-core">
        <img
          src={src}
          alt=""
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          className="vp-melt-main"
        />
        <img
          src={src}
          alt=""
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          className="vp-melt-twin"
        />
      </span>
    </span>
  )
}

function HoldingImage({
  alt,
  category,
  subTags,
  slot,
  wideSlot,
  kind,
  priority,
  className,
}: {
  alt: string
  category?: string | null
  subTags?: string[] | null
  slot?: PlaceholderSlot
  wideSlot?: PlaceholderSlot
  kind: VariantKind
  priority?: boolean
  className?: string
}) {
  const fallbackSlot: PlaceholderSlot = slot ?? (kind === 'square' ? 'square' : kind === 'featured' ? 'featured' : kind === 'hero' ? 'hero' : 'card')
  const fallbackSrc = placeholderPath(category, fallbackSlot, subTags)
  const wideSrc = wideSlot ? placeholderPath(category, wideSlot, subTags) : null
  return (
    <picture className="absolute inset-0 block h-full w-full">
      {wideSrc && <source media="(min-width: 640px)" srcSet={wideSrc} />}
      <img
        src={fallbackSrc}
        alt={alt}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        className={cn('h-full w-full object-cover', className)}
      />
    </picture>
  )
}
