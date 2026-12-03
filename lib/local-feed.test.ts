import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseFeedPin, dedupeFeed, feedBlurb, feedPhoto, filterFeed, refineStoredSection, sectionCounts, sectionForLocal, type FeedItem } from './local-feed'

const row = (extra: Partial<FeedItem>): FeedItem => ({
  id: '1', title: 'Saturday garage sale', section: 'garage-sales', suburb: 'Newtown', city: 'Sydney',
  date: '2026-11-07', time: '08:00', isFree: true, price: 'Free', href: '/local/x', kind: 'local', ...extra,
})

test('a local sale and a community submission for the same day show once', () => {
  const merged = dedupeFeed([
    row({ id: 'local-1', kind: 'local', href: '/local/sale' }),
    row({ id: 'event-1', kind: 'community', href: '/events/sale', title: 'Saturday garage sale' }),
  ])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].kind, 'community')
  assert.equal(merged[0].href, '/events/sale')
})

test('different suburbs and sections stay separate', () => {
  const merged = dedupeFeed([
    row({ id: 'a', suburb: 'Newtown' }),
    row({ id: 'b', suburb: 'Glebe' }),
    row({ id: 'c', section: 'warehouse-sales', title: 'Sample sale' }),
  ])
  assert.equal(merged.length, 3)
})

test('local categories land in one neighbourhood section', () => {
  assert.equal(sectionForLocal({ category: 'GARAGE', title: 'Moving sale' }), 'garage-sales')
  assert.equal(sectionForLocal({ category: 'WAREHOUSE', title: 'Label sample sale' }), 'warehouse-sales')
  assert.equal(sectionForLocal({ category: 'MARKET', title: 'Eveleigh Farmers Market' }), 'farmers-markets')
  assert.equal(sectionForLocal({ category: 'MARKET', title: 'Oxford Street farmers market', description: 'A Saturday market with a dog-friendly policy.' }), 'farmers-markets')
  assert.equal(sectionForLocal({ category: 'MARKET', title: 'Le Marché-French market', description: 'Dog friendly. Live jazz.' }), 'farmers-markets')
  assert.equal(sectionForLocal({ category: 'MARKET', title: 'Night market' }), 'farmers-markets')
  assert.equal(sectionForLocal({ category: 'COMMUNITY', title: 'School fete', description: 'Sausage sizzle' }), 'school-fundraisers')
  assert.equal(sectionForLocal({ category: 'COMMUNITY', title: 'Park run club' }), 'community-sport')
  assert.equal(sectionForLocal({ category: 'COMMUNITY', title: 'Community Birding Group' }), 'community-events')
  assert.equal(sectionForLocal({ category: 'COMMUNITY', title: 'Dog walk picnic' }), 'dog-friendly')
  assert.equal(sectionForLocal({ category: 'COMMUNITY', title: 'Gallery open studio' }), 'local-art')
  assert.equal(sectionForLocal({ category: 'COMMUNITY', title: 'Christmas Pop-Up Photo Studio' }), 'neighbourhood-popups')
  assert.equal(sectionForLocal({ category: 'COMMUNITY', title: 'Charity appeal night' }), 'charity-events')
  assert.equal(sectionForLocal({ category: 'GARAGE', title: 'Christmas Cookie Swap - Sydney' }), 'community-events')
  assert.equal(sectionForLocal({ category: 'GARAGE', title: 'Saturday garage sale, Glebe' }), 'garage-sales')
  assert.equal(sectionForLocal({ category: 'GARAGE', title: 'Clothes swap' }), 'community-events')
  assert.equal(sectionForLocal({ category: 'GARAGE', title: 'Sydney Super Swap meet' }), 'farmers-markets')
  assert.equal(sectionForLocal({ category: 'GARAGE', title: 'Swap in the City drop-in' }), 'community-events')
})

