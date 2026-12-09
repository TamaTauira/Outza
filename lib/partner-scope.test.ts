import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ctrLabel,
  eventMatchesScope,
  hostMatches,
  listingBadges,
  normaliseHost,
  parseHostList,
  parsePartnerFilters,
  partnerCsv,
  partnerListWhere,
  partnerPrimaryScopeWhere,
  partnerScopeWhere,
  pastWhere,
  priceKind,
  priceLabel,
  titleHeldBack,
  titleHeldBackWhere,
  upcomingWhere,
} from './partner-scope'

const ticketmaster = [{ sourceKey: 'ticketmaster', hostPatterns: ['ticketmaster.com', 'ticketmaster.com.au'] }]

test('a partner source matches its key, a source record, or its ticket host', () => {
  assert.equal(eventMatchesScope({ source: 'ticketmaster' }, ticketmaster), true)
  assert.equal(eventMatchesScope({ source: 'moshtix', sources: ['ticketmaster'] }, ticketmaster), true)
  assert.equal(eventMatchesScope({ source: 'curated', recordSources: ['ticketmaster'] }, ticketmaster), true)
  assert.equal(eventMatchesScope({
    source: 'curated',
    ticketUrl: 'https://www.ticketmaster.com.au/event/1',
  }, ticketmaster), true)
  assert.equal(eventMatchesScope({
    source: 'moshtix',
    ticketUrl: 'https://www.moshtix.com.au/v2/event/1',
    sourceUrl: 'https://www.moshtix.com.au/v2/event/1',
  }, ticketmaster), false)
  assert.equal(eventMatchesScope({ source: 'eventbrite' }, []), false)
})

test('host patterns ignore scheme, www and a trailing path', () => {
  assert.equal(normaliseHost('https://www.Ticketmaster.com.au/events'), 'ticketmaster.com.au')
  assert.equal(normaliseHost('com'), null)
  assert.equal(hostMatches('https://www.ticketmaster.com.au/e/1', 'ticketmaster.com.au'), true)
  assert.equal(hostMatches('https://not-ticketmaster.com.au/e/1', 'ticketmaster.com'), false)
  assert.deepEqual(parseHostList('ticketmaster.com, www.ticketmaster.com.au'), ['ticketmaster.com', 'ticketmaster.com.au'])
})

test('an empty scope matches no rows', () => {
  assert.deepEqual(partnerScopeWhere([]), { id: { in: [] } })
  const where = partnerScopeWhere(ticketmaster)
  assert.equal(JSON.stringify(where).includes('moshtix'), false)
  assert.equal(JSON.stringify(where).includes('ticketmaster'), true)
})

test('listing status names hidden, past, cancelled and a live board row', () => {
  const live = listingBadges({ title: 'Jazz', date: '2099-01-01T00:00:00.000Z', city: 'Sydney', status: 'SCHEDULED' })
  assert.deepEqual(live.map((badge) => badge.label), ['On the board'])
  const past = listingBadges({ title: 'Jazz', date: '2020-01-01T00:00:00.000Z', city: 'Sydney', status: 'CANCELLED' })
  assert.deepEqual(past.map((badge) => badge.label), ['Past', 'Cancelled'])
  const hidden = listingBadges({ title: 'Jazz', date: '2099-01-01T00:00:00.000Z', city: 'Sydney', hidden: true, status: 'SOLD_OUT' })
  assert.deepEqual(hidden.map((badge) => badge.label), ['Hidden', 'Sold out'])
  const review = listingBadges({ title: 'Rally night', date: '2099-01-01T00:00:00.000Z', moderationStatus: 'review' })
  assert.equal(review[0].label, 'In review')
  const removed = listingBadges({ title: 'Jazz', date: '2099-01-01T00:00:00.000Z', deletedAt: '2026-01-01T00:00:00.000Z' })
  assert.equal(removed[0].label, 'Removed')
  const duplicate = listingBadges({ title: 'Jazz', date: '2099-01-01T00:00:00.000Z', city: 'Sydney', duplicateOfId: 'abc' })
  assert.equal(duplicate[0].label, 'Duplicate')
})

test('past and upcoming are both positive date matches', () => {
  const past = JSON.stringify(pastWhere(new Date('2026-11-18T00:00:00.000Z')))
  const upcoming = JSON.stringify(upcomingWhere(new Date('2026-11-18T00:00:00.000Z')))
  assert.match(past, /"lt"/)
  assert.equal(past.includes('"gte"'), false)
  assert.match(upcoming, /"gte"/)
  assert.equal(upcoming.includes('Sydney'), true)
})

