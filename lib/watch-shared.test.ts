import assert from 'node:assert/strict'
import { test } from 'node:test'
import { composeWatchEmail, emailWhen, followedCities, matchCandidateFloor, prepareWatchLists, startsTodayOrLater, stillAhead, todaysSessionAhead, watchBandRange, type WatchRow } from './watch-shared'

/** 11:15am NZDT on Sunday 1 Nov 2026. Sydney is already Sunday morning. */
const SENT = new Date('2026-10-31T22:15:00.000Z')

function row(over: Partial<WatchRow> & { id: string; title: string; date: string; city: string }): WatchRow {
  return {
    venueName: 'The Imperial',
    time: '19:00',
    endTime: '22:00',
    category: 'Nightlife',
    status: 'SCHEDULED',
    duplicateOfId: null,
    seriesKey: null,
    ...over,
  }
}

test('a Saturday noon start reads the way the board does', () => {
  const when = emailWhen(row({ id: 'boat', title: 'Harbour Hoopla', date: '2026-11-07T00:00:00.000Z', time: '12:00', endTime: '16:00', city: 'Sydney', category: 'Community' }))
  assert.equal(when, 'Sat 7 Nov · 12:00pm – 4:00pm')
  const startOnly = emailWhen(row({ id: 'gig', title: 'Late show', date: '2026-11-07T00:00:00.000Z', time: '19:30', endTime: null, city: 'Sydney' }))
  assert.equal(startOnly, 'Sat 7 Nov · 7:30pm')
})

test('the digest sent Sunday morning drops ended events and other cities', () => {
  const cities = followedCities(['Sydney'], 'Sydney')
  assert.deepEqual(cities, ['Sydney'])
  const saved = [
    row({ id: 'boat', title: 'Harbour Hoopla Boat Party 2026!', date: '2026-11-07T00:00:00.000Z', time: '12:00', endTime: '16:00', city: 'Sydney', venueName: 'Pirrama Park (Near Tied to Tide sculpture)', category: 'Community' }),
    row({ id: 'old-save', title: 'Already been', date: '2026-10-31T00:00:00.000Z', time: '18:00', endTime: '21:00', city: 'Sydney' }),
  ]
  const matches = [
    row({ id: 'bne', title: 'SCARY HOURS', date: '2026-10-31T00:00:00.000Z', time: '19:00', city: 'Brisbane', venueName: 'Summa House' }),
    row({ id: 'hba', title: 'Halloweek', date: '2026-10-31T00:00:00.000Z', time: '21:00', city: 'Hobart', venueName: 'Twisted Lime' }),
    row({ id: 'syd-ended', title: 'LIV Halloween', date: '2026-10-31T00:00:00.000Z', time: '22:30', endTime: '02:00', city: 'Sydney', venueName: 'ivy Sydney' }),
    row({ id: 'mel', title: 'Melbourne gig', date: '2026-11-08T00:00:00.000Z', time: '20:00', city: 'Melbourne', category: 'Nightlife' }),
    row({ id: 'music', title: 'Jazz somewhere', date: '2026-11-06T00:00:00.000Z', time: '19:00', city: 'Sydney', category: 'Music' }),
    row({ id: 'next', title: 'Friday at the Imperial', date: '2026-11-06T00:00:00.000Z', time: '21:00', city: 'Sydney', seriesKey: 'imperial-fridays' }),
    row({ id: 'later', title: 'Friday at the Imperial', date: '2026-11-13T00:00:00.000Z', time: '21:00', city: 'Sydney', seriesKey: 'imperial-fridays' }),
    row({ id: 'venue-hit', title: 'Market day', date: '2026-11-08T00:00:00.000Z', time: '10:00', endTime: '14:00', city: 'Sydney', category: 'Community', venueName: 'Carriageworks' }),
  ]
  assert.equal(stillAhead(matches[2], SENT), false)
  const picked = prepareWatchLists({
    saved,
    matches,
    cities,
    interests: ['Nightlife'],
    venues: [{ venueName: 'Carriageworks', city: 'Sydney' }],
    now: SENT,
  })
  assert.deepEqual(picked.saved.map((ev) => ev.id), ['boat'])
  assert.deepEqual(picked.matches.map((ev) => ev.id), ['next', 'venue-hit'])
  assert.equal(picked.matches.some((ev) => ev.city !== 'Sydney'), false)
})

