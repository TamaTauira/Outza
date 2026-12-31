import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { cosListedPrice } from './cos-event'
import { PRICE_ENRICH_BUDGET_MS, groupTargets, outcomeRowIds, resolveEventPrice, type PriceFetch, type PriceGroup, type PriceResponse } from './price-lookup'
import { eventbriteAvailabilityPrice, explicitAdmissionPrice, humanitixPayloadPrice, humanitixTicketsHtml, jsonLdPrice, oztixSaysFree, pagePrice, ticketCtas } from './price-read'
import { REFRESH_CHUNKS } from './refresh-plan'
import { priceSummary } from './quality'

const humanitixBody = JSON.stringify({
  type: 'data',
  nodes: [{
    type: 'data',
    data: [
      { event: 1, eventJsonSchema: 2 },
      { eventSlug: 3, title: 4, published: 5, public: 5, showDraft: 6, dates: 7, location: 8, eventHasPassed: 6 },
      '{"@type":"Event","offers":{"@type":"AggregateOffer","lowPrice":"30","highPrice":"125","priceCurrency":"AUD"}}',
      'broadway-dance-class-with-minnie-cooper',
      'BROADWAY DANCE CLASS WITH MINNIE COOPER',
      true,
      false,
      { startDate: 9 },
      { venueName: 10 },
      '2026-11-24T08:00:00.000Z',
      'Beresford Hotel',
    ],
  }],
})

function fetchMap(pages: Record<string, PriceResponse | ((url: string) => PriceResponse)>): PriceFetch {
  return async (req) => {
    const hit = pages[req.url]
    if (!hit) throw new Error(`unexpected fetch ${req.url}`)
    return typeof hit === 'function' ? hit(req.url) : hit
  }
}

test('price lookup stays outside the listings refresh', () => {
  assert.equal(REFRESH_CHUNKS.some((chunk) => chunk.id === 'price-enrich'), false)
  assert.equal(REFRESH_CHUNKS.find((chunk) => chunk.id === 'finalize')?.budgetMs, 150_000)
  assert.equal(REFRESH_CHUNKS.find((chunk) => chunk.id === 'finalize')?.minute, 23)
  assert.ok(PRICE_ENRICH_BUDGET_MS <= 90_000)
})

test('price enrich does not build an index on the request path', () => {
  const src = readFileSync(new URL('./price-enrich.ts', import.meta.url), 'utf8')
  assert.equal(src.includes('CREATE INDEX'), false)
  assert.equal(src.includes('ALTER TABLE'), false)
  assert.match(src, /CONCURRENCY = 1/)
  assert.match(src, /withStatementTimeout/)
  assert.match(src, /LIMIT \$\{take\}/)
  assert.match(src, /skipped: true/)
  const route = readFileSync(new URL('../app/api/cron/price-enrich/route.ts', import.meta.url), 'utf8')
  assert.match(route, /isDbSaturation/)
  assert.match(route, /skipped: true/)
  const cron = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { crons: { path: string; schedule: string }[] }
  assert.equal(cron.crons.find((row) => row.path === '/api/cron/price-enrich')?.schedule, '31 20 * * *', 'daily 20 UTC; lib/refresh-cadence parity makes it 48-hourly')
})

test('humanitix payload prices are a range, and a class fee in prose is kept', () => {
  const parsed = humanitixPayloadPrice(humanitixBody)
  assert.equal(parsed.event, true)
  assert.equal(parsed.read?.price, '$30 – $125')
  assert.equal(explicitAdmissionPrice('Small group • $22 per class, pay on the spot')?.price, '$22')
  assert.equal(explicitAdmissionPrice('step-free entry and free parking'), null)
  assert.equal(explicitAdmissionPrice('From $25')?.price, 'From $25')
})

test('a humanitix tickets page supplies the price the event payload omitted', () => {
  const paid = '{"@type":"Offer",name:"1 class",price:30,availability:"InStock"},{"@type":"Offer",name:"5 classes at $25 each",price:125,availability:"InStock"}'
  assert.equal(humanitixTicketsHtml(paid)?.price, '$30 – $125')
  const shown = 'displayPrice:"$27.50" displayPrice:"$22.00" {"@type":"Offer",name:"Adult",price:25}'
  assert.equal(humanitixTicketsHtml(shown)?.price, '$22 – $27.50')
  assert.equal(humanitixTicketsHtml('displayPrice:"$1,100.00"')?.price, '$1100')
  const free = '<span class="price-label">Free </span> {"@type":"Offer",name:"By donation on the day",price:0} displayPrice:"Free"'
  assert.equal(humanitixTicketsHtml(free)?.isFree, true)
  assert.equal(humanitixTicketsHtml('{"@type":"Offer",name:"By donation",price:0}'), null)
})

