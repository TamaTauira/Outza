import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sourceVolumeSignal, sweepRunFromLog, volumeDropDetail } from './source-health'
import { isPartialRefresh } from './refresh-plan'
import { cityFromPlace } from './venue-city'
import { toSydneyParts } from './event-store-parts'
import {
  featuredSlice,
  featuredSlotAfter,
  humanitixAuShardUrls,
  humanitixCarouselUrls,
  humanitixEventUrlFromHref,
  humanitixEventUrlsFromShard,
  humanitixImageUrl,
  humanitixDataIsNotFound,
  humanitixIsOnline,
  humanitixListingsFromJson,
  humanitixListingsFromPayload,
  humanitixOriginalImage,
  humanitixPlainText,
  humanitixResume,
  orderHumanitixUrls,
  slugEventDate,
} from './humanitix-refresh'

const TODAY = '2026-11-11'

test('sitemap shards skip ticket URLs and non-AU files', () => {
  const index = `<?xml version="1.0"?><sitemapindex>
    <sitemap><loc>https://events.humanitix.com/sitemaps/sitemap-au-0.xml</loc></sitemap>
    <sitemap><loc>https://events.humanitix.com/sitemaps/sitemap-au-5.xml</loc></sitemap>
    <sitemap><loc>https://events.humanitix.com/sitemaps/sitemap-us-0.xml</loc></sitemap>
    <sitemap><loc>https://events.humanitix.com/sitemaps/sitemap-nz-0.xml</loc></sitemap>
  </sitemapindex>`
  assert.deepEqual(humanitixAuShardUrls(index), [
    'https://events.humanitix.com/sitemaps/sitemap-au-0.xml',
    'https://events.humanitix.com/sitemaps/sitemap-au-5.xml',
  ])
  const shard = `<?xml version="1.0"?><urlset>
    <url><loc>https://events.humanitix.com/beef13nov</loc></url>
    <url><loc>https://events.humanitix.com/beef13nov/tickets</loc></url>
    <url><loc>https://events.humanitix.com/host/rolling-sets-festival</loc></url>
    <url><loc>https://events.humanitix.com/workshop-12-november-2026</loc></url>
  </urlset>`
  assert.deepEqual(humanitixEventUrlsFromShard(shard), [
    'https://events.humanitix.com/beef13nov',
    'https://events.humanitix.com/workshop-12-november-2026',
  ])
})

test('carousel cards are the primary button link, not the card title', () => {
  const urls = humanitixCarouselUrls([
    {
      cardTitle: 'The Business Show Australia 2026',
      primaryButtonHref: 'https://events.humanitix.com/the-business-show-australia-2026?hxref=srf%3Afcl&hxchl=mkt-loc',
    },
    { cardTitle: 'Tickets for good', primaryButtonHref: 'https://humanitix.com/for-hosts?hxchl=mkt-loc' },
    { cardTitle: 'A host page', primaryButtonHref: 'https://events.humanitix.com/host/rolling-sets-festival' },
    { cardTitle: 'Checkout only', primaryButtonHref: 'https://events.humanitix.com/beef13nov/tickets' },
    { cardTitle: 'Same show again', primaryButtonHref: 'https://events.humanitix.com/the-business-show-australia-2026' },
  ])
  assert.deepEqual(urls, ['https://events.humanitix.com/the-business-show-australia-2026'])
  assert.equal(humanitixEventUrlFromHref('https://events.humanitix.com/beef13nov'), 'https://events.humanitix.com/beef13nov')
})

test('soonest slug dates are crawled before the rest of the sitemap', () => {
  assert.equal(slugEventDate('beef13nov', TODAY), '2026-11-13')
  assert.equal(slugEventDate('workshop-12-november-2026', TODAY), '2026-11-12')
  assert.equal(slugEventDate('the-business-show-australia-2026', TODAY), null)
  assert.equal(slugEventDate('10-maybe-later', TODAY), null)
  assert.equal(slugEventDate('connector-brisbane-tuesday-10th-november-2026', TODAY), '2026-11-10')
  assert.equal(slugEventDate('november-2026-conference', TODAY), null)
  const ordered = orderHumanitixUrls([
    'https://events.humanitix.com/some-undated-show',
    'https://events.humanitix.com/beef13nov',
    'https://events.humanitix.com/festival-25-march-2027',
    'https://events.humanitix.com/workshop-12-november-2026',
    'https://events.humanitix.com/beef13nov',
  ], TODAY)
  assert.deepEqual(ordered, [
    'https://events.humanitix.com/workshop-12-november-2026',
    'https://events.humanitix.com/beef13nov',
    'https://events.humanitix.com/some-undated-show',
    'https://events.humanitix.com/festival-25-march-2027',
  ])
})

