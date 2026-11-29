import assert from 'node:assert/strict'
import test from 'node:test'
import { describedSummary, digestSubject, eventLine, type EventFacts } from './describe'

const gig: EventFacts = {
  id: 'evt-1',
  title: 'Harbour Lights Live',
  venueName: 'Enmore Theatre',
  suburb: 'Enmore',
  city: 'Sydney',
  date: new Date('2026-12-05T00:00:00.000Z'),
  time: '7:30 pm',
}

const gigCopy: EventFacts = {
  ...gig,
  id: 'evt-2',
  title: 'Harbour Lights Live!',
}

test('eventLine names the listing, the venue, the city and the day', () => {
  const line = eventLine(gig)
  assert.match(line, /"Harbour Lights Live"/)
  assert.match(line, /Enmore Theatre, Sydney/)
  assert.match(line, /5 Dec 2026/)
  assert.match(line, /7:30 pm/)
})

test('a duplicate pair subject names both listings and where they are', () => {
  const subject = digestSubject({ kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit' }, { event: gig, primary: gigCopy })
  assert.ok(subject)
  assert.match(subject, /Possible duplicate pair/)
  assert.match(subject, /"Harbour Lights Live"/)
  assert.match(subject, /"Harbour Lights Live!"/)
  assert.match(subject, /Enmore Theatre, Sydney/)
  assert.match(subject, /5 Dec 2026/)
})

test('the described summary puts the specific subject ahead of the consequence text', () => {
  const summary = describedSummary(
    { kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit', summary: 'The model did not score this pair. Approve links the second listing as a duplicate and keeps the row. Decline leaves both public and closes the flag.' },
    { event: gig, primary: gigCopy },
  )
  const lines = summary.split('\n')
  assert.match(lines[0], /Possible duplicate pair/)
  assert.match(lines[1], /The model did not score this pair/)
})

test('held, report, claim and venue subjects each name their subject', () => {
  assert.match(
    digestSubject({ kind: 'HELD_EVENT', targetType: 'event' }, { event: gig }) ?? '',
    /Held listing: "Harbour Lights Live"/,
  )
  const reportSubject = digestSubject({ kind: 'EVENT_REPORT', targetType: 'event_report' }, { event: gig, report: { reason: 'WRONG_DATE', details: 'It is actually on Sunday.' } }) ?? ''
  assert.match(reportSubject, /Report \(wrong date\) on "Harbour Lights Live" — Enmore Theatre, Sydney/)
  assert.match(reportSubject, /"It is actually on Sunday\."/)
  const claimSubject = digestSubject({ kind: 'EVENT_CLAIM', targetType: 'event_claim' }, { event: gig, claimOrg: 'Harbour Lights Pty Ltd' }) ?? ''
  assert.match(claimSubject, /Listing claim on "Harbour Lights Live" — Enmore Theatre, Sydney/)
  assert.match(claimSubject, /claimed by Harbour Lights Pty Ltd/)
  assert.match(
    digestSubject({ kind: 'VENUE_CLAIM', targetType: 'venue_claim' }, { venueName: 'Enmore Theatre', venueCity: 'Sydney', claimant: 'Pat Manager (pat@enmore.example)' }) ?? '',
    /Venue claim: Enmore Theatre, Sydney — claimed by Pat Manager/,
  )
  assert.match(
    digestSubject({ kind: 'VENUE_PROFILE', targetType: 'venue_profile' }, { venueName: 'Enmore Theatre', changeField: 'website', changeValue: 'https://enmore.example' }) ?? '',
    /Venue edit at Enmore Theatre: website → "https:\/\/enmore\.example"/,
  )
  assert.match(
    digestSubject({ kind: 'MISSING_COORDS', targetType: 'quality_audit' }, { event: gig }) ?? '',
    /No map pin for "Harbour Lights Live"/,
  )
})

test('an item whose facts do not identify it keeps its stored summary', () => {
  assert.equal(digestSubject({ kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit' }, {}), null)
  assert.equal(
    describedSummary({ kind: 'SOMETHING_ELSE', targetType: 'note', summary: 'A trust note.' }, {}),
    'A trust note.',
  )
})

test('the subject is never prepended twice', () => {
  const once = describedSummary(
    { kind: 'HELD_EVENT', targetType: 'event', summary: 'Approve publishes it. Decline keeps it hidden.' },
    { event: gig },
  )
  const twice = describedSummary({ kind: 'HELD_EVENT', targetType: 'event', summary: once }, { event: gig })
  assert.equal(twice, once)
})