test('json-ld, oztix free and ticket buttons', () => {
  const html = `<script type="application/ld+json">{"@type":"MusicEvent","name":"Show","offers":{"@type":"AggregateOffer","lowPrice":"40","highPrice":"60"}}</script>
    <a href="https://premier.ticketek.com.au/shows/show.aspx">Get tickets</a>
    <a href="https://events.humanitix.com/a-real-show">Buy tickets</a>
    <div class="event-tag">Free Event</div>`
  assert.equal(jsonLdPrice(html)?.price, '$40 – $60')
  assert.equal(oztixSaysFree(html), true)
  assert.deepEqual(ticketCtas(html, 'https://example.com/event'), ['https://events.humanitix.com/a-real-show'])
  assert.equal(pagePrice('<script type="application/ld+json">{"@type":"Event","isAccessibleForFree":true}</script>')?.price, 'Free')
  assert.equal(pagePrice('<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"context":{"seo":{"offersSchema":[{"lowPrice":"0.0","highPrice":"0.0"}]}}}}}</script>')?.price ?? null, null)
})

test('city of sydney min and max are used when the price rows are empty', () => {
  assert.equal(cosListedPrice({ minPrice: 262.5, maxPrice: 325 }), '$262.50 – $325')
  assert.equal(cosListedPrice({ prices: [{ category: 'Adult', value: '325.00' }, { category: 'Concession', value: '262.50' }] }), '$262.50 – $325')
  assert.equal(priceSummary({ isFree: false, price: 'From $25', priceMin: 25, priceMax: 25 }).range, 'From $25')
})

test('same ticket url is one lookup, and ticketek is not fetched', async () => {
  const groups = groupTargets([
    { id: 'a', source: 'humanitix', title: 'Class', ticketUrl: 'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper', sourceUrl: 'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper', date: new Date('2026-11-18') },
    { id: 'b', source: 'humanitix', title: 'Class', ticketUrl: 'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper/', sourceUrl: null, date: new Date('2026-11-24') },
  ])
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].ids, ['a', 'b'])

  let calls = 0
  const fetch = fetchMap({
    'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper/__data.json': { status: 200, body: humanitixBody },
  })
  const wrapped: PriceFetch = async (req) => {
    calls += 1
    assert.equal(req.url.includes('ticketek'), false)
    return fetch(req)
  }
  const priced = await resolveEventPrice({
    source: 'humanitix',
    title: 'BROADWAY DANCE CLASS WITH MINNIE COOPER',
    ticketUrl: 'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper',
    sourceUrl: 'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper',
  }, wrapped)
  assert.equal(priced.price, '$30 – $125')
  assert.equal(priced.isFree, false)
  assert.equal(calls, 1)

  const ticketek = await resolveEventPrice({
    source: 'frontier',
    title: 'Tour',
    ticketUrl: 'https://premier.ticketek.com.au/shows/example',
    sourceUrl: null,
  }, async () => { throw new Error('ticketek was fetched') })
  assert.equal(ticketek.price, null)
  assert.match(ticketek.reason ?? '', /Ticketek/)
})

test('a source page with no price follows the ticket button, and a blocked page is retried later', async () => {
  const fetch = fetchMap({
    'https://venue.example/class': {
      status: 200,
      body: '<a href="https://events.humanitix.com/broadway-dance-class-with-minnie-cooper">Get tickets</a>',
    },
    'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper/__data.json': { status: 200, body: humanitixBody },
  })
  const followed = await resolveEventPrice({
    source: 'cityofsydney',
    title: 'Class',
    ticketUrl: null,
    sourceUrl: 'https://venue.example/class',
  }, fetch)
  assert.equal(followed.price, '$30 – $125')
  assert.equal(followed.ticketPage, 'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper')

  const blocked = await resolveEventPrice({
    source: 'moshtix',
    title: 'Night',
    ticketUrl: 'https://www.moshtix.com.au/v2/event/oracle-nights/202018',
    sourceUrl: 'https://www.moshtix.com.au/v2/event/oracle-nights/202018',
  }, async (req) => {
    if (req.url.includes('graphql')) {
      return { status: 200, body: JSON.stringify({ data: { viewer: { getEvent: { id: 202018 }, getTicketTypes: { items: [] } } } }) }
    }
    return { status: 403, body: '{"response":"block"}', blocked: true }
  })
  assert.equal(blocked.price, null)
  assert.match(blocked.reason ?? '', /blocked|Moshtix/)
})

