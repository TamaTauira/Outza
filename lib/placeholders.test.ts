import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { eventPictureSrc, hasListingPhoto, placeholderAbsolute, placeholderPath, placeholderSlug, EXTRA_HOLDING_SLUGS, LOCAL_HOLDING_SLUGS, PLACEHOLDER_SLOTS, PLACEHOLDER_SLUGS } from './placeholders'

test('category names map onto the ten holding-image folders, and unknown categories use the generic scene', () => {
  const expected: Record<string, string> = {
    Music: 'music',
    'Arts & Culture': 'arts-culture',
    Sports: 'sports',
    'Food & Drink': 'food-drink',
    Family: 'family',
    Nightlife: 'nightlife',
    Community: 'community',
    Business: 'business',
    Wellness: 'wellness',
    Education: 'education',
  }
  for (const [name, slug] of Object.entries(expected)) {
    assert.equal(placeholderSlug(name), slug)
    assert.equal(placeholderPath(name, 'hero'), `/placeholders/${slug}/hero.webp`)
    assert.equal(placeholderPath(name, 'hero-wide'), `/placeholders/${slug}/hero-wide.webp`)
    assert.equal(placeholderPath(name, 'card'), `/placeholders/${slug}/card.webp`)
    assert.equal(placeholderPath(name, 'square'), `/placeholders/${slug}/square.webp`)
  }
  assert.equal(placeholderSlug('theatre'), 'arts-culture')
  assert.equal(placeholderSlug('kids'), 'family')
  // Local sections: four have their own scene, the rest reuse a genre image.
  const local: Record<string, string> = {
    'neighbourhood-popups': 'neighbourhood-popups',
    'garage-sales': 'garage-sales',
    'dog-friendly': 'dog-friendly',
    'charity-events': 'charity-events',
    'farmers-markets': 'markets',
    markets: 'markets',
    'warehouse-sales': 'community',
    'community-events': 'community',
    'school-fundraisers': 'family',
    'community-sport': 'sports',
    'local-art': 'arts-culture',
    'workshops-classes': 'education',
    'fairs-festivals': 'community',
    'trivia-games': 'nightlife',
    'kids-family': 'family',
  }
  for (const [key, slug] of Object.entries(local)) assert.equal(placeholderSlug(key), slug, key)
  // Unrecognised and empty categories get the neutral generic scene, never
  // a specific scene presented as if it were the right one.
  assert.equal(placeholderSlug('something-else'), 'generic')
  assert.equal(placeholderSlug(null), 'generic')
  assert.equal(placeholderSlug(''), 'generic')
  assert.equal(PLACEHOLDER_SLUGS.length, 10)
  for (const slug of [...PLACEHOLDER_SLUGS, ...LOCAL_HOLDING_SLUGS, ...EXTRA_HOLDING_SLUGS]) {
    for (const slot of Object.keys(PLACEHOLDER_SLOTS)) {
      assert.equal(existsSync(`public/placeholders/${slug}/${slot}.webp`), true, `${slug}/${slot}`)
    }
  }
})

test('local section display names resolve to the same scenes as their section keys', () => {
  // A saved Local listing carries its section's short name (the board
  // card tag) as its category; the name must land on the section's scene,
  // not the generic fallback.
  const shorts: Record<string, string> = {
    'Garage sale': 'garage-sales',
    'Warehouse sale': 'community',
    'School fete': 'family',
    Market: 'markets',
    'Pop-up': 'neighbourhood-popups',
    'Run clubs & sport': 'sports',
    Community: 'community',
    'Charity event': 'charity-events',
    'Dog-friendly': 'dog-friendly',
    'Art & exhibitions': 'arts-culture',
    Workshop: 'education',
    Fair: 'community',
    'Trivia night': 'nightlife',
    'Kids & family': 'family',
  }
  for (const [name, slug] of Object.entries(shorts)) assert.equal(placeholderSlug(name), slug, name)
  // The full section labels resolve the same way.
  assert.equal(placeholderSlug('Pop-ups'), 'neighbourhood-popups')
  assert.equal(placeholderSlug('School fetes'), 'family')
  assert.equal(placeholderSlug('Trivia & games nights'), 'nightlife')
  assert.equal(placeholderSlug('Dog-friendly meetups'), 'dog-friendly')
  // Legacy snapshot strings (pre-section-label saves) land on scenes too:
  // the four LOCAL_CATEGORIES shorts and full labels.
  assert.equal(placeholderSlug('Market / pop-up'), 'markets')
  assert.equal(placeholderSlug('Community event'), 'community')
  assert.equal(placeholderSlug('Garage & moving sales'), 'garage-sales')
  assert.equal(placeholderSlug('Warehouse sales'), 'community')
  assert.equal(placeholderSlug('Markets & pop-up shops'), 'markets')
  assert.equal(placeholderSlug('Community events & activities'), 'community')
})