test('a test title is held back and a real title is not', () => {
  assert.equal(titleHeldBack('test gig'), true)
  assert.equal(titleHeldBack('[Test] Weekend'), true)
  assert.equal(titleHeldBack('Jazz at the Enmore'), false)
})

test('a QA programme title is held back and a Q&A title is not (E2E-51)', () => {
  assert.equal(titleHeldBack('QA Test — Valley Late Set'), true)
  assert.equal(titleHeldBack('[QA] Draft Gig'), true)
  assert.equal(titleHeldBack('Q&A With the Director'), false)
  assert.equal(titleHeldBack('A Q&A Test Screening'), false)
  assert.equal(titleHeldBack('QA: Live at the Factory'), false)
  assert.equal(titleHeldBack('QA Testing Workshop'), false)
  assert.equal(titleHeldBack('[QAGOMA] After Dark'), false)
})

test('vendor test and trial records are held back on bounded phrases (P1-026)', () => {
  assert.equal(titleHeldBack('MPS Test Event - DO NOT PURCHASE'), true)
  assert.equal(titleHeldBack('GEDP Trial Event - Do Not Use'), true)
  assert.equal(titleHeldBack('Products AUS Test Event with Fees **DO NOT PURCHASE**'), true)
  // The trap: "Greatest Event" contains the substring "test event" but not the phrase.
  assert.equal(titleHeldBack('The Greatest Event of the Year'), false)
  assert.equal(titleHeldBack('Greatest Hits Tour'), false)
  assert.equal(titleHeldBack('Crash Test Dummies (Canada) The Career-Spanning Greatest Hits Tour'), false)
  // Boundary probes: punctuation and tabs fence a phrase; a longer word does not.
  assert.equal(titleHeldBack('(Test Event) Live'), true)
  assert.equal(titleHeldBack('Live (Test Event)'), true)
  assert.equal(titleHeldBack('Show (Do Not Use)'), true)
  assert.equal(titleHeldBack('Live -Test Event'), true)
  assert.equal(titleHeldBack('A-Test Event Night'), true)
  assert.equal(titleHeldBack('Live\tTest Event'), true)
  assert.equal(titleHeldBack('MPS-Test Event - Live'), true)
  assert.equal(titleHeldBack('(Test Event) Internal'), true)
  assert.equal(titleHeldBack('Showcase:Test Event Night'), true)
  assert.equal(titleHeldBack('The Test Events Festival'), false)
  assert.equal(titleHeldBack('The Trial Eventful Weekend'), false)
  assert.equal(titleHeldBack('A Do Not Usefulness Talk'), false)
})

test('the held-back where clause carries the same vendor phrases (P1-026)', () => {
  const arms = (titleHeldBackWhere() as { OR: Array<{ title: Record<string, string> }> }).OR
  const matches = (title: string) => {
    const text = title.toLowerCase()
    return arms.some((arm) => {
      const c = arm.title
      if (c.startsWith && text.startsWith(c.startsWith.toLowerCase())) return true
      if (c.endsWith && text.endsWith(c.endsWith.toLowerCase())) return true
      if (c.equals && text === c.equals.toLowerCase()) return true
      if (c.contains && text.includes(c.contains.toLowerCase())) return true
      return false
    })
  }
  assert.equal(matches('MPS Test Event - DO NOT PURCHASE'), true)
  assert.equal(matches('GEDP Trial Event - Do Not Use'), true)
  assert.equal(matches('Products AUS Test Event with Fees **DO NOT PURCHASE**'), true)
  assert.equal(matches('The Greatest Event of the Year'), false)
  assert.equal(matches('Greatest Hits Tour'), false)
  assert.equal(matches('Crash Test Dummies (Canada) The Career-Spanning Greatest Hits Tour'), false)
  // The same boundary probes as titleHeldBack above: the two must never drift.
  assert.equal(matches('(Test Event) Live'), true)
  assert.equal(matches('Live (Test Event)'), true)
  assert.equal(matches('Show (Do Not Use)'), true)
  assert.equal(matches('Live -Test Event'), true)
  assert.equal(matches('A-Test Event Night'), true)
  assert.equal(matches('Live\tTest Event'), true)
  assert.equal(matches('MPS-Test Event - Live'), true)
  assert.equal(matches('(Test Event) Internal'), true)
  assert.equal(matches('Showcase:Test Event Night'), true)
  assert.equal(matches('The Test Events Festival'), false)
  assert.equal(matches('The Trial Eventful Weekend'), false)
  assert.equal(matches('A Do Not Usefulness Talk'), false)
})