test('an enrich outcome lands only on rows whose own link was read', () => {
  const page = 'https://events.humanitix.com/a-real-show'
  const group: PriceGroup = {
    key: page,
    sample: { id: 'a', source: 'humanitix', title: 'Show', ticketUrl: page, sourceUrl: page, date: new Date('2026-12-01') },
    urls: [page, 'https://organiser.example/show'],
    ids: ['a', 'b', 'c', 'd'],
  }
  const ids = outcomeRowIds(group, page, [
    { id: 'a', ticketUrl: page, sourceUrl: page, date: new Date('2026-12-01') },
    // Shares only the group's organiser URL, not the page that was read: the
    // old expansion priced this row from the sample's listing. It must not.
    { id: 'b', ticketUrl: 'https://events.humanitix.com/another-show', sourceUrl: 'https://organiser.example/show', date: new Date('2026-12-01') },
    { id: 'c', ticketUrl: `${page}/`, sourceUrl: null, date: new Date('2026-12-01') },
    { id: 'd', ticketUrl: null, sourceUrl: page, date: new Date('2026-12-01') },
    // The same ticket page, but a different date of the same event: one
    // date's price is not another date's price. This row stays unpriced and
    // is priced by a later run from its own read.
    { id: 'e', ticketUrl: page, sourceUrl: page, date: new Date('2026-12-08') },
    // No date carried: the URL-only rule applies. (The enrich sweep's
    // candidates always carry a date; this is the legacy caller shape.)
    { id: 'f', ticketUrl: page, sourceUrl: null },
  ])
  assert.deepEqual([...ids].sort(), ['a', 'c', 'd', 'f'])
})

