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