test('the 2026-12 sections claim by title, with stated precedence', () => {
  const s = (title: string, description?: string) => sectionForLocal({ category: 'COMMUNITY', title, description })
  // The new sections claim their clusters by title.
  assert.equal(s('Trivia Night'), 'trivia-games')
  assert.equal(s('Thursday Night Trivia with Music Bingo'), 'trivia-games')
  assert.equal(s('Meet, Play, Connect - Board Games Night'), 'trivia-games')
  assert.equal(s('Community Playgroup'), 'kids-family')
  assert.equal(s('Teddy Bears Picnic in the Park'), 'kids-family')
  assert.equal(s('Family Fun Day'), 'kids-family')
  assert.equal(s('Community ESL Class'), 'workshops-classes')
  assert.equal(s('Pottery Workshop for Beginners'), 'workshops-classes')
  assert.equal(s('George Street Record Fair'), 'fairs-festivals')
  assert.equal(s('Twilight Food Fair'), 'fairs-festivals')
  // Precedence: format beats cause for trivia (a trivia fundraiser is trivia).
  assert.equal(s("Children's Hospital Foundation Trivia Night"), 'trivia-games')
  // Precedence: a dog event named in the title stays dog-friendly at a fair.
  assert.equal(s('Santa Paws Dog Parade at the Christmas Fair'), 'dog-friendly')
  // Precedence: kids named in the title beat the workshop they are doing.
  assert.equal(s('Kids Pottery Workshop'), 'kids-family')
  // Precedence: the activity beats the venue for workshops.
  assert.equal(s('Santa Sack Workshop at the Food Fair'), 'workshops-classes')
  // Precedence: the school rule still claims school-run events first.
  assert.equal(s('Riverside Primary School Fete and Fair'), 'school-fundraisers')
  // A school-holiday program is a family activity, not a school fundraiser.
  assert.equal(s('School Holiday Program: Circus Skills'), 'kids-family')
  // A passing mention in a description does not claim a new section.
  assert.equal(s('Community Christmas Concert', 'Bring the kids for a workshop after the show.'), 'community-events')
  // A title market still beats a fair: a market stays a market.
  assert.equal(s('Macleod Fair and Market'), 'farmers-markets')
  // A sample sale joins warehouse sales.
  assert.equal(s('Designer Sample Sale This Weekend'), 'warehouse-sales')
  // Precedence pinned for sport and art: the format beats the host club, and
  // a titled fair files as a fair even when its theme is art.
  assert.equal(s('Run Club Quiz Night'), 'trivia-games')
  assert.equal(s('South West Metro Pirates Trivia Night'), 'trivia-games')
  assert.equal(s('Mellow Art & Stationery Fair'), 'fairs-festivals')
  // A games day is not a games night.
  assert.equal(s('Community Games Day'), 'community-events')
  // Compound guards: the keywords doing double duty do not claim a section.
  // The FAIR title is the exact production string, curly apostrophe (U+2019)
  // and all — an ASCII respelling once let this guard pass its own test
  // while the real listing still misfiled.
  assert.equal(s('Fair Trade Coffee Morning'), 'community-events')
  assert.equal(s('Fair-Trade Coffee Morning'), 'community-events')
  assert.equal(s('FAIR’s ACCESS/IN @Mojos 2026'), 'community-events')
  assert.equal(s('Fair energy transitions in practice'), 'community-events')
  assert.equal(s("Children's Hospital Foundation Gala"), 'community-events')
  assert.equal(s('Children’s Hospital Gala'), 'community-events')
  assert.equal(s('Nine Lessons and Carols'), 'community-events')
  assert.equal(s('Nine Lessons & Carols Singalong'), 'community-events')
  assert.equal(s('World Class Brass Band'), 'community-events')
  assert.equal(s('World-Class Brass Band Concert'), 'community-events')
  assert.equal(s('A Class Act Theatre Show'), 'community-events')
  assert.equal(s('Class-Act Theatre Show'), 'community-events')
  assert.equal(s('Class of 2026 Reunion'), 'community-events')
  assert.equal(s('Class of ’26 Reunion'), 'community-events')
  assert.equal(s('Nine Lessons + Carols Service'), 'community-events')
  assert.equal(s('Sydney Children’s Hospitals Foundation Gala'), 'community-events')
  assert.equal(s('Fair–Trade Coffee Morning'), 'community-events')
  // The guards are narrow: strong triggers in the same title still claim.
  assert.equal(s("Children's Theatre Workshop"), 'kids-family')
  assert.equal(s("Children's Medical Centre Playgroup"), 'kids-family')
  assert.equal(s('World Class Pottery Workshop'), 'workshops-classes')
})

