import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LOCAL_LISTING_SCRUB, buildConsumerExport, containsAuMobile, listingNeedsTakeDown, secretKeyPaths, textEmbedsContact, type ExportInput } from './account-data'

const input: ExportInput = {
  exportedAt: new Date('2026-12-07T00:00:00.000Z'),
  user: {
    id: 'u1',
    name: 'Test Person',
    email: 'person@example.com',
    emailVerified: new Date('2026-01-01T00:00:00.000Z'),
    role: 'CONSUMER',
    orgName: null,
    bio: 'hello',
    website: null,
    homeCity: 'Sydney',
    homePostcode: '2033',
    birthYear: 1990,
    preferredCategories: ['Music'],
    preferredCities: ['Sydney'],
    vibeProfile: { vibes: ['Live gigs'], crew: ['Mates'], bio: 'Gigs first', unknownKey: ['must-not-export'] },
    emailOptIn: true,
    emailFrequency: 'weekly',
    reminderOptIn: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-06-01T00:00:00.000Z'),
  },
  savedEvents: [
    {
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
      event: {
        id: 'e1', title: 'Gig', date: new Date('2026-03-01T00:00:00.000Z'), time: '7:00pm',
        venueName: 'Hall', suburb: 'Surry Hills', city: 'Sydney', category: 'Music',
        isFree: true, price: null, ticketUrl: null, sourceUrl: null,
      },
    },
  ],
  attendances: [],
  collections: [{ id: 'c1', name: 'Faves', events: [], createdAt: new Date(), updatedAt: new Date() }],
  itinerary: { items: [], label: null, updatedAt: new Date() },
  localListings: [
    {
      id: 'l1', title: 'Garage sale', category: 'GARAGE', description: 'Stuff', address: '1 Main St',
      suburb: 'Kensington', postcode: '2033', city: 'Sydney', startDate: '2026-12-12', endDate: null,
      startTime: '08:00', endTime: '14:00', recurrence: 'NONE', recurUntil: null, priceNote: null,
      organiserName: 'Test Person', contactEmail: 'person@example.com', websiteUrl: null,
      status: 'APPROVED', ipHash: 'should-not-export', createdAt: new Date(), updatedAt: new Date(),
    },
  ],
  communityListings: [
    {
      id: 'e9', title: 'Fete', description: 'Fun', date: new Date(), endDate: null, time: '9:00am',
      endTime: null, venueName: 'School', venueAddress: null, suburb: 'Randwick', city: 'Sydney',
      category: 'Community', isFree: true, price: null, ticketUrl: null, sourceUrl: null,
      organiserName: 'Test Person', contactEmail: 'person@example.com', communityKey: 'school-fundraisers',
      approvalState: 'APPROVED', manageTokenHash: 'should-not-export', submitIpHash: 'should-not-export',
      createdAt: new Date(), updatedAt: new Date(),
    },
  ],
  togetherPlans: [
    {
      id: 'p1', name: 'Night out', city: 'Sydney', planDate: new Date(), createdAt: new Date(),
      items: [{ id: 'i1', eventId: 'e1', title: null, address: null, note: null, startTime: null, endTime: null }],
      members: [{ name: 'Test Person', createdAt: new Date() }],
    },
  ],
  venueFollows: [{ venueKey: 'v1', venueName: 'Hall', city: 'Sydney', createdAt: new Date() }],
  promoterFollows: [{ promoterId: 'pr1', createdAt: new Date() }],
  eventSignals: [{ kind: 'TICKET', eventId: 'e1', eventTitle: 'Gig', createdAt: new Date('2026-02-02T00:00:00.000Z') }],
  eventSignalsTotal: 1500,
  newsletterSends: [{
    id: 'ns1', city: 'Sydney', edition: 'weekly', subject: 'This week', status: 'SENT',
    sentAt: new Date('2026-02-03T00:00:00.000Z'), openedAt: new Date('2026-02-03T01:00:00.000Z'),
    eventIds: ['e1'],
    clicks: [{ eventId: 'e1', placement: 'picks', target: 'ticket', category: 'Music', createdAt: new Date('2026-02-03T01:05:00.000Z') }],
  }],
  newsletterSendsTotal: 1,
  newsletterClicksTotal: 1,
  termsAcceptances: [{ doc: 'terms', version: '2026-11', context: 'signup', createdAt: new Date('2026-01-01T00:00:00.000Z') }],
  termsAcceptancesTotal: 1,
  eventReports: [{
    id: 'er1', eventId: 'e1', eventTitle: 'Gig', reason: 'WRONG_DATE', details: 'It moved',
    status: 'RESOLVED', createdAt: new Date('2026-02-04T00:00:00.000Z'), resolvedAt: new Date('2026-02-05T00:00:00.000Z'),
  }],
  eventReportsTotal: 1,
  localListingReports: [],
  localListingReportsTotal: 0,
  venueEventReports: [],
  venueEventReportsTotal: 0,
  suggestions: [{ id: 'sg1', message: 'More jazz please', role: 'CONSUMER', createdAt: new Date('2026-02-06T00:00:00.000Z') }],
  suggestionsTotal: 1,
}

