/**
 * Holding art in public/placeholders/<slug>/<slot>.webp.
 * The 2026-12 set is full-bleed mascot scenes with no baked-in text or
 * wordmark: the scene fills its frame edge to edge, so every surface shows
 * it with object-cover at the slot's own aspect ratio. Files are the 2×
 * size of the largest box that slot is shown in (board is the master
 * frame itself). Holding art never gets the edge-melt treatment — that is
 * for real photos only.
 */

export const PLACEHOLDER_SLUGS = [
  'arts-culture',
  'business',
  'community',
  'education',
  'family',
  'food-drink',
  'music',
  'nightlife',
  'sports',
  'wellness',
] as const

export type PlaceholderSlug = (typeof PLACEHOLDER_SLUGS)[number]

/** Local sections with their own mascot scene. Every other Local section uses a genre folder. */
export const LOCAL_HOLDING_SLUGS = [
  'neighbourhood-popups',
  'garage-sales',
  'dog-friendly',
  'charity-events',
] as const

export type LocalHoldingSlug = (typeof LOCAL_HOLDING_SLUGS)[number]

/**
 * Scenes added by the 2026-12 holding-art programme: `markets` and `stage`
 * are subTag-level scenes (see the hint table in placeholderSlug), and
 * `generic` is the neutral fallback for anything unrecognised.
 */
export const EXTRA_HOLDING_SLUGS = ['markets', 'stage', 'generic'] as const

export type ExtraHoldingSlug = (typeof EXTRA_HOLDING_SLUGS)[number]
export type HoldingSlug = PlaceholderSlug | LocalHoldingSlug | ExtraHoldingSlug

const LOCAL_HOLDING = new Set<string>(LOCAL_HOLDING_SLUGS)

/** Pixel size of the file for each slot. Aspect ratio is width / height. */
export const PLACEHOLDER_SLOTS = {
  /** Event hero below 640px, and the email hero. 16:9. */
  hero: { w: 1600, h: 900 },
  /** Event hero from 640px up. 3:1. */
  'hero-wide': { w: 2400, h: 800 },
  /** Event peek sheet from 640px up, where the frame is 2:1. */
  'peek-wide': { w: 2000, h: 1000 },
  /** Board grid cards (Discover + Local boards). 16:10 — the master frame. */
  board: { w: 1664, h: 1040 },
  /** Home rails, Saved, guides, promoter preview. 4:3. */
  card: { w: 1600, h: 1200 },
  /** Hot right now. 16:9. */
  featured: { w: 1920, h: 1080 },
  /** Guide rows. 1:1. Email row thumbs use the 4:3 card slot. */
  square: { w: 1000, h: 1000 },
  /** Round map pins. 1:1, composed inside the circle. */
  marker: { w: 512, h: 512 },
  /** Map popup. 5:2. */
  popup: { w: 1200, h: 480 },
  /** Community hub cards. 5:2. */
  band: { w: 1600, h: 640 },
  /** Open Graph / share image. 1200×630 at 2×. */
  og: { w: 2400, h: 1256 },
} as const

export type PlaceholderSlot = keyof typeof PLACEHOLDER_SLOTS

const SLUGS = new Set<string>([...PLACEHOLDER_SLUGS, ...EXTRA_HOLDING_SLUGS])

/** Names and slugs that are not already one of the file stems. */
const ALIAS: Record<string, HoldingSlug> = {
  arts: 'arts-culture',
  culture: 'arts-culture',
  theatre: 'arts-culture',
  theater: 'arts-culture',
  comedy: 'arts-culture',
  film: 'arts-culture',
  art: 'arts-culture',
  food: 'food-drink',
  drink: 'food-drink',
  dining: 'food-drink',
  market: 'markets',
  markets: 'markets',
  sport: 'sports',
  kids: 'family',
  children: 'family',
  health: 'wellness',
  fitness: 'wellness',
  yoga: 'wellness',
  club: 'nightlife',
  garage: 'community',
  warehouse: 'community',
  'warehouse-sales': 'community',
  'school-fundraisers': 'family',
  'farmers-markets': 'markets',
  'community-sport': 'sports',
  'community-events': 'community',
  'local-art': 'arts-culture',
  'workshops-classes': 'education',
  'fairs-festivals': 'community',
  'trivia-games': 'nightlife',
  'kids-family': 'family',
  // The sections' own display names (the board card tag; a saved Local
  // listing carries its section's short name as its category). Each maps
  // to the same scene its section key maps to above, so a Local listing
  // shows one picture on the board, in its peek and on Saved.
  'garage-sale': 'garage-sales',
  'warehouse-sale': 'community',
  'school-fete': 'family',
  'school-fetes': 'family',
  'pop-up': 'neighbourhood-popups',
  'pop-ups': 'neighbourhood-popups',
  'run-clubs-sport': 'sports',
  'charity-event': 'charity-events',
  'art-exhibitions': 'arts-culture',
  workshop: 'education',
  fair: 'community',
  'trivia-night': 'nightlife',
  'trivia-games-nights': 'nightlife',
  'dog-friendly-meetups': 'dog-friendly',
  // Legacy snapshot strings: saves made before the section-label change
  // carry the stored bucket's short or full label (LOCAL_CATEGORIES) as
  // their category. They must land on the same scenes, not the generic
  // fallback. ('Garage sale', 'Warehouse sale' and 'Warehouse sales' are
  // already covered above.)
  'market-pop-up': 'markets',
  'community-event': 'community',
  'garage-moving-sales': 'garage-sales',
  'markets-pop-up-shops': 'markets',
  'community-events-activities': 'community',
}