test('a stored pop-up tag gives way when the title is a market or a nature group', () => {
  assert.equal(refineStoredSection('neighbourhood-popups', 'Carriageworks Farmers Market', 'Produce every Saturday'), 'farmers-markets')
  assert.equal(refineStoredSection('neighbourhood-popups', 'Community Birding Group', 'A walk looking for birds'), 'community-events')
  assert.equal(refineStoredSection('neighbourhood-popups', 'Run Club for Her', 'Beginner run'), 'community-sport')
  assert.equal(refineStoredSection('community-events', 'Carriageworks Farmers Market', ''), 'farmers-markets')
  assert.equal(refineStoredSection('neighbourhood-popups', 'Saturday garage sale', ''), 'garage-sales')
  assert.equal(refineStoredSection('dog-friendly', 'Sunday pup picnic', ''), 'dog-friendly')
  assert.equal(refineStoredSection('garage-sales', 'Christmas Cookie Swap - Sydney', 'Bring a dozen biscuits'), 'community-events')
  assert.equal(refineStoredSection('garage-sales', 'Saturday garage sale', ''), 'garage-sales')
  // The 2026-12 sections refine like the older ones: a catch-all guess
  // upgrades to a titled new section; a deliberate tag stays.
  assert.equal(refineStoredSection('community-events', 'Trivia Night', ''), 'trivia-games')
  assert.equal(refineStoredSection('neighbourhood-popups', 'Kids Pottery Workshop', ''), 'kids-family')
  assert.equal(refineStoredSection('trivia-games', 'Trivia Night', ''), 'trivia-games')
  assert.equal(refineStoredSection('charity-events', 'Trivia Night', ''), 'charity-events')
})

test('pop-ups and markets claim by title only — description prose cannot file them', () => {
  const s = (title: string, description?: string, category = 'COMMUNITY') => sectionForLocal({ category, title, description })
  // The exact reported case: a permanent venue whose own description
  // mentions its seasonal pop-ups. Prose alone filed it as a pop-up until
  // 2026-12; the title earns Community events.
  assert.equal(
    s('The Grounds of Alexandria', 'Sydney’s famous garden café precinct: lush gardens, the Potting Shed, Garden Bar & BBQ and seasonal pop-ups and themed installations. Check the website for current activations.'),
    'community-events',
  )
  // A genuine pop-up names itself in the title.
  assert.equal(s('Monthly QVB Classical Pop-Up Concert'), 'neighbourhood-popups')
  assert.equal(s('Resonance Pop-Up Choir'), 'neighbourhood-popups')
  // Format beats cause for pop-ups too, as it does for trivia: a charity
  // pop-up dinner is a pop-up.
  assert.equal(s('Charity Pop-Up Dinner', 'All proceeds to the local food bank.'), 'neighbourhood-popups')
  // Inside the title block the format claims still beat the pop-up venue:
  // the activity beats the venue, and a dog named in the title stays
  // dog-friendly.
  assert.equal(s('Pop-Up Pottery Workshop'), 'workshops-classes')
  assert.equal(s('Pup Pop-Up Party'), 'dog-friendly')
  // A stall is a market fixture, not a pop-up signal.
  assert.equal(s('Christmas Stall', 'Our annual stall with cakes and jams.'), 'community-events')
  // Markets from prose alone no longer file the shelf either.
  assert.equal(s('Eat Street Northshore', 'A riverside food market with live music every Friday.'), 'community-events')
  assert.equal(s('Neighbourhood Food Night', 'Stalls and a farmers market in the hall.'), 'community-events')
  // A titled market still claims the shelf, and the stored MARKET bucket
  // still files a market whatever its prose says.
  assert.equal(s('Kirribilli Markets'), 'farmers-markets')
  assert.equal(sectionForLocal({ category: 'MARKET', title: 'Twilight Bazaar', description: 'Food and crafts.' }), 'farmers-markets')
  // Swap meets are title-led too: named in the title they file the shelf,
  // mentioned only in the description they do not.
  assert.equal(s('Annual Swap Meet'), 'farmers-markets')
  assert.equal(s('Neighbourhood Exchange Day', 'Our annual swap meet at the hall.'), 'community-events')
  assert.equal(s('Community Swap Day', 'Bring a plate; stalls down at the markets.'), 'community-events')
  // The refine path follows the same discipline: a stored pop-up tag on a
  // prose-only venue gives way to the title's reading.
  assert.equal(refineStoredSection('neighbourhood-popups', 'The Grounds of Alexandria', 'seasonal pop-ups and themed installations'), 'community-events')
  assert.equal(refineStoredSection('neighbourhood-popups', 'Monthly QVB Classical Pop-Up Concert', ''), 'neighbourhood-popups')
  // Deliberate asymmetry, pinned: a stored Pop-ups tag is re-derived
  // title-led even for community submissions, so a picnic tagged Pop-ups
  // whose title names no pop-up re-files by its title — while other
  // stored sections are trusted as tagged.
  assert.equal(refineStoredSection('neighbourhood-popups', 'Spring Picnic in the Park', 'A pop-up picnic with blankets and hampers'), 'community-events')
  assert.equal(refineStoredSection('farmers-markets', 'Spring Picnic in the Park', 'Blankets and hampers'), 'farmers-markets')
})