test('a json-ld price is only read for its own date', () => {
  const html = `<script type="application/ld+json">${JSON.stringify([
    { '@type': 'Event', startDate: '2026-12-01T19:00:00', offers: { '@type': 'AggregateOffer', lowPrice: '40', highPrice: '60' } },
    { '@type': 'Event', startDate: '2026-12-02T19:00:00', offers: { '@type': 'AggregateOffer', lowPrice: '80', highPrice: '90' } },
  ])}</script>`
  assert.equal(jsonLdPrice(html, '2026-12-01')?.price, '$40 – $60')
  assert.equal(jsonLdPrice(html, '2026-12-02')?.price, '$80 – $90')
  assert.equal(jsonLdPrice(html, '2026-12-03'), null)
  // No target date keeps the pooled read for callers that price a whole page.
  assert.equal(jsonLdPrice(html)?.price, '$40 – $90')
  // Undated nodes cannot be separated, so they are read as before.
  const undated = '<script type="application/ld+json">{"@type":"Event","offers":{"@type":"AggregateOffer","lowPrice":"25","highPrice":"25"}}</script>'
  assert.equal(jsonLdPrice(undated, '2026-12-01')?.price, '$25')
  // A mixed page: once a page dates SOME of its nodes it is a
  // multi-date page, and an undated node's offers are as likely another
  // date's as this one's — they are not read for a targeted date.
  const mixed = `<script type="application/ld+json">${JSON.stringify([
    { '@type': 'Event', startDate: '2026-12-02T19:00:00', offers: { '@type': 'AggregateOffer', lowPrice: '80', highPrice: '90' } },
    { '@type': 'Event', offers: { '@type': 'AggregateOffer', lowPrice: '25', highPrice: '35' } },
  ])}</script>`
  assert.equal(jsonLdPrice(mixed, '2026-12-01'), null)
  assert.equal(jsonLdPrice(mixed, '2026-12-02')?.price, '$80 – $90')
  // A UTC serialisation names a date only when the instant's UTC and
  // Sydney dates agree — true for every Australian zone at once. A
  // 02:00Z instant (13:00 AEDT, 10:00 AWST, same day) names its date.
  const utc = '<script type="application/ld+json">{"@type":"Event","startDate":"2026-12-01T02:00:00.000Z","offers":{"@type":"AggregateOffer","lowPrice":"55","highPrice":"55"}}</script>'
  assert.equal(jsonLdPrice(utc, '2026-12-01')?.price, '$55')
  assert.equal(jsonLdPrice(utc, '2026-12-02'), null)
  // When the two disagree the zone decides (13:00Z is a same-day Perth
  // evening but a next-morning Sydney show), so the node names no date
  // and prices neither row — assigning the Sydney date pooled the
  // Nov 30 Perth show's price into the Dec 1 row on a shared page.
  const utcPair = `<script type="application/ld+json">${JSON.stringify([
    { '@type': 'Event', startDate: '2026-11-30T13:00:00.000Z', offers: { '@type': 'AggregateOffer', lowPrice: '40', highPrice: '60' } },
    { '@type': 'Event', startDate: '2026-12-01T11:30:00.000Z', offers: { '@type': 'AggregateOffer', lowPrice: '80', highPrice: '90' } },
  ])}</script>`
  assert.equal(jsonLdPrice(utcPair, '2026-12-01')?.price, '$80 – $90')
  assert.equal(jsonLdPrice(utcPair, '2026-11-30'), null)
  // The last hour of Sydney's day is unprovable too: Lord Howe runs
  // 30 minutes ahead of a winter Sydney, so 13:30Z in June (23:30
  // AEST, already the next day on Lord Howe) names no date.
  const lordHowe = '<script type="application/ld+json">{"@type":"Event","startDate":"2026-06-01T13:30:00.000Z","offers":{"@type":"AggregateOffer","lowPrice":"55","highPrice":"55"}}</script>'
  assert.equal(jsonLdPrice(lordHowe, '2026-06-01'), null)
  assert.equal(jsonLdPrice(lordHowe, '2026-06-02'), null)
  // A node carrying an unreadable startDate (a number, say) is still a
  // DATED node: its offers do not pass as undated, and the page gate
  // treats the page as speaking for other dates.
  const numeric = '<script type="application/ld+json">{"@type":"Event","startDate":20261202,"offers":{"@type":"AggregateOffer","lowPrice":"80","highPrice":"90"}}</script><p>Tickets are $25 per person</p>'
  assert.equal(jsonLdPrice(numeric, '2026-12-01'), null)
  assert.equal(pagePrice(numeric, '2026-12-01'), null)
  // The same for offset serialisations: a 09:00 +11:00 node prices its
  // own written date and not the day before (its UTC date).
  const offset = `<script type="application/ld+json">${JSON.stringify([
    { '@type': 'Event', startDate: '2026-12-01T09:00:00+11:00', offers: { '@type': 'AggregateOffer', lowPrice: '40', highPrice: '40' } },
    { '@type': 'Event', startDate: '2026-12-02T09:00:00+11:00', offers: { '@type': 'AggregateOffer', lowPrice: '80', highPrice: '80' } },
  ])}</script>`
  assert.equal(jsonLdPrice(offset, '2026-12-01')?.price, '$40')
  assert.equal(jsonLdPrice(offset, '2026-12-02')?.price, '$80')
  // And when a page's dated nodes prove its prices are other dates', the
  // page-level fallbacks in pagePrice do not speak for this date either.
  const prose = `<script type="application/ld+json">{"@type":"Event","startDate":"2026-12-02T19:00:00","offers":{"@type":"AggregateOffer","lowPrice":"80","highPrice":"90"}}</script><p>Tickets are $25 per person</p>`
  assert.equal(pagePrice(prose, '2026-12-01'), null)
  assert.equal(pagePrice(prose, '2026-12-02')?.price, '$80 – $90')
})

