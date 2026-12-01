import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categoryPinHtml, categoryTint, CATEGORY_PIN_ANCHOR, CATEGORY_PIN_GLYPHS, CATEGORY_PIN_SIZE, eventPinHtml, MAP_ATTRIBUTION, MAP_STYLE_DARK, MAP_STYLE_LIGHT, vibeMapStyle } from './map-style'

test('the basemap uses OpenFreeMap stock styles and keeps attribution', () => {
  assert.equal(vibeMapStyle(false), MAP_STYLE_LIGHT)
  assert.equal(vibeMapStyle(true), MAP_STYLE_DARK)
  assert.equal(MAP_STYLE_LIGHT, 'https://tiles.openfreemap.org/styles/positron')
  assert.equal(MAP_STYLE_DARK, 'https://tiles.openfreemap.org/styles/dark')
  assert.match(MAP_ATTRIBUTION, /href="https:\/\/openfreemap.org"/)
  assert.match(MAP_ATTRIBUTION, /href="https:\/\/www\.openmaptiles\.org\/"/)
  assert.match(MAP_ATTRIBUTION, /href="https:\/\/www\.openstreetmap\.org\/copyright"/)
  assert.match(MAP_ATTRIBUTION, /OpenStreetMap<\/a> contributors/)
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

test('a promoted pin keeps its tier ring on the tile', () => {
  const gold = categoryPinHtml('Music', '#C2410C', 'GOLD')
  assert.match(gold, /se-marker-gold/)
  assert.match(gold, /border-color:#F5B700/)
  assert.match(gold, /M9 18V5l12-2v13/)
  const bronze = categoryPinHtml('Sports', '#15803D', 'BRONZE')
  assert.match(bronze, /se-marker-bronze/)
  assert.match(bronze, /border-color:#CD7F32/)
})

test('a pin with no category keeps the ? fallback on a brand-orange tile', () => {
  const html = categoryPinHtml(null, '#FF7A35')
  assert.match(html, />\?</)
  assert.match(html, /background-color:rgb\(255, 238, 229\)/)
  assert.match(html, /color:#FF7A35/)
})
