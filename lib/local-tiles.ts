/**
 * Approved VibePeep scene art for Local category shortcuts.
 * Licence: owned by VibePeep. Generated, and approved for these tiles.
 * Files: public/local-tiles/<name>.webp (800x640) and <name>-480.webp —
 * centre 5:4 crops of the approved holding scenes, so the 5:4 tile frame
 * shows them exactly as composed (workshops-classes uses a balanced offset
 * crop so its two edge mascots are clipped evenly). The warehouse-sales
 * tile serves its approved scene file itself at both sizes.
 */
export interface LocalTile {
  /** Real community section key. Selecting the shortcut filters this section. */
  key: string
  label: string
  alt: string
  src: string | null
  srcSmall: string | null
  /** Shown in the first row. The rest sit behind See all. */
  primary: boolean
}

const art = (file: string) => ({
  src: `/local-tiles/${file}.webp`,
  srcSmall: `/local-tiles/${file}-480.webp`,
})

export const LOCAL_TILES: LocalTile[] = [
  { key: 'garage-sales', label: 'Garage sales', primary: true, alt: 'VibePeep’s mascots running a garage sale from trestle tables on the driveway of a Queenslander house.', ...art('garage-sales') },
  { key: 'farmers-markets', label: 'Markets', primary: true, alt: 'VibePeep’s mascots at a market stall with produce crates and honey jars under the market sheds.', ...art('markets') },
  { key: 'school-fundraisers', label: 'School fetes', primary: true, alt: 'VibePeep’s mascots at a school fete cake stall with cupcakes and lamingtons under bunting.', ...art('school-fetes') },
  { key: 'charity-events', label: 'Charity events', primary: true, alt: 'VibePeep’s mascots running a sausage sizzle with a donation jar outside the surf club.', ...art('charity-events') },
  { key: 'neighbourhood-popups', label: 'Pop-ups', primary: true, alt: 'VibePeep’s mascots browsing a laneway pop-up shop with a plant stall and a clothing rack.', ...art('neighbourhood-popups') },
  { key: 'community-sport', label: 'Run clubs & sport', primary: true, alt: 'VibePeep’s mascots playing soccer under the floodlights at the stadium.', ...art('sports') },
  { key: 'kids-family', label: 'Kids & family', primary: false, alt: 'VibePeep’s mascots at a beachside playground picnic, two small mascots with a kite and a red balloon.', ...art('family') },
  { key: 'warehouse-sales', label: 'Warehouse sales', primary: false, alt: 'VibePeep’s mascots behind a trestle table of folded clothes at a warehouse sale.', src: '/local-tiles/warehouse-sales.webp', srcSmall: '/local-tiles/warehouse-sales.webp' },
  { key: 'dog-friendly', label: 'Dog-friendly', primary: false, alt: 'VibePeep’s mascots on the beach with a corgi and a pug in front of colourful bathing boxes.', ...art('dog-friendly') },
  { key: 'local-art', label: 'Art & exhibitions', primary: false, alt: 'VibePeep’s mascots painting at an easel on the steps of the art gallery.', ...art('arts-culture') },
  { key: 'community-events', label: 'Community events', primary: false, alt: 'VibePeep’s mascots sharing a picnic under the fig trees by the rotunda.', ...art('community') },
  { key: 'trivia-games', label: 'Trivia & games nights', primary: false, alt: 'VibePeep’s mascots playing pub trivia around a wooden table, answer sheets and pencils out, while one mascot reads the questions into a microphone.', ...art('trivia-games') },
  { key: 'workshops-classes', label: 'Workshops & classes', primary: false, alt: 'VibePeep’s mascots shaping clay at pottery wheels around a studio workbench, shelves of terracotta pots behind them.', ...art('workshops-classes') },
  { key: 'fairs-festivals', label: 'Fairs & festivals', primary: false, alt: 'VibePeep’s mascots at a street fair with striped stalls and bunting, one holding an ice-cream cone and another a red balloon, a ferris wheel behind them.', ...art('fairs-festivals') },
]

export const LOCAL_TILE_LICENCE = 'Owned by VibePeep. Generated scene art, approved for these category tiles.'

export const localTileFor = (section: string | null | undefined) => LOCAL_TILES.find((tile) => tile.key === section) ?? null

/**
 * Homepage corner buttons. Each opens the Local board filtered on the
 * section the button names; the board filter works for any section key,
 * including sections whose rail tile arrived later (workshops).
 */
export const CORNER_LOCAL_CATEGORY: Record<string, string> = {
  'garage-sales': 'garage-sales',
  'neighbourhood-popups': 'neighbourhood-popups',
  'school-fundraisers': 'school-fundraisers',
  'community-sport': 'community-sport',
  'farmers-markets': 'farmers-markets',
  workshops: 'workshops-classes',
}

export function localCategoryPath(cornerKey: string): string {
  const category = CORNER_LOCAL_CATEGORY[cornerKey] ?? cornerKey
  return `/local?category=${encodeURIComponent(category)}`
}

export const primaryTiles = () => LOCAL_TILES.filter((tile) => tile.primary)
export const moreTiles = () => LOCAL_TILES.filter((tile) => !tile.primary)
