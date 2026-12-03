import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { categoryPinHtml, categoryTint, CATEGORY_PIN_ANCHOR, CATEGORY_PIN_GLYPHS, CATEGORY_PIN_SIZE, eventPinHtml, MAP_ATTRIBUTION, MAP_STYLE_DARK, MAP_STYLE_LIGHT, vibeMapStyle } from './map-style'
import { TIERS, tierDef } from './tiers'

test('the basemap uses OpenFreeMap and keeps attribution', () => {
  assert.equal(vibeMapStyle(false), MAP_STYLE_LIGHT)
  assert.equal(vibeMapStyle(true), MAP_STYLE_DARK)
  assert.equal(MAP_STYLE_LIGHT, 'https://tiles.openfreemap.org/styles/positron')
  assert.match(MAP_ATTRIBUTION, /href="https:\/\/openfreemap.org"/)
  assert.match(MAP_ATTRIBUTION, /href="https:\/\/www\.openmaptiles\.org\/"/)
  assert.match(MAP_ATTRIBUTION, /href="https:\/\/www\.openstreetmap\.org\/copyright"/)
  assert.match(MAP_ATTRIBUTION, /OpenStreetMap<\/a> contributors/)
})

test('the dark basemap is our own style on the same OpenFreeMap tiles, with the corrected palette', () => {
  // The stock OpenFreeMap dark style painted its background rgb(12,12,12)
  // and its land, roads and water within a point or two of it, so the dark
  // map rendered as a black void. The dark style is ours now (owner-approved
  // Option 1, 2026-12-03): same free, keyless tile service, corrected palette.
  assert.equal(MAP_STYLE_DARK.version, 8)
  const sources = MAP_STYLE_DARK.sources as Record<string, { url?: string }>
  assert.equal(sources.openmaptiles?.url, 'https://tiles.openfreemap.org/backup_planet')
  assert.match(String(MAP_STYLE_DARK.glyphs), /^https:\/\/tiles\.openfreemap\.org\/fonts\//)
  assert.match(String(MAP_STYLE_DARK.sprite), /^https:\/\/tiles\.openfreemap\.org\/sprites\//)
  const paint = (id: string) =>
    (MAP_STYLE_DARK.layers.find((l) => l.id === id) as { paint?: Record<string, unknown> } | undefined)?.paint ?? {}
  assert.equal(paint('background')['background-color'], '#0d1114')
  assert.equal(paint('water')['fill-color'], '#1c2f42')
  assert.equal(paint('landuse_residential')['fill-color'], '#161b20')
  assert.equal(paint('landcover_wood')['fill-color'], '#182420')
  assert.equal(paint('landuse_park')['fill-color'], '#182420')
  assert.equal(paint('building')['fill-color'], '#1e242a')
  assert.equal(paint('building')['fill-outline-color'], '#30363d')
  assert.equal(paint('highway_minor')['line-color'], '#2c333a')
  assert.equal(paint('highway_major_inner')['line-color'], '#4b545e')
  assert.equal(paint('highway_motorway_inner')['line-color'], '#66707b')
  assert.equal(paint('highway_motorway_casing')['line-color'], '#05070a')
  assert.equal(paint('place_city')['text-color'], '#aeb8c0')
  assert.equal(paint('water_name')['text-color'], '#7e97a8')
  assert.equal(paint('boundary_country_z5-')['line-color'], '#595959')
  // The rest of the palette's reach, so no layer family can silently drift
  // back to the stock near-black values either.
  assert.equal(MAP_STYLE_DARK.layers.length, 47)
  assert.equal(paint('waterway')['line-color'], '#1c2f42')
  assert.equal(paint('railway')['line-color'], '#2c333a')
  assert.equal(paint('railway_dashline')['line-color'], '#0d1114')
  assert.equal(paint('aeroway-runway')['line-color'], '#4b545e')
  assert.equal(paint('aeroway-taxiway')['line-color'], '#2c333a')
  assert.equal(paint('road_pier')['line-color'], '#2c333a')
  assert.equal(paint('highway_path')['line-color'], '#2c333a')
  assert.equal(paint('highway_major_casing')['line-color'], '#05070a')
  assert.equal(paint('highway_name_other')['text-color'], '#aeb8c0')
  assert.equal(paint('highway_name_motorway')['text-color'], '#aeb8c0')
  assert.equal(paint('place_suburb')['text-color'], '#aeb8c0')
  assert.equal(paint('place_country_major')['text-color'], '#aeb8c0')
  assert.equal(paint('boundary_state')['line-color'], '#595959')
})

test('the event pin is an orange teardrop', () => {
  const html = eventPinHtml('#FF7A35', 'A')
  assert.match(html, /#FF7A35/)
  assert.match(html, />A</)
  assert.match(html, /class="se-pin"/)
})

test('the category tint is the category colour blended 13% over white', () => {
  assert.equal(categoryTint('#6D28D9'), 'rgb(236, 227, 250)')
  assert.equal(categoryTint('#C2410C'), 'rgb(247, 230, 223)')
  assert.equal(categoryTint('#FF7A35'), 'rgb(255, 238, 229)')
})

test('the category pin is the home-page tile: 30px tinted square, 19px glyph in the category colour', () => {
  const html = categoryPinHtml('Music', '#C2410C')
  assert.equal(CATEGORY_PIN_SIZE, 30)
  assert.deepEqual(CATEGORY_PIN_ANCHOR, [15, 15])
  assert.match(html, /class="se-marker se-marker-tile"/)
  assert.match(html, /width:30px;height:30px/)
  assert.match(html, /background-color:rgb\(247, 230, 223\)/)
  assert.match(html, /color:#C2410C/)
  assert.match(html, /border-color:#fff/)
  assert.match(html, /width="19" height="19"/)
  assert.match(html, /stroke="currentColor"/)
  // The Music glyph, exactly as the category chips render it.
  assert.match(html, /M9 18V5l12-2v13/)
  // No letter pin remains: the tile carries a glyph, not the category initial.
  assert.doesNotMatch(html, />M</)
})

test('every catalogue category has a pin glyph', () => {
  const names = ['Music', 'Arts & Culture', 'Sports', 'Food & Drink', 'Family', 'Nightlife', 'Community', 'Business', 'Wellness', 'Education']
  assert.deepEqual(Object.keys(CATEGORY_PIN_GLYPHS).sort(), [...names].sort())
  for (const name of names) {
    const html = categoryPinHtml(name, '#1D4ED8')
    assert.match(html, /<svg/)
    assert.doesNotMatch(html, />\?</)
  }
})

test('a promoted pin is the same tile with a 3px ring in the tier colour', () => {
  const html = categoryPinHtml('Music', '#C2410C', { color: '#CD7F32' })
  assert.match(html, /class="se-marker se-marker-tile"/)
  assert.match(html, /width:30px;height:30px/)
  assert.match(html, /background-color:rgb\(247, 230, 223\)/)
  assert.match(html, /color:#C2410C/)
  assert.match(html, /border-color:#CD7F32;border-width:3px/)
  // No halo: Boost and Spotlight keep the tile's base shadow.
  assert.doesNotMatch(html, /box-shadow/)
})

test('the Headliner pin adds the gold halo over the tile shadow', () => {
  const html = categoryPinHtml('Music', '#C2410C', { color: '#F5B700', halo: true })
  assert.match(html, /border-color:#F5B700;border-width:3px/)
  assert.match(html, /box-shadow:0 0 0 6px rgba\(245,183,0,\.28\), 0 6px 18px rgba\(0,0,0,\.3\)/)
})

test('the Boost pin rings in its pale silver-grey', () => {
  const html = categoryPinHtml('Music', '#C2410C', { color: '#C0C7D1' })
  assert.match(html, /border-color:#C0C7D1;border-width:3px/)
  assert.doesNotMatch(html, /box-shadow/)
})

test('every tier definition colour rings its own pin, and the tier colours are the pinned ones', () => {
  // The map reads ring colours from lib/tiers; pin the table itself so
  // a silent colour change there fails here, not on the live map.
  assert.equal(tierDef('SILVER')?.color, '#C0C7D1')
  assert.equal(tierDef('BRONZE')?.color, '#CD7F32')
  assert.equal(tierDef('GOLD')?.color, '#F5B700')
  for (const def of TIERS) {
    const html = categoryPinHtml('Music', '#C2410C', { color: def.color, halo: def.key === 'GOLD' })
    assert.match(html, new RegExp(`border-color:${def.color};border-width:3px`))
    if (def.key === 'GOLD') assert.match(html, /box-shadow:/)
    else assert.doesNotMatch(html, /box-shadow/)
  }
})

test('a malformed tier colour falls back to the plain tile, halo and all suppressed', () => {
  const html = categoryPinHtml('Music', '#C2410C', { color: 'gold', halo: true })
  assert.match(html, /border-color:#fff/)
  assert.doesNotMatch(html, /border-width:3px/)
  assert.doesNotMatch(html, /box-shadow/)
})

test('the map wires tier rings from the tier definitions, halo on GOLD only', () => {
  const mapView = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
  assert.match(mapView, /import \{ popupTierChip, tierDef \} from '@\/lib\/tiers'/)
  assert.match(mapView, /tierDef\(tier\)/)
  assert.match(mapView, /halo: tier === 'GOLD'/)
})

test('a pin with no category carries the Sparkles fallback on a brand-orange tile', () => {
  const html = categoryPinHtml(null, '#FF7A35')
  assert.doesNotMatch(html, />\?</)
  assert.match(html, /<svg/)
  // The Sparkles glyph, exactly as the category chips render it.
  assert.match(html, /M9\.937 15\.5/)
  assert.match(html, /background-color:rgb\(255, 238, 229\)/)
  assert.match(html, /color:#FF7A35/)
  // A stored name outside the catalogue gets the same fallback.
  const unknown = categoryPinHtml('Not A Category', '#FF7A35')
  assert.doesNotMatch(unknown, />\?</)
  assert.match(unknown, /M9\.937 15\.5/)
})