test('subTag hints pick the markets and stage scenes over their parent categories', () => {
  assert.equal(placeholderSlug('Food & Drink', ['Market']), 'markets')
  assert.equal(placeholderSlug('Community', ['Markets']), 'markets')
  assert.equal(placeholderSlug('Food & Drink', ['Dining Experience']), 'food-drink')
  assert.equal(placeholderSlug('Arts & Culture', ['Theatre']), 'stage')
  assert.equal(placeholderSlug('Arts & Culture', ['Dance']), 'stage')
  assert.equal(placeholderSlug('Arts & Culture', ['Comedy']), 'stage')
  assert.equal(placeholderSlug('Arts & Culture', ['Opera']), 'stage')
  assert.equal(placeholderSlug('Arts & Culture', ['Circus']), 'stage')
  assert.equal(placeholderSlug('Arts & Culture', ['Spoken Word']), 'stage')
  // Film and the gallery kinds stay with the painter.
  assert.equal(placeholderSlug('Arts & Culture', ['Film']), 'arts-culture')
  assert.equal(placeholderSlug('Arts & Culture', ['Exhibition']), 'arts-culture')
  // The hint only fires on its own parent categories.
  assert.equal(placeholderSlug('Music', ['Market']), 'music')
  assert.equal(placeholderSlug('Sports', ['Theatre']), 'sports')
  assert.equal(placeholderPath('Food & Drink', 'board', ['Market']), '/placeholders/markets/board.webp')
  assert.equal(placeholderPath('Arts & Culture', 'hero', ['Theatre']), '/placeholders/stage/hero.webp')
})

test('a missing picture uses the slot file, and emails get an absolute URL', () => {
  assert.equal(eventPictureSrc(null, 'Music', 'hero'), '/placeholders/music/hero.webp')
  assert.equal(eventPictureSrc(null, 'Music', 'popup'), '/placeholders/music/popup.webp')
  assert.equal(eventPictureSrc('https://cdn.example/a.jpg', 'Music', 'card'), 'https://cdn.example/a.jpg')
  assert.equal(placeholderAbsolute('Sports', 'og', 'https://outza-outza.vercel.app'), 'https://outza-outza.vercel.app/placeholders/sports/og.webp')
})

test('each holding slot is a distinct aspect, at the size the file is stored', () => {
  const aspects = new Set(Object.values(PLACEHOLDER_SLOTS).map((s) => `${s.w}x${s.h}`))
  assert.equal(aspects.size, Object.keys(PLACEHOLDER_SLOTS).length)
  assert.equal(PLACEHOLDER_SLOTS.hero.w / PLACEHOLDER_SLOTS.hero.h, 16 / 9)
  assert.equal(PLACEHOLDER_SLOTS['hero-wide'].w / PLACEHOLDER_SLOTS['hero-wide'].h, 3)
  assert.equal(PLACEHOLDER_SLOTS['peek-wide'].w / PLACEHOLDER_SLOTS['peek-wide'].h, 2)
  assert.equal(PLACEHOLDER_SLOTS.board.w / PLACEHOLDER_SLOTS.board.h, 16 / 10)
  assert.equal(PLACEHOLDER_SLOTS.card.w / PLACEHOLDER_SLOTS.card.h, 4 / 3)
  assert.equal(PLACEHOLDER_SLOTS.popup.w / PLACEHOLDER_SLOTS.popup.h, 5 / 2)
  assert.equal(PLACEHOLDER_SLOTS.og.w, 2400)
  assert.equal(PLACEHOLDER_SLOTS.og.h, 1256)
})

test('a listing photo is a real url or a processed variant, not a holding image', () => {
  assert.equal(hasListingPhoto(null, null), false)
  assert.equal(hasListingPhoto('https://cdn.example/a.jpg', null), true)
  assert.equal(hasListingPhoto(null, { sizes: { hero: [960, 1920] } }), false, 'asset-only is imageless')
  assert.equal(hasListingPhoto(null, { sizes: {} }), false)
})