test('an empty digest is not sent, and an empty section is left out', () => {
  assert.equal(composeWatchEmail({ saved: [], matches: [] }), null)
  const mail = composeWatchEmail({
    saved: [{ id: '1', title: 'Jazz', when: 'Mon 2 Nov · 7:30 pm', venue: 'Enmore Theatre, Sydney', href: 'https://outza-outza.vercel.app/events/jazz-1', price: 'Free', priceKind: 'free', category: 'Music' }],
    matches: [],
    reminders: true,
    manageHref: 'https://outza-outza.vercel.app/account',
    unsubscribeHref: 'https://outza-outza.vercel.app/unsubscribe?u=1',
    homeHref: 'https://outza-outza.vercel.app',
  })
  assert.ok(mail)
  assert.match(mail.subject, /coming up/)
  assert.match(mail.text, /Jazz/)
  assert.match(mail.text, /Unsubscribe:/)
  assert.equal(mail.html.includes('New listings that match what you follow'), false)
  assert.match(mail.html, /Coming up on your list/)
  assert.match(mail.html, /View event/)
  assert.match(mail.html, /Free/)
  assert.match(mail.html, /alt="VibePeep: Coming up"/)
  assert.match(mail.html, /Manage preferences/)
  assert.match(mail.html, /prefers-color-scheme:\s*dark/)
  assert.match(mail.html, /max-width:600px/)
  assert.equal(/\bverified\b/i.test(mail.html), false)
  assert.equal(mail.html.includes('.svg'), false)
  assert.equal(mail.html.includes('.webp'), false)
  const imgs = [...mail.html.matchAll(/<img\b[^>]*>/g)].map((match) => match[0])
  assert.equal(imgs.filter((tag) => tag.includes('icon-512.png')).length, 0)
  assert.equal(imgs.filter((tag) => tag.includes('email-headers/reminder.png')).length, 1)
  assert.equal(imgs.filter((tag) => tag.includes('vibepeep-mascot')).length, 0)
  assert.equal(imgs.filter((tag) => tag.includes('icon-192')).length, 0)
  for (const tag of imgs) {
    assert.match(/src="([^"]+)"/.exec(tag)?.[1] ?? '', /^https:\/\/outza-outza\.vercel\.app\//)
    assert.match(tag, /\bwidth="\d+"/)
    assert.match(tag, /\bheight="\d+"/)
    assert.match(tag, /\balt="/)
  }
})

test('a claimed venue uses the tick image and not the word verified', () => {
  const mail = composeWatchEmail({
    saved: [{
      id: 'boat',
      title: 'Harbour Hoopla Boat Party 2026!',
      when: 'Sat 7 Nov · 12:00 pm',
      venue: 'Pirrama Park (Near Tied to Tide sculpture), Sydney',
      href: 'https://outza-outza.vercel.app/events/harbour-hoopla-boat',
      image: 'https://outza-outza.vercel.app/og-image.png',
      claimed: 'venue',
      category: 'Community',
    }],
    matches: [],
    homeHref: 'https://outza-outza.vercel.app',
  })
  assert.ok(mail)
  assert.match(mail.html, /email-claimed-tick\.png/)
  assert.match(mail.html, /alt="Claimed by the venue"/)
  assert.match(mail.html, /Don.t forget these/)
  assert.equal(/\bverified\b/i.test(`${mail.html}\n${mail.text}`), false)
  assert.match(mail.text, /Claimed by the venue/)
})

/** 09:22am AEDT on Tuesday 22 Dec 2026 — the watchlist cron instant (22:22 UTC Monday). */
const TUE_SEND = new Date('2026-12-21T22:22:00.000Z')

