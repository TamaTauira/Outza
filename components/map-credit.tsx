import { MAP_ATTRIBUTION } from '@/lib/map-style'

/**
 * The tile licence credit (OpenFreeMap / OpenMapTiles / OpenStreetMap).
 * It prints below the map it belongs to, never over the tiles, and stays
 * legible and complete — the same line every map surface on the site uses.
 */
export function MapCredit({ className = '' }: { className?: string }) {
  return (
    <p
      className={`vp-map-credit text-[11px] leading-snug text-muted-foreground [&_a]:underline ${className}`}
      dangerouslySetInnerHTML={{ __html: MAP_ATTRIBUTION }}
    />
  )
}
