import assert from 'node:assert/strict'
import { test } from 'node:test'
import { interpretQuery } from './ai-search-parse'
import { publicEmailError } from './email'
import { isHiddenFromPublic } from './community-shared'
import { applyListingField, campaignEndsBeforeEvent, campaignScheduleNote, finishTimeError, formatTimeText, listingAlreadyOver, listingHiddenOnCreate, listingPayloadPrice, parsePromoterListing, parseTimeText } from './promoter-listing'
import { outzaVerified, priceSummary, scheduleCue } from './quality'
import { extractPostcode, pinIsCityDump, placeFromText } from './venue-place'

const NOW = new Date('2026-10-29T01:00:00.000Z')

test('suburb addresses pin on the suburb, not the CBD', () => {
  const fitzroy = placeFromText({ venueAddress: '123 Brunswick St, Fitzroy VIC 3065', venueName: 'The Old Bar', city: 'Melbourne' })
  assert.equal(fitzroy.suburb, 'Fitzroy')
  assert.equal(fitzroy.postcode, '3065')
  assert.ok(fitzroy.lat != null && fitzroy.lat < -37.79)
  assert.equal(pinIsCityDump(-37.8136, 144.9631, 'Melbourne', 'Fitzroy', '3065'), true)
  assert.equal(pinIsCityDump(-37.8136, 144.9631, 'Melbourne', null, '3000'), false)

  const glebe = placeFromText({ venueAddress: 'Glebe NSW 2037', venueName: 'Glebe Town Hall', city: 'Sydney' })
  assert.equal(glebe.postcode, '2037')
  assert.equal(glebe.suburb, 'Glebe')
  assert.ok(glebe.lng != null && glebe.lng < 151.2)

  const bondi = placeFromText({ venueAddress: 'Bondi Beach, Bondi NSW 2026', venueName: 'Bondi Pavilion', city: 'Sydney' })
  assert.equal(bondi.postcode, '2026')
  assert.equal(extractPostcode('Party 2027 at Bondi'), null)
  const valley = placeFromText({ venueAddress: 'Brunswick St, Fortitude Valley QLD 4006', venueName: 'The Zoo', city: 'Brisbane' })
  assert.equal(valley.suburb, 'Fortitude Valley')
  assert.equal(valley.postcode, '4006')
  const fremantle = placeFromText({ venueAddress: 'South Tce, Fremantle WA 6160', venueName: 'Markets', city: 'Perth' })
  assert.equal(fremantle.suburb, 'Fremantle')
  assert.ok(fremantle.lat != null && fremantle.lat < -32)
})

test('promoter listing keeps price, rejects bad dates and treats free text as free', () => {
  const paid = parsePromoterListing({
    title: 'Jazz', date: '2026-12-12', venueName: 'The Tote', venueAddress: 'Fitzroy VIC 3065', city: 'Melbourne',
    category: 'Music', price: '$25', ticketUrl: 'https://tickets.example/jazz', imageUrl: 'https://images.humanitix.com/i/jazz.jpg@original', isLGBTI: true,
  }, NOW)
  assert.equal(paid.ok, true)
  if (paid.ok) {
    assert.equal(paid.listing.price, '$25')
    assert.equal(paid.listing.isFree, false)
    assert.equal(paid.listing.ticketUrl, 'https://tickets.example/jazz')
    assert.equal(paid.listing.imageUrl, 'https://images.humanitix.com/i/jazz.jpg@original')
    assert.equal(paid.listing.isLGBTI, true)
  }
  const free = parsePromoterListing({ title: 'Market', date: '2026-12-01', venueName: 'Hall', city: 'Sydney', price: 'Free entry', category: 'Community', subTags: ['Markets'] }, NOW)
  assert.equal(free.ok, true)
  if (free.ok) {
    assert.equal(free.listing.isFree, true)
    assert.equal(free.listing.price, 'Free')
    assert.deepEqual(free.listing.subTags, ['Markets'])
  }
  const zero = parsePromoterListing({ title: 'Market', date: '2026-12-01', venueName: 'Hall', city: 'Sydney', price: '0' }, NOW)
  assert.equal(zero.ok && zero.listing.isFree, true)
  assert.equal(parsePromoterListing({ title: 'X', date: '2026-01-01', venueName: 'Hall', city: 'Sydney' }, NOW).ok, false)
  assert.equal(parsePromoterListing({ title: 'X', date: '2026-12-02', endDate: '2026-12-01', venueName: 'Hall', city: 'Sydney' }, NOW).ok, false)
  assert.match(parsePromoterListing({ title: 'X', date: '2026-12-01', venueName: 'Hall', city: 'Sydney', price: '-$10' }, NOW).ok ? '' : 'negative', /negative|Price/)
  assert.equal(parsePromoterListing({ title: 'X', date: '2026-12-01', venueName: 'Hall', city: 'Sydney', ticketUrl: 'not a url' }, NOW).ok, false)
  const early = parsePromoterListing({ title: 'X', date: '2026-12-01', time: '19:00', endTime: '18:00', venueName: 'Hall', city: 'Sydney' }, NOW)
  assert.equal(early.ok, false)
  if (!early.ok) assert.match(early.error, /Finish time needs to be after the start time/)
  assert.equal(finishTimeError({ startDate: '01/12/2026', endDate: '', time: '19:00', endTime: '18:00' }), 'Finish time needs to be after the start time.')
  assert.equal(finishTimeError({ startDate: '2026-12-01', endDate: '2026-12-02', time: '19:00', endTime: '18:00' }), null)
  const nextDay = parsePromoterListing({ title: 'X', date: '2026-12-01', endDate: '2026-12-02', time: '19:00', endTime: '18:00', venueName: 'Hall', city: 'Sydney' }, NOW)
  assert.equal(nextDay.ok, true)
  if (nextDay.ok) assert.equal(nextDay.listing.overnight, true)
  assert.equal(priceSummary({ isFree: false, price: 'Free entry', priceMin: null, priceMax: null }).fees, null)
  assert.equal(priceSummary({ isFree: false, price: '0', priceMin: 0, priceMax: 0 }).range, 'Free')
})