test('export carries the account profile and own data sections', () => {
  const out = buildConsumerExport(input)
  assert.equal(out.account.email, 'person@example.com')
  assert.equal(out.savedEvents[0].event.title, 'Gig')
  assert.equal(out.savedEvents[0].savedAt, '2026-02-01T00:00:00.000Z')
  assert.equal(out.localListings[0].contactEmail, 'person@example.com')
  assert.equal(out.communityListings[0].title, 'Fete')
  assert.equal(out.togetherPlans[0].members[0].name, 'Test Person')
  assert.equal(out.collections[0].name, 'Faves')
})

test('export contains no secret fields anywhere', () => {
  const out = buildConsumerExport(input)
  assert.deepEqual(secretKeyPaths(out), [])
  const json = JSON.stringify(out)
  assert.ok(!json.includes('should-not-export'), 'hashed or token input fields must not be copied into the export')
  assert.ok(!/password/i.test(json))
})

test('secretKeyPaths finds planted secret keys', () => {
  assert.deepEqual(secretKeyPaths({ a: { password: 'x' }, list: [{ tokenHash: 'y' }] }), ['a.password', 'list[0].tokenHash'])
})

test('textEmbedsContact matches the account email or organiser name in listing text', () => {
  assert.equal(textEmbedsContact(['Garage sale', 'Contact person@example.com for details'], ['person@example.com', 'Test Person']), true)
  assert.equal(textEmbedsContact(['Run by Test Person on Saturday'], ['person@example.com', 'Test Person']), true)
  assert.equal(textEmbedsContact(['Garage sale', 'Lots of pre-loved gear'], ['person@example.com', 'Test Person']), false)
  assert.equal(textEmbedsContact(['Anything'], [null, '']), false)
  assert.equal(textEmbedsContact(['Al is selling plants'], ['person@example.com', 'Al']), false)
})

test('local listing scrub overwrites the required submitter columns', () => {
  assert.equal(LOCAL_LISTING_SCRUB.contactEmail, '')
  assert.ok(LOCAL_LISTING_SCRUB.organiserName.length > 0)
  assert.ok(!LOCAL_LISTING_SCRUB.organiserName.includes('@'))
})

test('a listing contact email that differs from the account email still triggers take-down when embedded', () => {
  // Needle set as built by the close route: account email, organiser name,
  // and the listing's own contact email.
  const needles = ['account@example.com', 'Test Person', 'stallholder@other.example']
  assert.equal(
    textEmbedsContact(['Garage sale', 'Questions? Email stallholder@other.example any time'], needles),
    true,
  )
  assert.equal(
    textEmbedsContact(['Garage sale', 'Lots of pre-loved gear, cash only on the day'], needles),
    false,
  )
})

test('containsAuMobile matches Australian mobile forms and ignores dates, prices and postcodes', () => {
  assert.equal(containsAuMobile('Call me on 0412 345 678'), true)
  assert.equal(containsAuMobile('Text +61 412 345 678 please'), true)
  assert.equal(containsAuMobile('+61412345678'), true)
  assert.equal(containsAuMobile('0412345678'), true)
  assert.equal(containsAuMobile('0412-345-678'), true)
  assert.equal(containsAuMobile('Sale on 04/12/2026 from 8am'), false)
  assert.equal(containsAuMobile('Everything $40, two for $70'), false)
  assert.equal(containsAuMobile('Over 1,040.00 dollars raised'), false)
  assert.equal(containsAuMobile('Postcode 2033, Sydney'), false)
  assert.equal(containsAuMobile(null), false)
})

test('listingNeedsTakeDown trips on a phone number in the text even with no needle match', () => {
  const needles = ['account@example.com', 'Alexandra Smith', 'Smith Family Stalls', 'stall@other.example']
  assert.equal(listingNeedsTakeDown(['Garage sale', 'Ring 0412 345 678 on the day'], needles), true)
  assert.equal(listingNeedsTakeDown(['Garage sale', 'Saturday 04/12/2026, everything $40'], needles), false)
})