test('the sitemap cursor resumes and a finished sweep starts again', () => {
  assert.deepEqual(humanitixResume(0, 100), { index: 0, continuation: false, done: false })
  assert.deepEqual(humanitixResume(73, 100), { index: 73, continuation: true, done: false })
  assert.deepEqual(humanitixResume(100, 100), { index: 0, continuation: true, done: true })
  assert.deepEqual(featuredSlice(19, 2, 20), [19, 0])
  assert.equal(featuredSlotAfter(19, 2, 20), 1)
  assert.equal(featuredSlotAfter(0, 0, 20), 0)
})

test('an open Humanitix sweep is not a volume or fault drop', () => {
  const open = sourceVolumeSignal(
    [sweepRunFromLog(79, null)],
    { events: 30, continuation: false, more: true, unmarked: false },
  )
  assert.equal(open.signal, null)

  const finished = sourceVolumeSignal(
    [
      sweepRunFromLog(40, '[sweep:continued+more]'),
      sweepRunFromLog(120, '[sweep:more]'),
      sweepRunFromLog(79, null),
    ],
    { events: 50, continuation: true, more: false, unmarked: false },
  )
  assert.equal(finished.signal, null)
  assert.equal(finished.comparison.comparable, true)
  assert.equal(finished.comparison.currentTotal, 210)
  assert.equal(finished.comparison.previousTotal, 79)
  assert.match(volumeDropDetail('Humanitix', 'drop', finished.comparison), /full sweep/)

  const shrunk = sourceVolumeSignal(
    [
      sweepRunFromLog(50, '[sweep:continued]'),
      sweepRunFromLog(160, '[sweep:more]'),
    ],
    { events: 20, continuation: false, more: false, unmarked: false },
  )
  assert.equal(shrunk.signal, 'drop')
  assert.equal(shrunk.comparison.previousTotal, 210)
  assert.equal(shrunk.comparison.currentTotal, 20)
  assert.equal(isPartialRefresh('Humanitix: time budget reached after saving 40 events'), true)
  assert.equal(isPartialRefresh('Humanitix: Humanitix sitemap was unavailable'), false)
})

test('a Humanitix event page keeps the full description, image, price, and Sydney time', () => {
  const body = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/humanitix-beef-data.json'), 'utf8')
  const listings = humanitixListingsFromJson(body)
  assert.equal(listings.length, 1)
  const event = listings[0]
  assert.equal(event.slug, 'beef13nov')
  assert.equal(event.title, 'BEEFCAKE Leather 🥩 Sydney @ Trough X')
  assert.match(event.description ?? '', /Ready to play harder/)
  assert.match(event.description ?? '', /DRESS CODE/)
  assert.equal(event.imageUrl, 'https://images.humanitix.com/i/d75b8bae-66a2-454b-9bff-8d899854fc79.png@original')
  assert.deepEqual(event.prices, [35, 45, 55])
  assert.equal(event.venueName, 'Trough X')
  assert.match(event.venueAddress ?? '', /273 Crown St/)
  const when = toSydneyParts(event.start, 'Australia/Sydney')
  assert.equal(when.date, '2026-11-13')
  assert.equal(when.time, '21:00')
  const end = event.end ? toSydneyParts(event.end, 'Australia/Sydney') : null
  assert.equal(end?.date, '2026-11-14')
  assert.equal(end?.time, '04:00')
  assert.equal(cityFromPlace({
    name: event.venueName,
    address: event.venueAddress,
    locality: event.locality,
    region: event.region,
    postcode: event.postcode,
    lat: event.lat,
    lng: event.lng,
  })?.name, 'Sydney')
  assert.equal(event.passed, false)
  assert.equal(event.listed, true)
  assert.ok((event.description ?? '').length > 600)
})

