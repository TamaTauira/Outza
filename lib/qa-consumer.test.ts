import assert from 'node:assert/strict'
import { test } from 'node:test'
import { interpretQuery, keywordRelaxAllowed } from './ai-search-parse'
import { listSpan } from './board'
import { resolveBoardCity } from './city-pref'
import { guestItineraryLands, itineraryStorageKey } from './itinerary-scope'
import { classifyCategory, refineStoredCategory } from './categories'

const TODAY = '2026-10-29'

test('board city follows that person’s own pick, then the device pick, then the account', () => {
  // A stored device pick is adopted ahead of the account home city: it is
  // the most recent explicit choice on the device, and ignoring it while
  // writing a fallback over it destroyed people's picks (E2E-13 fix-up).
  assert.equal(resolveBoardCity({ signedIn: true, homeCity: 'Melbourne', guestCity: 'Sydney' }), 'Sydney')
  assert.equal(resolveBoardCity({ signedIn: true, homeCity: 'Melbourne', guestCity: null }), 'Melbourne')
  assert.equal(resolveBoardCity({ signedIn: true, userCity: 'Brisbane', homeCity: 'Sydney', guestCity: 'Perth' }), 'Brisbane')
  assert.equal(resolveBoardCity({ signedIn: true, urlCity: 'Darwin', userCity: 'Brisbane', homeCity: 'Sydney' }), 'Darwin')
  assert.equal(resolveBoardCity({ signedIn: false, guestCity: 'Darwin', homeCity: 'Sydney' }), 'Darwin')
  assert.equal(resolveBoardCity({ signedIn: false }), 'Sydney')
})

test('a date range is the span the board and search load', () => {
  const range = listSpan('2026-11-07', '2026-11-01', '2026-11-30')
  assert.deepEqual(range, { from: '2026-11-01', to: '2026-11-30', spanning: true })
  const day = listSpan('2026-11-07', '', '')
  assert.deepEqual(day, { from: '2026-11-07', to: '2026-11-07', spanning: false })
})

test('itinerary storage is per account; guest stops land on sign-in and sign-out clears nothing', () => {
  assert.equal(itineraryStorageKey(null), 'outza-itinerary-v1:guest')
  assert.notEqual(itineraryStorageKey('a'), itineraryStorageKey('b'))
  assert.equal(itineraryStorageKey('a').includes('user:a'), true)
  // B10 (R-40): binding an account other than the one already bound lands
  // the device's guest stops in it. Signing out clears nothing — the
  // account's plan lives on the account.
  assert.equal(guestItineraryLands(null, 'a'), true)
  assert.equal(guestItineraryLands('a', null), false)
  assert.equal(guestItineraryLands('a', 'b'), true)
  assert.equal(guestItineraryLands('a', 'a'), false)
  assert.equal(guestItineraryLands(null, null), false)
})

test('near me is location-aware and gibberish is not relaxed into the board city', () => {
  const near = interpretQuery('free events near me', TODAY)
  assert.equal(near.nearMe, true)
  assert.equal(near.isFree, true)
  assert.equal(near.city, '')
  assert.equal(keywordRelaxAllowed(near), false)

  const junk = interpretQuery('zzzqqqasdf', TODAY)
  assert.equal(junk.nearMe, false)
  assert.ok(junk.keywords.includes('zzzqqqasdf'))
  assert.equal(keywordRelaxAllowed(junk), false)

  const named = interpretQuery('jazz in Melbourne tonight', TODAY)
  assert.equal(named.city, 'Melbourne')
  assert.equal(named.nearMe, false)
})

test('obvious mistags leave Music, Nightlife, Wellness and Film', () => {
  assert.equal(classifyCategory("Disney's The Lion King", 'A musical', ['Music']).category, 'Arts & Culture')
  assert.equal(classifyCategory('Probus Club Morning Tea', 'A social morning for members', []).category, 'Community')
  assert.equal(classifyCategory('Best Seller Book Club', 'Monthly meeting', []).category, 'Community')
  assert.equal(classifyCategory('Melbourne Cup Lunch', 'Watch the race', []).category, 'Sports')

  const rugby = refineStoredCategory({ title: 'RLWC26 Australia v New Zealand', description: 'Rugby league', category: 'Wellness', subTags: ['Health'] })
  assert.equal(rugby?.category, 'Sports')

  const roadshow = refineStoredCategory({ title: 'NAOS Investor Roadshow', description: 'Shareholder briefing', category: 'Community', subTags: ['Market'] })
  assert.equal(roadshow?.category, 'Business')

  const shoot = refineStoredCategory({ title: 'Harbour photo shoot', description: 'Bring your camera', category: 'Arts & Culture', subTags: ['Film'] })
  assert.equal(shoot?.subTags.includes('Film'), false)
  assert.equal(shoot?.subTags.includes('Photography'), true)
})