test('listingNeedsTakeDown uses the account holder name when the organiser name is a business name', () => {
  const needles = ['account@example.com', 'Alexandra Smith', 'Smith Family Stalls', 'stall@other.example']
  assert.equal(listingNeedsTakeDown(['Market stall', 'Run by Alexandra Smith every Sunday'], needles), true)
  assert.equal(listingNeedsTakeDown(['Market stall', 'Fresh produce and plants'], needles), false)
})

test('signed-out listing matched by contact email gets the same take-down treatment', () => {
  // A signed-out submission has no userId; closure matches it on its contact
  // email, which is therefore in the needle set for the treatment decision.
  const needles = ['person@example.com', 'Test Person', 'Test Person', 'person@example.com']
  assert.equal(listingNeedsTakeDown(['Garage sale', 'Email person@example.com to hold items'], needles), true)
  assert.equal(listingNeedsTakeDown(['Garage sale', 'Lots of pre-loved gear, cash only'], needles), false)
})

test('export completion: vibe profile, activity, newsletter, terms, reports and suggestions', () => {
  const out = buildConsumerExport(input)
  // Vibe answers cleaned to known keys only.
  assert.deepEqual(out.account.vibeProfile, { vibes: ['Live gigs'], crew: ['Mates'], bio: 'Gigs first' })
  // Capped sections state their full total and truncation plainly.
  assert.equal(out.eventSignals.total, 1500)
  assert.equal(out.eventSignals.returned, 1)
  assert.equal(out.eventSignals.truncated, true)
  assert.equal(out.eventSignals.items[0].kind, 'TICKET')
  assert.equal(out.newsletter.sends.items[0].subject, 'This week')
  assert.equal(out.newsletter.sends.items[0].clicks[0].target, 'ticket')
  assert.equal(out.newsletter.clicksTotal, 1)
  assert.equal(out.termsAcceptances.items[0].version, '2026-11')
  assert.equal(out.reportsFiled.eventReports.items[0].reason, 'WRONG_DATE')
  assert.equal(out.reportsFiled.localListingReports.total, 0)
  assert.equal(out.suggestions.items[0].message, 'More jazz please')
  const json = JSON.stringify(out)
  assert.ok(!json.includes('must-not-export'), 'unknown vibe keys must not be copied into the export')
  assert.deepEqual(secretKeyPaths(out), [])
})

test('export history sections default to empty when a caller does not supply them', () => {
  const {
    eventSignals, eventSignalsTotal, newsletterSends, newsletterSendsTotal, newsletterClicksTotal,
    termsAcceptances, termsAcceptancesTotal, eventReports, eventReportsTotal,
    localListingReports, localListingReportsTotal, venueEventReports, venueEventReportsTotal,
    suggestions, suggestionsTotal, ...rest
  } = input
  const out = buildConsumerExport(rest)
  assert.deepEqual(out.eventSignals, { total: 0, returned: 0, truncated: false, items: [] })
  assert.equal(out.newsletter.sends.total, 0)
  assert.equal(out.termsAcceptances.total, 0)
  assert.equal(out.reportsFiled.eventReports.total, 0)
  assert.equal(out.suggestions.total, 0)
})

test('per-send clicks truncation says so plainly and is capped', () => {
  const manyClicks = Array.from({ length: 80 }, (_, i) => ({
    eventId: `e${i}`, placement: 'picks', target: 'ticket', category: null,
    createdAt: new Date('2026-02-03T01:05:00.000Z'),
  }))
  const out = buildConsumerExport({
    ...input,
    newsletterSends: [{
      id: 'ns2', city: 'Sydney', edition: 'weekly', subject: 'Busy', status: 'SENT',
      sentAt: new Date('2026-02-03T00:00:00.000Z'), openedAt: null, eventIds: [],
      clicks: manyClicks, clicksTotal: 123,
    }],
    newsletterSendsTotal: 1,
    newsletterClicksTotal: 123,
  })
  const send = out.newsletter.sends.items[0]
  assert.equal(send.clicksTotal, 123)
  assert.equal(send.clicksReturned, 50)
  assert.equal(send.clicks.length, 50)
  assert.equal(send.clicksTruncated, true)
  // An untruncated send says so too.
  const small = buildConsumerExport(input).newsletter.sends.items[0]
  assert.equal(small.clicksTotal, 1)
  assert.equal(small.clicksReturned, 1)
  assert.equal(small.clicksTruncated, false)
})