test('a listing that is already over is refused; one still running is not (P1-008)', () => {
  // NOW is 2026-10-29T01:00Z — midday 2026-10-29 in Sydney (AEDT, UTC+11),
  // 9:00am the same day in Perth (UTC+8).
  // The C4 defect shape: today, a 9:00am start, NO end time — the start
  // is the end proxy, so the listing was already over at draft save.
  const passed = parsePromoterListing({ title: 'X', date: '2026-10-29', time: '09:00', venueName: 'Hall', city: 'Sydney' }, NOW)
  assert.equal(passed.ok, false)
  if (!passed.ok) assert.equal(passed.error, 'That start time has already passed in Sydney.')
  assert.equal(listingAlreadyOver({ date: '2026-10-29', time: '09:00', city: 'Sydney' }, NOW), true)
  // The wall time is read in the event city's timezone, not Sydney's:
  // 08:00 in Perth is behind NOW, 10:00 in Perth is still ahead of it.
  assert.equal(listingAlreadyOver({ date: '2026-10-29', time: '08:00', city: 'Perth' }, NOW), true)
  assert.equal(listingAlreadyOver({ date: '2026-10-29', time: '10:00', city: 'Perth' }, NOW), false)
  // A later start the same day still saves, in either city.
  assert.equal(parsePromoterListing({ title: 'X', date: '2026-10-29', time: '19:00', venueName: 'Hall', city: 'Sydney' }, NOW).ok, true)
  // Tomorrow at an early hour still saves: the check is the end
  // date+time, not the clock time alone.
  assert.equal(parsePromoterListing({ title: 'X', date: '2026-10-30', time: '01:00', venueName: 'Hall', city: 'Sydney' }, NOW).ok, true)
  // No start time and no end time, no refusal — an all-day listing runs
  // to the end of its day, and the date-only rule governs past days.
  assert.equal(parsePromoterListing({ title: 'X', date: '2026-10-29', venueName: 'Hall', city: 'Sydney' }, NOW).ok, true)
  assert.equal(listingAlreadyOver({ date: '2026-10-29', time: null, city: 'Sydney' }, NOW), false)
  // Still running: the start has passed but the end has not, so the
  // listing can be created, edited and published — fixing a typo on a
  // live same-day listing is not refused.
  const running = parsePromoterListing({ title: 'X', date: '2026-10-29', time: '09:00', endTime: '23:00', venueName: 'Hall', city: 'Sydney' }, NOW)
  assert.equal(running.ok, true)
  assert.equal(listingAlreadyOver({ date: '2026-10-29', time: '09:00', endTime: '23:00', city: 'Sydney' }, NOW), false)
  // Same-day, but the end time has passed too: over, and refused.
  const endedToday = parsePromoterListing({ title: 'X', date: '2026-10-29', time: '09:00', endTime: '10:00', venueName: 'Hall', city: 'Sydney' }, NOW)
  assert.equal(endedToday.ok, false)
  if (!endedToday.ok) assert.equal(endedToday.error, 'That start time has already passed in Sydney.')
  // A multi-day listing is judged on its last day: one that started
  // today and runs for days is not over, and neither is one that
  // started yesterday and ends tomorrow — both stay editable and
  // publishable while they run.
  const multi = parsePromoterListing({ title: 'X', date: '2026-10-29', endDate: '2026-10-31', time: '09:00', venueName: 'Hall', city: 'Sydney' }, NOW)
  assert.equal(multi.ok, true)
  const startedYesterday = parsePromoterListing({ title: 'X', date: '2026-10-28', endDate: '2026-10-30', time: '09:00', venueName: 'Hall', city: 'Sydney' }, NOW)
  assert.equal(startedYesterday.ok, true)
  // The publish-side cases the helper carries on its own (the
  // publish-only PATCH branch does not re-parse): a stored last day
  // before city-today is over, single-day or multi-day.
  assert.equal(listingAlreadyOver({ date: '2026-10-28', time: '23:00', city: 'Sydney' }, NOW), true)
  assert.equal(listingAlreadyOver({ date: '2026-10-26', endDate: '2026-10-28', time: '09:00', endTime: '23:00', city: 'Sydney' }, NOW), true)
  // The past-date refusal keeps its own wording and still fires first.
  const pastDay = parsePromoterListing({ title: 'X', date: '2026-10-28', time: '23:00', venueName: 'Hall', city: 'Sydney' }, NOW)
  assert.equal(pastDay.ok, false)
  if (!pastDay.ok) assert.match(pastDay.error, /That date has already passed in Sydney/)
})