test('card blurbs use the listing text and stay short', () => {
  assert.equal(feedBlurb(''), null)
  assert.equal(feedBlurb('Too short'), null)
  assert.equal(feedBlurb('Saturday market on the corner.'), 'Saturday market on the corner.')
  const long = 'Fresh produce from local growers, plus coffee and flowers, every week beside the station while the weather holds and the growers still have boxes left to unpack.'
  const blurbed = feedBlurb(long)
  assert.ok(blurbed && blurbed.length <= 161)
  assert.match(blurbed!, /…$/)
})

test('only a real picture URL is a listing photo', () => {
  assert.equal(feedPhoto([null, '', '/placeholders/community/card.webp']), null)
  assert.equal(feedPhoto([null, 'https://cdn.example/photo.webp']), 'https://cdn.example/photo.webp')
})

test('school listings stay on the suburb pin', () => {
  const street = { lat: -33.87, lng: 151.21 }
  const suburb = { lat: -33.89, lng: 151.18 }
  assert.deepEqual(chooseFeedPin('school-fundraisers', street, suburb), suburb)
  // A kids-family listing sited at a named school keeps the suburb pin too.
  assert.deepEqual(chooseFeedPin('kids-family', street, suburb, 'School Holiday Workshop at Riverside Primary'), suburb)
  assert.deepEqual(chooseFeedPin('kids-family', street, suburb, 'Teddy Bears Picnic in the Park'), street)
  assert.deepEqual(chooseFeedPin('garage-sales', street, suburb), street)
  assert.deepEqual(chooseFeedPin('garage-sales', { lat: 0, lng: 0 }, suburb), suburb)
  assert.equal(chooseFeedPin('dog-friendly', null, { lat: null, lng: null }), null)
})

test('filters and counts use the merged list', () => {
  const items = dedupeFeed([
    row({ id: 'a' }),
    row({ id: 'b', section: 'dog-friendly', title: 'Pup picnic', suburb: 'Glebe' }),
  ])
  assert.equal(filterFeed(items, { section: 'dog-friendly' }).length, 1)
  assert.equal(filterFeed(items, { suburb: 'newtown' }).length, 1)
  assert.equal(filterFeed(items, { suburb: 'New' }).length, 0)
  assert.deepEqual(sectionCounts(items), { 'garage-sales': 1, 'dog-friendly': 1 })
})

test('a multi-pick of types is the union of the picked sections, never the intersection', () => {
  const items = dedupeFeed([
    row({ id: 'g', section: 'garage-sales' }),
    row({ id: 'm', section: 'farmers-markets', title: 'Saturday markets' }),
    row({ id: 'd', section: 'dog-friendly', title: 'Pup picnic', suburb: 'Glebe' }),
  ])
  // Two picked types show both types' listings and nothing else — the
  // board's category multi-select semantics on the Local feed.
  assert.deepEqual(filterFeed(items, { sections: ['garage-sales', 'farmers-markets'] }).map((i) => i.id), ['g', 'm'])
  // The single-pick form and the one-element list agree.
  assert.deepEqual(filterFeed(items, { section: 'garage-sales' }).map((i) => i.id), filterFeed(items, { sections: ['garage-sales'] }).map((i) => i.id))
  // An empty pick is no filter at all.
  assert.equal(filterFeed(items, { sections: [] }).length, 3)
  // The union still composes with the other facets.
  assert.deepEqual(filterFeed(items, { sections: ['garage-sales', 'dog-friendly'], suburb: 'glebe' }).map((i) => i.id), ['d'])
})

test('the free and LGBTIQ+ toggles narrow the feed on the item flags', () => {
  const items = dedupeFeed([
    row({ id: 'f', isFree: true }),
    row({ id: 'p', isFree: false, title: 'Ticketed sale' }),
    row({ id: 'q', section: 'community-events', title: 'Queer social', isLGBTI: true }),
  ])
  // dedupeFeed returns the feed title-sorted (Queer social before
  // Saturday garage sale), so the free subset keeps that order.
  assert.deepEqual(filterFeed(items, { isFree: true }).map((i) => i.id), ['q', 'f'])
  // Only an explicit true survives the LGBTIQ+ toggle: listings without
  // the flag (undefined) are excluded, never guessed in.
  assert.deepEqual(filterFeed(items, { isLGBTI: true }).map((i) => i.id), ['q'])
  assert.equal(filterFeed(items, {}).length, 3)
})