test('a vendor test title badges Hidden, a greatest title stays on the board (P1-026)', () => {
  const vendor = listingBadges({ title: 'MPS Test Event - DO NOT PURCHASE', date: '2099-01-01T00:00:00.000Z', city: 'Sydney', status: 'SCHEDULED' })
  assert.equal(vendor[0].label, 'Hidden')
  const legit = listingBadges({ title: 'The Greatest Event of the Year', date: '2099-01-01T00:00:00.000Z', city: 'Sydney', status: 'SCHEDULED' })
  assert.deepEqual(legit.map((badge) => badge.label), ['On the board'])
})

test('a promoter-cancelled upcoming listing badges Cancelled first; a feed-cancelled one stays on the board (P1-025)', () => {
  const own = listingBadges({ title: 'Jazz', date: '2099-01-01T00:00:00.000Z', city: 'Sydney', status: 'CANCELLED', statusSource: 'promoter' })
  assert.deepEqual(own.map((badge) => badge.label), ['Cancelled'])
  assert.equal(own[0].key, 'cancelled')
  const feed = listingBadges({ title: 'Jazz', date: '2099-01-01T00:00:00.000Z', city: 'Sydney', status: 'CANCELLED', statusSource: 'ticketmaster' })
  assert.deepEqual(feed.map((badge) => badge.label), ['On the board', 'Cancelled'])
})

test('the primary scope matches the stored source only (P1-024)', () => {
  assert.deepEqual(partnerPrimaryScopeWhere(ticketmaster), { source: { in: ['ticketmaster'] } })
  assert.deepEqual(partnerPrimaryScopeWhere([]), { id: { in: [] } })
  const json = JSON.stringify(partnerPrimaryScopeWhere(ticketmaster))
  assert.equal(json.includes('sourceRecords'), false)
  assert.equal(json.includes('ticketUrl'), false)
})

test('the partner default list is primary-scoped and drops held-back titles (P1-024/P1-026)', () => {
  const any = partnerListWhere(ticketmaster, parsePartnerFilters({})) as { AND: Array<Record<string, unknown>> }
  assert.deepEqual(any.AND[0], { source: { in: ['ticketmaster'] } })
  assert.equal(any.AND.some((term) => 'NOT' in term), true)
  const hidden = partnerListWhere(ticketmaster, parsePartnerFilters({ status: 'hidden' })) as { AND: Array<Record<string, unknown>> }
  assert.deepEqual(hidden.AND[0], { source: { in: ['ticketmaster'] } })
  assert.equal(hidden.AND.some((term) => 'NOT' in term), false)
})

test('the held-back where clause carries the same QA arms (E2E-51)', () => {
  const arms = (titleHeldBackWhere() as { OR: Array<{ title: Record<string, string> }> }).OR
  const matches = (title: string) => {
    const text = title.toLowerCase()
    return arms.some((arm) => {
      const c = arm.title
      if (c.startsWith && text.startsWith(c.startsWith.toLowerCase())) return true
      if (c.equals && text === c.equals.toLowerCase()) return true
      if (c.contains && text.includes(c.contains.toLowerCase())) return true
      return false
    })
  }
  assert.equal(matches('QA Test — Valley Late Set'), true)
  assert.equal(matches('[QA Test] Internal Run'), true)
  assert.equal(matches('QA Testing Workshop'), false)
  assert.equal(matches('[QAGOMA] After Dark'), false)
  assert.equal(matches('Q&A With the Director'), false)
  for (const arm of arms) assert.equal(arm.title.mode, 'insensitive')
})

test('price TBA stays TBA and a dollar amount stays priced', () => {
  assert.equal(priceKind({ isFree: false, price: 'TBA', priceMin: null }), 'tba')
  assert.equal(priceLabel({ isFree: false, price: null, priceMin: null }), 'Price TBA')
  assert.equal(priceKind({ isFree: true, price: null }), 'free')
  assert.equal(priceKind({ isFree: false, price: '$42', priceMin: 42 }), 'priced')
})

test('click-through is blank when there are no views', () => {
  assert.equal(ctrLabel(3, 0), null)
  assert.equal(ctrLabel(1, 4), '25.0%')
})

test('filters ignore unknown values and the csv escapes formulas', () => {
  const filters = parsePartnerFilters({ status: 'nope', price: 'tba', page: '2', engagement: '7', sort: 'clicks' })
  assert.equal(filters.status, 'any')
  assert.equal(filters.price, 'tba')
  assert.equal(filters.page, 2)
  assert.equal(filters.engagement, '7')
  assert.equal(filters.sort, 'clicks')
  const csv = partnerCsv(['Title', 'Views'], [['=cmd', 3]])
  assert.match(csv, /'=cmd/)
  assert.match(csv, /Title,Views/)
})