test('a new organiser listing is not VibePeep Verified, and overnight times are labelled', () => {
  const sample = {
    title: 'Late show', date: '2026-11-02T00:00:00.000Z', time: '19:30', venueName: 'Enmore Theatre', city: 'Sydney',
    isFree: false, price: '$42', ticketUrl: 'https://tickets.example/show', source: 'promoter', status: 'SCHEDULED',
    duplicateOfId: null, lastVerifiedAt: '2026-10-28T02:00:00.000Z', openReportReasons: [] as string[],
  }
  assert.equal(outzaVerified(sample, NOW.getTime()).ok, false)
  const cue = scheduleCue({ time: '22:00', endTime: '01:00' })
  assert.match(cue.label, /midnight/)
  assert.match(cue.detail, /10:00pm – 1:00am the next day/)
  assert.doesNotMatch(cue.detail, /22:00|01:00/)
  const morning = scheduleCue({ time: '08:30', endTime: '07:30', date: '2026-06-02', endDate: '2026-07-28' })
  assert.match(morning.detail, /8:30am/)
  assert.doesNotMatch(morning.detail, /7:30am/)
  assert.match(morning.detail, /2 June 2026/)
  assert.match(morning.detail, /28 July 2026/)
})

test('mail failures never include an address', () => {
  const leaked = 'You can only send testing emails to your own email address (tama.tauira@gmail.com).'
  const pub = publicEmailError(leaked)
  assert.equal(pub.includes('@'), false)
  assert.equal(pub.includes('tama'), false)
  assert.match(pub, /RESEND_FROM_EMAIL/)
  assert.match(publicEmailError('Email sending is turned off'), /turned off/)
  assert.equal(publicEmailError('HTTP 500').includes('500'), false)
})