test('a Tuesday morning send never lists Monday-starting spans as new listings', () => {
  // Multi-day listings that began Monday daytime and run past Tuesday:
  // stillAhead keeps them (the span has not finished), which is exactly how
  // Monday daytime events filled a Tuesday 09:22 email. As matches they must go.
  const monSpanToTue = row({ id: 'mon-span-tue', title: 'Santa Photos', date: '2026-12-21T00:00:00.000Z', endDate: '2026-12-22T00:00:00.000Z', time: '10:00', endTime: '16:00', city: 'Sydney' })
  const monSpanToFri = row({ id: 'mon-span-fri', title: 'Summer Camp', date: '2026-12-21T00:00:00.000Z', endDate: '2026-12-25T00:00:00.000Z', time: '09:00', endTime: '13:00', city: 'Sydney' })
  const monSingle = row({ id: 'mon-single', title: 'Monday only', date: '2026-12-21T00:00:00.000Z', time: '10:00', endTime: '12:30', city: 'Sydney' })
  const tueEnded = row({ id: 'tue-ended', title: 'Early Tuesday', date: '2026-12-22T00:00:00.000Z', time: '07:30', endTime: '08:30', city: 'Sydney' })
  const tueUpcoming = row({ id: 'tue-upcoming', title: 'Tuesday night', date: '2026-12-22T00:00:00.000Z', time: '19:00', endTime: '22:00', city: 'Sydney' })
  const wedSpan = row({ id: 'wed-span', title: 'Starts Wednesday', date: '2026-12-23T00:00:00.000Z', endDate: '2026-12-27T00:00:00.000Z', time: '10:00', endTime: '16:00', city: 'Sydney' })

  assert.equal(stillAhead(monSpanToTue, TUE_SEND), true)
  assert.equal(stillAhead(monSpanToFri, TUE_SEND), true)
  assert.equal(startsTodayOrLater(monSpanToTue, TUE_SEND), false)
  assert.equal(startsTodayOrLater(tueUpcoming, TUE_SEND), true)
  assert.equal(startsTodayOrLater(wedSpan, TUE_SEND), true)

  const picked = prepareWatchLists({
    // The same Monday span, saved on purpose, stays on the saved list while it runs.
    saved: [monSpanToFri],
    matches: [monSpanToTue, monSpanToFri, monSingle, tueEnded, tueUpcoming, wedSpan],
    cities: ['Sydney'],
    interests: ['Nightlife'],
    venues: [],
    now: TUE_SEND,
  })
  assert.deepEqual(picked.saved.map((ev) => ev.id), ['mon-span-fri'])
  assert.deepEqual(picked.matches.map((ev) => ev.id), ['tue-upcoming', 'wed-span'])
})

test('the new-listing start day is judged in the event city, not the send city', () => {
  // 14:30 UTC Monday 21 Dec 2026 is 01:30 Tuesday in Sydney but still
  // 22:30 Monday in Perth, so a Monday-starting Perth listing is starting
  // today where it happens, while the same start day in Sydney is past.
  const instant = new Date('2026-12-21T14:30:00.000Z')
  const perthMon = row({ id: 'perth-mon', title: 'Perth late show', date: '2026-12-21T00:00:00.000Z', time: '23:00', endTime: '23:59', city: 'Perth' })
  const sydneyMonSpan = row({ id: 'sydney-mon-span', title: 'Sydney span', date: '2026-12-21T00:00:00.000Z', endDate: '2026-12-24T00:00:00.000Z', time: '10:00', endTime: '16:00', city: 'Sydney' })
  assert.equal(startsTodayOrLater(perthMon, instant), true)
  assert.equal(startsTodayOrLater(sydneyMonSpan, instant), false)
  const picked = prepareWatchLists({
    saved: [],
    matches: [sydneyMonSpan, perthMon],
    cities: ['Sydney', 'Perth'],
    interests: ['Nightlife'],
    venues: [],
    now: instant,
  })
  assert.deepEqual(picked.matches.map((ev) => ev.id), ['perth-mon'])
})