/**
 * The fallback is the neutral `generic` scene, never a specific scene
 * presented as if it were right: an unmapped category getting, say, the
 * market stall would be a silent wrong picture. The fallback is loud in
 * development instead — see fallbackSlug.
 */
const DEFAULT_SLUG: HoldingSlug = 'generic'

const warnedFallbacks = new Set<string>()

function fallbackSlug(raw: string): HoldingSlug {
  if (!warnedFallbacks.has(raw)) {
    warnedFallbacks.add(raw)
    console.warn(
      `[placeholders] no holding-art mapping for category "${raw || '(empty)'}" — using the generic scene. Add an alias or slug so this category gets its own art.`,
    )
  }
  return DEFAULT_SLUG
}

const slugifyTag = (value: string): string =>
  value.trim().toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/** subTags that mark a listing as a market, whichever of the two parent categories carries it. */
const MARKET_TAGS = new Set(['market', 'markets'])
/** Arts & Culture subTags that are stage performances, not gallery art. Film stays with arts-culture. */
const STAGE_TAGS = new Set(['theatre', 'dance', 'comedy', 'opera', 'circus', 'spoken-word'])

function resolveSlug(category?: string | null): HoldingSlug {
  const raw = (category ?? '').trim().toLowerCase()
  if (!raw) return fallbackSlug(raw)
  if (LOCAL_HOLDING.has(raw)) return raw as LocalHoldingSlug
  if (ALIAS[raw]) return ALIAS[raw]
  const slug = slugifyTag(raw)
  if (LOCAL_HOLDING.has(slug)) return slug as LocalHoldingSlug
  if (SLUGS.has(slug)) return slug as HoldingSlug
  if (ALIAS[slug]) return ALIAS[slug]
  return fallbackSlug(raw)
}

export function placeholderSlug(category?: string | null, subTags?: string[] | null): HoldingSlug {
  const base = resolveSlug(category)
  if (subTags?.length) {
    const tags = subTags.map(slugifyTag)
    // The only subTag-level scenes, per the 2026-12 taxonomy: a Market tag
    // on Food & Drink or Community is a market, not dinner or a meetup;
    // a stage tag on Arts & Culture is a performance, not a painter.
    if ((base === 'food-drink' || base === 'community') && tags.some((t) => MARKET_TAGS.has(t))) return 'markets'
    if (base === 'arts-culture' && tags.some((t) => STAGE_TAGS.has(t))) return 'stage'
  }
  return base
}

/** Site-relative path for one slot of a genre. */
export function placeholderPath(category?: string | null, slot: PlaceholderSlot = 'hero', subTags?: string[] | null): string {
  return `/placeholders/${placeholderSlug(category, subTags)}/${slot}.webp`
}

export function placeholderAbsolute(category: string | null | undefined, slot: PlaceholderSlot, origin: string, subTags?: string[] | null): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}${placeholderPath(category, slot, subTags)}`
}

/** A real http(s) picture, otherwise the genre holding image for the slot. */
export function eventPictureSrc(imageUrl: string | null | undefined, category: string | null | undefined, slot: PlaceholderSlot = 'hero', subTags?: string[] | null): string {
  if (imageUrl?.trim() && /^https?:\/\//i.test(imageUrl.trim())) return imageUrl.trim()
  return placeholderPath(category, slot, subTags)
}

/** True when the listing has its own picture, so the frame can stay a photo crop. */
export function hasListingPhoto(
  imageUrl?: string | null,
  variants?: { sizes?: Partial<Record<string, number[] | undefined>> } | null,
): boolean {
  // Asset-only is imageless everywhere: variants of an absent or
  // redacted picture never make the listing "have a photo", so
  // the frame stays a holding crop. Variants only count beside a
  // stored picture.
  void variants
  return !!imageUrl?.trim() && /^https?:\/\//i.test(imageUrl.trim())
}