test('ask hears NYE, weekend, suburb, markets and paid', () => {
  const nye = interpretQuery('NYE in Sydney', '2026-10-29')
  assert.equal(nye.dateFrom, '2026-12-31')
  assert.equal(nye.dateTo, '2026-12-31')
  assert.equal(nye.city, 'Sydney')
  const weekend = interpretQuery('free markets in Parramatta this weekend', '2026-10-29')
  assert.equal(weekend.dateFrom, '2026-10-30')
  assert.equal(weekend.dateTo, '2026-11-01')
  assert.equal(weekend.category, '')
  assert.equal(weekend.subTag, '')
  assert.deepEqual(weekend.keywords, ['market'])
  assert.equal(weekend.isFree, true)
  assert.equal(weekend.suburb, 'Parramatta')
  const film = interpretQuery('film screenings in Surry Hills in January', '2026-10-29')
  assert.equal(film.category, 'Arts & Culture')
  assert.equal(film.subTag, 'Film')
  assert.equal(film.suburb, 'Surry Hills')
  assert.equal(film.dateFrom, '2027-01-01')
  const paid = interpretQuery('paid gigs in Brunswick', '2026-10-29')
  assert.equal(paid.paidOnly, true)
  assert.equal(paid.suburb, 'Brunswick')
  assert.equal(paid.city, 'Melbourne')
  assert.equal(campaignEndsBeforeEvent('2026-12-12', 30, Date.parse('2026-10-29T00:00:00Z')), true)
  assert.equal(campaignEndsBeforeEvent('2026-11-20', 30, Date.parse('2026-10-29T00:00:00Z')), false)
  const note = campaignScheduleNote('2026-12-12', 30, Date.parse('2026-10-29T00:00:00Z'))
  assert.match(note ?? '', /starts now and finishes on 28 Nov 2026/)
  assert.match(note ?? '', /event is later, on 12 Dec 2026/)
  assert.equal(campaignScheduleNote('2026-11-20', 30, Date.parse('2026-10-29T00:00:00Z')), null)
})

test('a new organiser listing is a hidden draft until publish, and Free clears the price', () => {
  assert.equal(listingHiddenOnCreate(undefined), true)
  assert.equal(listingHiddenOnCreate(false), true)
  assert.equal(listingHiddenOnCreate('true'), true)
  assert.equal(listingHiddenOnCreate(true), false)
  assert.equal(isHiddenFromPublic({ hidden: listingHiddenOnCreate(undefined) }), true)
  assert.equal(isHiddenFromPublic({ hidden: listingHiddenOnCreate(true) }), false)
  const cleared = applyListingField({ price: '$25', isFree: false, subTag: 'Jazz' }, 'isFree', true)
  assert.equal(cleared.isFree, true)
  assert.equal(cleared.price, '')
  assert.equal(listingPayloadPrice(true, '$25'), '')
  assert.equal(listingPayloadPrice(false, '$40'), '$40')
})

test('typed and pasted times parse into stored HH:MM (PRO-06)', () => {
  assert.equal(parseTimeText('7:30 pm'), '19:30')
  assert.equal(parseTimeText('7:30pm'), '19:30')
  assert.equal(parseTimeText('19:30'), '19:30')
  assert.equal(parseTimeText('7pm'), '19:00')
  assert.equal(parseTimeText('7.30 pm'), '19:30')
  assert.equal(parseTimeText('7:30 p.m.'), '19:30')
  assert.equal(parseTimeText('730pm'), '19:30')
  assert.equal(parseTimeText('1930'), '19:30')
  assert.equal(parseTimeText('19:30:00'), '19:30')
  assert.equal(parseTimeText('12:00 am'), '00:00')
  assert.equal(parseTimeText('12:00 pm'), '12:00')
  assert.equal(parseTimeText('12:15 am'), '00:15')
  assert.equal(parseTimeText('0:05'), '00:05')
  assert.equal(parseTimeText('0:30 pm'), '12:30')
  assert.equal(parseTimeText(''), null)
  assert.equal(parseTimeText('7'), null)
  assert.equal(parseTimeText('9:5'), null)
  assert.equal(parseTimeText('7.5 pm'), null)
  assert.equal(parseTimeText('7:60'), null)
  assert.equal(parseTimeText('7:30:99'), null)
  assert.equal(parseTimeText('25:00'), null)
  assert.equal(parseTimeText('13pm'), null)
  assert.equal(parseTimeText('19:30 pm'), null)
  assert.equal(parseTimeText('half past seven'), null)
  assert.equal(formatTimeText('19:30'), '7:30pm')
  assert.equal(formatTimeText('00:00'), '12:00am')
  assert.equal(formatTimeText('12:00'), '12:00pm')
  assert.equal(formatTimeText('09:05'), '9:05am')
  assert.equal(formatTimeText(''), '')
  assert.equal(formatTimeText('7:30'), '')
  assert.equal(formatTimeText('24:00'), '')
  assert.equal(formatTimeText('23:60'), '')
  assert.equal(parseTimeText('2400'), null)
  assert.equal(parseTimeText('2360'), null)
  assert.equal(parseTimeText('123'), '01:23')
  assert.equal(parseTimeText('7:30 pm extra'), null)
})