test('a span starting today whose session already ended is not a new listing', () => {
  // Tuesday 09:22 Sydney. stillAhead keeps all three spans (endDate Friday);
  // only the already-finished Tuesday session must go.
  const tueEarlySpan = row({ id: 'tue-early-span', title: 'Early span', date: '2026-12-22T00:00:00.000Z', endDate: '2026-12-25T00:00:00.000Z', time: '07:30', endTime: '08:30', city: 'Sydney' })
  const tueOngoingSpan = row({ id: 'tue-ongoing-span', title: 'Ongoing span', date: '2026-12-22T00:00:00.000Z', endDate: '2026-12-25T00:00:00.000Z', time: '08:00', endTime: '16:00', city: 'Sydney' })
  const tueAllDay = row({ id: 'tue-all-day', title: 'All day span', date: '2026-12-22T00:00:00.000Z', endDate: '2026-12-25T00:00:00.000Z', time: null, endTime: null, allDay: true, city: 'Sydney' })
  const tueMidnightPlaceholder = row({ id: 'tue-midnight-placeholder', title: 'Placeholder span', date: '2026-12-22T00:00:00.000Z', endDate: '2026-12-25T00:00:00.000Z', time: '00:00', endTime: '00:00', city: 'Sydney' })

  assert.equal(stillAhead(tueEarlySpan, TUE_SEND), true)
  assert.equal(startsTodayOrLater(tueEarlySpan, TUE_SEND), true)
  assert.equal(todaysSessionAhead(tueEarlySpan, TUE_SEND), false)
  assert.equal(todaysSessionAhead(tueOngoingSpan, TUE_SEND), true)
  assert.equal(todaysSessionAhead(tueAllDay, TUE_SEND), true)
  assert.equal(todaysSessionAhead(tueMidnightPlaceholder, TUE_SEND), true)

  const picked = prepareWatchLists({
    saved: [],
    matches: [tueEarlySpan, tueOngoingSpan, tueAllDay, tueMidnightPlaceholder],
    cities: ['Sydney'],
    interests: ['Nightlife'],
    venues: [],
    now: TUE_SEND,
  })
  assert.deepEqual(picked.matches.map((ev) => ev.id), ['tue-midnight-placeholder', 'tue-ongoing-span', 'tue-all-day'])
})

test('the candidate floor is the earliest followed city today, stored-date midnight', () => {
  // Tuesday 09:22 Sydney is Tuesday 06:22 Perth: Monday rows are below
  // the floor for either city, so they cannot crowd take: 80.
  assert.equal(matchCandidateFloor(['Sydney'], TUE_SEND).toISOString(), '2026-12-22T00:00:00.000Z')
  assert.equal(matchCandidateFloor(['Sydney', 'Perth'], TUE_SEND).toISOString(), '2026-12-22T00:00:00.000Z')
  // 14:30 UTC Monday is Tuesday 01:30 Sydney but Monday 22:30 Perth:
  // following Perth keeps the floor on Monday so Perth Monday-evening
  // listings are still candidates; Sydney-only floors on Tuesday.
  const instant = new Date('2026-12-21T14:30:00.000Z')
  assert.equal(matchCandidateFloor(['Sydney'], instant).toISOString(), '2026-12-22T00:00:00.000Z')
  assert.equal(matchCandidateFloor(['Sydney', 'Perth'], instant).toISOString(), '2026-12-21T00:00:00.000Z')
  assert.equal(matchCandidateFloor(['Perth'], instant).toISOString(), '2026-12-21T00:00:00.000Z')
})

test('the date band never starts before today in the band city', () => {
  // A saved Monday span plus a Tuesday match bands Tuesday, not MON–TUE.
  const mixed = watchBandRange(
    [{ date: '2026-12-21T00:00:00.000Z' }, { date: '2026-12-22T00:00:00.000Z' }],
    'Sydney',
    TUE_SEND,
  )
  assert.equal(mixed?.from.toISOString(), '2026-12-22T00:00:00.000Z')
  assert.equal(mixed?.toExclusive.toISOString(), '2026-12-23T00:00:00.000Z')
  // Saved Monday span alone: band clamps to Tuesday (single day via
  // emailDateRange, whose last day never precedes its first).
  const savedOnly = watchBandRange([{ date: '2026-12-21T00:00:00.000Z' }], 'Sydney', TUE_SEND)
  assert.equal(savedOnly?.from.toISOString(), '2026-12-22T00:00:00.000Z')
  assert.equal(savedOnly?.toExclusive.toISOString(), '2026-12-22T00:00:00.000Z')
  // Future starts are untouched.
  const future = watchBandRange(
    [{ date: '2026-12-23T00:00:00.000Z' }, { date: '2026-12-25T00:00:00.000Z' }],
    'Sydney',
    TUE_SEND,
  )
  assert.equal(future?.from.toISOString(), '2026-12-23T00:00:00.000Z')
  assert.equal(future?.toExclusive.toISOString(), '2026-12-26T00:00:00.000Z')
  assert.equal(watchBandRange([], 'Sydney', TUE_SEND), null)
  assert.equal(watchBandRange([{ date: '2026-12-22T00:00:00.000Z' }], '', TUE_SEND), null)
})