test('a Humanitix banner handle is kept as the original asset', () => {
  assert.equal(
    humanitixImageUrl({ bannerImage: { handle: 'pace-run.png' } }, null),
    'https://images.humanitix.com/i/pace-run.png@original',
  )
  assert.equal(
    humanitixImageUrl({ images: { banner: { src: 'https://images.humanitix.com/i/abc.png@seo-500.jpg' } } }, null),
    'https://images.humanitix.com/i/abc.png@original',
  )
  assert.equal(humanitixImageUrl({}, { image: 'https://images.humanitix.com/i/schema.png@original' }), 'https://images.humanitix.com/i/schema.png@original')
  assert.equal(humanitixImageUrl({}, null), null)
})

test('plain text and original images drop the markup and the seo rendition', () => {
  assert.equal(humanitixPlainText('<p>Hello<br>there</p><p>Friend</p>'), 'Hello\nthere\nFriend')
  assert.equal(
    humanitixOriginalImage('https://images.humanitix.com/i/abc.png@seo-500.jpg'),
    'https://images.humanitix.com/i/abc.png@original',
  )
  assert.equal(
    humanitixOriginalImage('https://images.humanitix.com/i/abc.png@original'),
    'https://images.humanitix.com/i/abc.png@original',
  )
})

test('humanitix online attendance is read from the payload schema and location type', () => {
  assert.equal(humanitixIsOnline({}, { eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode' }), true)
  assert.equal(humanitixIsOnline({}, { eventAttendanceMode: ['https://schema.org/OnlineEventAttendanceMode'] }), true)
  assert.equal(humanitixIsOnline({}, { eventAttendanceMode: 'https://schema.org/MixedEventAttendanceMode' }), false, 'a mixed event is attended in person too')
  assert.equal(humanitixIsOnline({}, { eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode' }), false)
  assert.equal(humanitixIsOnline({ type: 'online' }, null), true)
  assert.equal(humanitixIsOnline({ type: 'venue' }, { location: { '@type': 'Place' } }), false)
  assert.equal(humanitixIsOnline({}, { location: { '@type': 'VirtualLocation' } }), true)
  assert.equal(humanitixIsOnline({}, { eventAttendanceMode: 'https://schema.org/MixedEventAttendanceMode', location: { '@type': 'VirtualLocation' } }), false, 'a stated mixed mode wins over a virtual location: the event has a physical component')
  assert.equal(humanitixIsOnline({}, { location: [{ '@type': 'Place' }, { '@type': 'VirtualLocation' }] }), false, 'an array location holding a Place is a hybrid: a physical component')
  assert.equal(humanitixIsOnline({}, { location: [{ '@type': 'VirtualLocation' }] }), true)
  assert.equal(humanitixIsOnline({}, null), null, 'no signal either way is no verdict, not a physical verdict')
  assert.equal(humanitixIsOnline({}, {}), null)
})

test('a trailing title marker is positive evidence an event is online', () => {
  const address = { type: 'address' }
  const offlinePlace = {
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: { '@type': 'Place' },
  }
  // The Healing Sanctuary shape: configured at Humanitix as a venue event
  // (address type, offline mode, Place) and declared online only by the
  // title's trailing marker. The marker overrides the physical verdict. The
  // title here is the real payload's, hyphen-minus form.
  assert.equal(
    humanitixIsOnline(address, offlinePlace, 'The Healing Sanctuary: Meditation & Tools for Transformation - online'),
    true,
    'the marker overrides the structured physical verdict',
  )
  assert.equal(
    humanitixIsOnline(address, offlinePlace, 'The Healing Sanctuary: Meditation & Tools for Transformation – online'),
    true,
    'the en-dash form of the same title',
  )
  // The in-person sibling event carries no marker and keeps its venue verdict.
  assert.equal(
    humanitixIsOnline(address, offlinePlace, 'The Healing Sanctuary: Meditation & Tools for Transformation'),
    false,
  )
  // Every approved marker form, any case, trailing whitespace allowed. Each
  // flips both a structured physical verdict and an unstated one.
  for (const title of ['Yoga - online', 'Yoga – online', 'Yoga | online', 'Yoga (online)', 'Yoga (Online)', 'Yoga - ONLINE', 'Yoga – online ']) {
    assert.equal(humanitixIsOnline(address, null, title), true, title)
    assert.equal(humanitixIsOnline({}, null, title), true, title)
  }
  // A structured online verdict stands with or without a marker.
  assert.equal(humanitixIsOnline({ type: 'online' }, null, 'Yoga in the park'), true)
  // A stated Mixed mode is a hybrid declaration, not a physical-venue
  // verdict: the event has an in-person component by its own structured
  // account, so the marker does not override it.
  assert.equal(
    humanitixIsOnline({}, { eventAttendanceMode: 'https://schema.org/MixedEventAttendanceMode' }, 'Hybrid Workshop – online'),
    false,
    'a stated mixed mode is not overridden by the marker',
  )
  assert.equal(
    humanitixIsOnline({}, { eventAttendanceMode: ['https://schema.org/OnlineEventAttendanceMode', 'https://schema.org/MixedEventAttendanceMode'] }, 'Hybrid Workshop – online'),
    false,
    'a mixed mode stated in an array is not overridden either',
  )
  assert.equal(
    humanitixIsOnline(address, { eventAttendanceMode: 'https://schema.org/MixedEventAttendanceMode' }, 'Hybrid Workshop – online'),
    false,
    'nor when a location type is present alongside the mixed mode',
  )
  // A title merely mentioning online is not a marker and flips nothing: a
  // physical verdict stays physical and an unstated one stays unstated. The
  // marker surface is exact -- no-space forms, hyphenated compounds ending in
  // -online, other dashes and trailing punctuation are all excluded on
  // purpose (see TRAILING_ONLINE_TITLE_MARKER).
  for (const title of ['Online Safety Workshop', 'Selling Online Masterclass', 'Online Dating Night', 'Learn Python Online', 'Yoga Online', 'Going Online: A Panel', 'Yoga -online', 'Yoga |online', 'Yoga-online', 'Seniors: Getting-Online', 'Yoga ( online )', 'Yoga — online', 'Yoga - online.']) {
    assert.equal(humanitixIsOnline(address, null, title), false, title)
    assert.equal(humanitixIsOnline({}, null, title), null, title)
  }
  // No title (or none passed): the structured verdict is the whole answer.
  assert.equal(humanitixIsOnline({ type: 'venue' }, { location: { '@type': 'Place' } }), false)
  assert.equal(humanitixIsOnline({}, null), null)
  assert.equal(humanitixIsOnline({}, null, undefined), null)
  assert.equal(humanitixIsOnline({}, null, ''), null)
})

test('a Humanitix page declaring online only in its title is flagged online end to end', () => {
  // The pool format of a SvelteKit __data.json: integers inside containers
  // point at other slots and ['Date', iso] pairs are instants. The title
  // slot carries the real Healing Sanctuary title verbatim -- hyphen-minus,
  // trailing space and all -- over a venue-shaped payload (address type,
  // offline mode, Place), so this pins the wiring the unit assertions above
  // cannot: payload in, flagged listing out.
  const pool: unknown[] = [
    { event: 1, eventJsonSchema: 5 },
    { eventSlug: 2, title: 3, location: 4, dates: 6 },
    'the-healing-sanctuary-meditation-and-tools-for-transformation-online',
    'The Healing Sanctuary: Meditation & Tools for Transformation - online ',
    { type: 7, venueName: 8, address: 9, latLng: 10 },
    '{"@type":"Event","eventAttendanceMode":"https://schema.org/OfflineEventAttendanceMode","location":{"@type":"Place","name":"The Conservatorium of Intuitive Music","address":{"@type":"PostalAddress","streetAddress":"8 Lindsay Rd","addressLocality":"Wangara","addressRegion":"WA"}},"startDate":"2026-12-01T18:00:00+08:00","endDate":"2026-12-01T19:00:00+08:00"}',
    { startDate: ['Date', '2026-12-01T10:00:00.000Z'], endDate: ['Date', '2026-12-01T11:00:00.000Z'] },
    'address',
    'The Conservatorium of Intuitive Music',
    '8 Lindsay Rd, Wangara WA 6065',
    '-31.7929207, 115.8247918',
  ]
  const wrap = (data: unknown[]) => JSON.stringify({ type: 'data', nodes: [{ type: 'data', data }] })
  const listings = humanitixListingsFromJson(wrap(pool))
  assert.equal(listings.length, 1)
  assert.equal(listings[0].title, 'The Healing Sanctuary: Meditation & Tools for Transformation - online')
  assert.equal(listings[0].isOnline, true)
  // The same page without the marker keeps its venue verdict.
  const unmarked = [...pool]
  unmarked[3] = 'The Healing Sanctuary: Meditation & Tools for Transformation'
  const sibling = humanitixListingsFromJson(wrap(unmarked))
  assert.equal(sibling.length, 1)
  assert.equal(sibling[0].isOnline, false)
})

test('a Humanitix run flattened into one span splits when the description states its per-day times', () => {
  // The BEAUTY WAREHOUSE SALE shape: the schema and dates agree on one
  // flattened span (Thu 3 Dec 08:00 to Sat 5 Dec 17:00, +11:00) while the
  // event-module text states the real per-day times.
  const build = (content: string) => {
    const pool: unknown[] = [
      { event: 1, eventJsonSchema: 5 },
      { eventSlug: 2, title: 3, location: 4, dates: 6, eventModules: 11 },
      'beauty-warehouse-sale',
      'BEAUTY WAREHOUSE SALE',
      { type: 7, venueName: 8, address: 9, latLng: 10 },
      '{"@type":"Event","name":"BEAUTY WAREHOUSE SALE","startDate":"2026-12-03T08:00:00+11:00","endDate":"2026-12-05T17:00:00+11:00","location":{"@type":"Place","name":"Pix on Location - Studio 7","address":{"@type":"PostalAddress","streetAddress":"25 Hiles Street","addressLocality":"Alexandria","addressRegion":"NSW","addressCountry":"AU"}}}',
      { startDate: ['Date', '2026-12-02T21:00:00.000Z'], endDate: ['Date', '2026-12-05T06:00:00.000Z'] },
      'address',
      'Pix on Location - Studio 7',
      '25 Hiles Street, Alexandria NSW 2015',
      '-33.9167,151.2',
      [{ props: { content: 12 } }],
      content,
    ]
    return JSON.stringify({ type: 'data', nodes: [{ type: 'data', data: pool }] })
  }
  const schedule = [
    'Big brands, low prices!',
    '📅 Thursday 3 Dec: 2pm–5pm',
    '📅 Friday 4 Dec: 8am–5pm',
    '📅 Saturday 5 Dec: 8am–5pm',
    'Card only.',
  ].join('\n')
  const listings = humanitixListingsFromJson(build(schedule))
  assert.equal(listings.length, 3)
  assert.deepEqual(
    listings.map((listing) => {
      const start = toSydneyParts(listing.start, 'Australia/Sydney')
      const end = listing.end ? toSydneyParts(listing.end, 'Australia/Sydney') : null
      return [start.date, start.time, end?.date, end?.time]
    }),
    [
      ['2026-12-03', '14:00', '2026-12-03', '17:00'],
      ['2026-12-04', '08:00', '2026-12-04', '17:00'],
      ['2026-12-05', '08:00', '2026-12-05', '17:00'],
    ],
  )
  // No schedule in the text: the structured span is the whole answer.
  const plain = humanitixListingsFromJson(build('Big brands, low prices! Card only.'))
  assert.equal(plain.length, 1)
  assert.equal(toSydneyParts(plain[0].start, 'Australia/Sydney').time, '08:00')
  // A partial schedule (Saturday missing) never splits.
  const partial = humanitixListingsFromJson(build('Thursday 3 Dec: 2pm–5pm\nFriday 4 Dec: 8am–5pm'))
  assert.equal(partial.length, 1)
})

test('a physical Humanitix event page is not flagged online', () => {
  const body = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/humanitix-beef-data.json'), 'utf8')
  const listings = humanitixListingsFromJson(body)
  assert.equal(listings.length, 1)
  assert.equal(listings[0].isOnline, false)
})

test('a deleted Humanitix slug answers 200 with SvelteKit 404 nodes, not an event', () => {
  // Live shape, fetched 2026-12-10 for a deleted slug (pollys-dance-may-27):
  // HTTP 200, layout node only, page nodes are 404 errors. It parses to no
  // listings, and the predicate says dead listing — not a changed page shape.
  const body = JSON.stringify({
    type: 'data',
    nodes: [
      {
        type: 'data',
        data: [
          { orderCreationProtection: 1, ufKey: 4, userfluxProxyBaseUrl: 5, imagesBaseUrl: 6, userCountry: 7, userRegion: 8, disableHostAnalyticsRequested: 9, hxc: 10 },
          { mode: 2, siteKey: 3 },
          'observe',
          '0x4AAAAAABCPHWn3HTuXUrHV',
          'SgEkfEsGfJBouO4kQFNNOJSkLpr2MLhtuid8_2NSD08',
          'https://events.humanitix.com',
          'https://images.humanitix.com',
          'US',
          'TX',
          false,
          'eyJ0cyI6MTc5Njg5MTc1ODk5OSwibm9uY2UiOiI0MzgyYmRlNCJ9.0b81fc66c44f5a79c2264f91a35f2e0083e20489492a43905b0e4ecbfdffa421',
        ],
        uses: { dependencies: ['hx:proof-of-frontend'] },
      },
      { type: 'error', error: { message: 'Not found' }, status: 404 },
      { type: 'error', error: { message: 'Not found' }, status: 404 },
    ],
  })
  assert.equal(humanitixListingsFromJson(body).length, 0)
  assert.equal(humanitixDataIsNotFound(body), true)
})

test('a live Humanitix page and a 500 error node are not "not found"', () => {
  const live = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/humanitix-beef-data.json'), 'utf8')
  assert.equal(humanitixDataIsNotFound(live), false)
  assert.equal(humanitixDataIsNotFound('not json'), false)
  assert.equal(humanitixDataIsNotFound('{}'), false)
  const serverError = JSON.stringify({
    type: 'data',
    nodes: [{ type: 'data', data: [{ orderCreationProtection: 1 }] }, { type: 'error', error: { message: 'Boom' }, status: 500 }],
  })
  assert.equal(humanitixDataIsNotFound(serverError), false)
})

test('a data-node page with an event but no dates is a shape problem, not a dead slug', () => {
  // The page exists (data nodes) but yields no listing: the parse-miss guard
  // must still see this as a miss, or a real page-shape change goes silent.
  const payload = { nodes: [{ type: 'data', data: [{ event: { eventSlug: 'dateless', title: 'Dateless' } }] }] }
  assert.equal(humanitixListingsFromPayload(payload).length, 0)
  assert.equal(humanitixDataIsNotFound(JSON.stringify(payload)), false)
})

test('a DraftPage 404 with embedded event data is still a dead listing', () => {
  // Live shape, fetched 2026-12-10 (online-trans-social-club-dec-10):
  // the 404 error node carries the full event under enhancedErrorPage, but
  // the event is unpublished, unlisted, passed and archived — nothing
  // saveable. The parser cannot see it (eventRoot reads data nodes only),
  // and the predicate still says dead listing.
  const body = JSON.stringify({
    type: 'data',
    nodes: [
      { type: 'data', data: [{ viewerTimezone: 1, eventSlug: 2 }, 'America/New_York', 'online-trans-social-club-dec-10'] },
      {
        type: 'error',
        error: {
          message: 'Not found',
          enhancedErrorPage: {
            variant: 'DraftPage',
            eventData: { id: 'x', eventSlug: 'online-trans-social-club-dec-10', title: 'Online Trans Social Club, Dec 10', published: false, public: false, eventHasPassed: true, isArchived: true },
          },
        },
        status: 404,
      },
    ],
  })
  assert.equal(humanitixListingsFromJson(body).length, 0)
  assert.equal(humanitixDataIsNotFound(body), true)
})

test('a 404 node beside a real event node is a shape problem, not a dead slug', () => {
  // The conjunction red attacked: an event node that yields no listing plus
  // an unrelated 404 node must still count as a miss, or a real page-shape
  // change could hide behind the skip.
  const payload = {
    nodes: [
      { type: 'data', data: [{ event: { eventSlug: 'dateless', title: 'Dateless' } }] },
      { type: 'error', error: { message: 'Not found' }, status: 404 },
    ],
  }
  assert.equal(humanitixListingsFromPayload(payload).length, 0)
  assert.equal(humanitixDataIsNotFound(JSON.stringify(payload)), false)
})