test('a humanitix payload only prices a date it covers', async () => {
  assert.equal(humanitixPayloadPrice(humanitixBody, '2026-11-24').read?.price, '$30 – $125')
  const other = humanitixPayloadPrice(humanitixBody, '2026-11-18')
  assert.equal(other.event, true)
  assert.equal(other.read, null)

  const page = 'https://events.humanitix.com/broadway-dance-class-with-minnie-cooper'
  const fetch = fetchMap({
    [`${page}/__data.json`]: { status: 200, body: humanitixBody },
    // The tickets page carries a price — and still must not speak for a
    // date the payload does not cover, because it speaks for every date.
    [`${page}/tickets`]: { status: 200, body: '{"@type":"Offer",name:"Adult",price:45}' },
  })
  const priced = await resolveEventPrice({
    source: 'humanitix',
    title: 'BROADWAY DANCE CLASS WITH MINNIE COOPER',
    ticketUrl: page,
    sourceUrl: page,
    date: new Date('2026-11-24'),
  }, fetch)
  assert.equal(priced.price, '$30 – $125')
  // The payload covers 24 Nov only. The 18 Nov row must not inherit its
  // price — not from the payload, and not from the tickets page either.
  const wrongDate = await resolveEventPrice({
    source: 'humanitix',
    title: 'BROADWAY DANCE CLASS WITH MINNIE COOPER',
    ticketUrl: page,
    sourceUrl: page,
    date: new Date('2026-11-18'),
  }, fetch)
  assert.equal(wrongDate.price, null)

  // A payload that covers the date but omits prices still falls back to
  // the tickets page for that date.
  const noPriceBody = JSON.stringify({
    type: 'data',
    nodes: [{
      type: 'data',
      data: [
        { event: 1, eventJsonSchema: 2 },
        { eventSlug: 3, title: 4, published: 5, public: 5, showDraft: 6, dates: 7, location: 8, eventHasPassed: 6 },
        '{"@type":"Event"}',
        'broadway-dance-class-with-minnie-cooper',
        'BROADWAY DANCE CLASS WITH MINNIE COOPER',
        true,
        false,
        { startDate: 9 },
        { venueName: 10 },
        '2026-11-24T08:00:00.000Z',
        'Beresford Hotel',
      ],
    }],
  })
  const fallbackFetch = fetchMap({
    [`${page}/__data.json`]: { status: 200, body: noPriceBody },
    [`${page}/tickets`]: { status: 200, body: '{"@type":"Offer",name:"Adult",price:45}' },
  })
  const fromTickets = await resolveEventPrice({
    source: 'humanitix',
    title: 'BROADWAY DANCE CLASS WITH MINNIE COOPER',
    ticketUrl: page,
    sourceUrl: page,
    date: new Date('2026-11-24'),
  }, fallbackFetch)
  assert.equal(fromTickets.price, '$45')
})

test('bulk classes stay out of page-read ranges, and bare cents do not slip', () => {
  const tickets = '{"@type":"Offer",name:"Adult",price:50},{"@type":"Offer",name:"Group of 20",price:4257}'
  assert.equal(humanitixTicketsHtml(tickets)?.price, '$50')
  const ld = '<script type="application/ld+json">{"@type":"Event","offers":[{"@type":"Offer","name":"Adult","price":50},{"@type":"Offer","name":"Corporate table of 10","price":7990}]}</script>'
  assert.equal(jsonLdPrice(ld)?.price, '$50')
  // Eventbrite money objects whose `value` arrives without a currency are
  // still minor units: 89900 is $899, not $89,900.
  const availability = eventbriteAvailabilityPrice({ minimum_ticket_price: { value: 89900 }, maximum_ticket_price: { value: 125000 } })
  assert.equal(availability?.price, '$899 – $1250')
  assert.equal(availability?.min, 899)
})

test('eventbrite pay-on-arrival text is the price, and a zero offer is not free', async () => {
  const id = '1997817699519'
  const page = 'https://www.eventbrite.com.au/e/yoga-practice-in-chatswood-tickets-1997817699519'
  const outcome = await resolveEventPrice({
    source: 'eventbrite',
    title: 'Yoga Practice in Chatswood',
    ticketUrl: page,
    sourceUrl: page,
  }, async (req) => {
    if (req.url.includes('destination/events')) {
      return { status: 200, body: JSON.stringify({ events: [{ ticket_availability: { is_free: false, minimum_ticket_price: null, maximum_ticket_price: null } }] }) }
    }
    return { status: 200, body: '<p>Small group • $22 per class, pay on the spot</p>' }
  })
  assert.equal(outcome.price, '$22')
  assert.equal(outcome.ticketPage, page)
  assert.ok(id)
})
