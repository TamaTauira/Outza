import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isPastEvent } from './seo'
import { occurrenceEndInstant, resolveEventEnded, type EndedEventLike, type EventOccurrenceLike } from './event-ended'

const SYD = 'Australia/Sydney'
// November in Sydney is AEDT (UTC+11): 19:00 local is 08:00Z, 21:00 is 10:00Z.
const gig: EndedEventLike = { date: '2026-11-20T00:00:00.000Z', time: '19:00', endTime: '21:00', city: 'Sydney' }
const gigOcc: EventOccurrenceLike = {
  startsAt: '2026-11-20T08:00:00.000Z',
  endsAt: '2026-11-20T10:00:00.000Z',
  timezone: SYD,
  allDay: false,
  status: 'SCHEDULED',
}

test('an occurrence-backed single event is upcoming before its recorded end and ended at it', () => {
  assert.equal(resolveEventEnded(gig, [gigOcc], new Date('2026-11-20T09:00:00.000Z')), false)
  assert.equal(resolveEventEnded(gig, [gigOcc], new Date('2026-11-20T10:00:00.000Z')), true)
  assert.equal(resolveEventEnded(gig, [gigOcc], new Date('2026-11-20T11:00:00.000Z')), true)
})

test('a season whose final occurrence is still ahead is not ended, even when its earlier occurrences and legacy span are over', () => {
  const season: EndedEventLike = {
    date: '2026-11-01T00:00:00.000Z', endDate: '2026-11-10T00:00:00.000Z',
    time: '19:00', endTime: '21:00', city: 'Sydney',
  }
  const occs: EventOccurrenceLike[] = [
    { startsAt: '2026-11-01T08:00:00.000Z', endsAt: '2026-11-01T10:00:00.000Z', timezone: SYD, status: 'SCHEDULED' },
    { startsAt: '2026-12-24T08:00:00.000Z', endsAt: '2026-12-24T10:00:00.000Z', timezone: SYD, status: 'SCHEDULED' },
  ]
  const midSeason = new Date('2026-11-15T00:00:00.000Z')
  // The legacy stack calls this span over: the occurrence answer wins.
  assert.equal(isPastEvent(season, midSeason), true)
  assert.equal(resolveEventEnded(season, occs, midSeason), false)
  // Once the final occurrence's end passes, the season is ended.
  assert.equal(resolveEventEnded(season, occs, new Date('2026-12-24T09:00:00.000Z')), false)
  assert.equal(resolveEventEnded(season, occs, new Date('2026-12-25T00:00:00.000Z')), true)
})

test('an overnight occurrence stays live past midnight until its recorded finish', () => {
  const occ: EventOccurrenceLike = {
    startsAt: '2026-11-20T11:00:00.000Z', // 22:00 AEDT
    endsAt: '2026-11-20T15:00:00.000Z', // 02:00 AEDT the next day
    timezone: SYD, status: 'SCHEDULED',
  }
  const ev: EndedEventLike = { date: '2026-11-20T00:00:00.000Z', time: '22:00', endTime: '02:00', city: 'Sydney' }
  assert.equal(resolveEventEnded(ev, [occ], new Date('2026-11-20T13:00:00.000Z')), false)
  assert.equal(resolveEventEnded(ev, [occ], new Date('2026-11-20T16:00:00.000Z')), true)
})

test('an overnight occurrence with no recorded end resolves its finish through the schedule rules', () => {
  const occ: EventOccurrenceLike = {
    startsAt: '2026-11-20T11:00:00.000Z', // 22:00 AEDT, endTime 02:00
    endsAt: null,
    timezone: SYD, status: 'SCHEDULED',
  }
  const ev: EndedEventLike = { date: '2026-11-20T00:00:00.000Z', time: '22:00', endTime: '02:00', city: 'Sydney' }
  assert.equal(occurrenceEndInstant(ev, occ), new Date('2026-11-20T15:00:00.000Z').getTime())
  assert.equal(resolveEventEnded(ev, [occ], new Date('2026-11-20T13:00:00.000Z')), false)
  assert.equal(resolveEventEnded(ev, [occ], new Date('2026-11-20T16:00:00.000Z')), true)
})

test('where the legacy fields disagree with the occurrences, the occurrence answer wins', () => {
  // Legacy keeps this span live: on the morning of its endDate the
  // last day's own finish (16:00) is still ahead. The event carries
  // no current startsAt/endsAt here, so the freshness guard has
  // nothing to compare and the recorded occurrence end governs.
  const ev: EndedEventLike = {
    date: '2026-11-20T00:00:00.000Z', endDate: '2026-11-28T00:00:00.000Z',
    time: '10:00', endTime: '16:00', city: 'Sydney',
  }
  const occ: EventOccurrenceLike = {
    startsAt: '2026-11-20T00:00:00.000Z',
    endsAt: '2026-11-25T05:00:00.000Z', // the recorded span end: 16:00 AEDT on 25 Nov
    timezone: SYD, status: 'SCHEDULED',
  }
  const now = new Date('2026-11-28T00:00:00.000Z')
  assert.equal(isPastEvent(ev, now), false)
  assert.equal(resolveEventEnded(ev, [occ], now), true)
})

test('an occurrence with no recorded end uses its schedule end on its own day', () => {
  const occ: EventOccurrenceLike = { startsAt: '2026-11-20T08:00:00.000Z', endsAt: null, timezone: SYD, status: 'SCHEDULED' }
  assert.equal(occurrenceEndInstant(gig, occ), new Date('2026-11-20T10:00:00.000Z').getTime())
  assert.equal(resolveEventEnded(gig, [occ], new Date('2026-11-20T09:00:00.000Z')), false)
  assert.equal(resolveEventEnded(gig, [occ], new Date('2026-11-20T10:30:00.000Z')), true)
})

test('an all-day occurrence with no recorded end runs to the end of its local day', () => {
  const ev: EndedEventLike = { date: '2026-11-20T00:00:00.000Z', allDay: true, city: 'Sydney' }
  const occ: EventOccurrenceLike = { startsAt: '2026-11-19T13:00:00.000Z', endsAt: null, timezone: SYD, allDay: true, status: 'SCHEDULED' }
  assert.equal(resolveEventEnded(ev, [occ], new Date('2026-11-20T12:00:00.000Z')), false) // 23:00 AEDT on the day
  assert.equal(resolveEventEnded(ev, [occ], new Date('2026-11-20T14:00:00.000Z')), true) // 01:00 AEDT the next day
})

test('occurrence ends are evaluated in the occurrence timezone, not the server zone', () => {
  const ev: EndedEventLike = { date: '2026-11-20T00:00:00.000Z', time: '19:00', endTime: '21:00', city: 'Perth' }
  const occ: EventOccurrenceLike = { startsAt: '2026-11-20T11:00:00.000Z', endsAt: null, timezone: 'Australia/Perth', status: 'SCHEDULED' }
  // 19:00-21:00 AWST (UTC+8): the derived end is 13:00Z.
  assert.equal(occurrenceEndInstant(ev, occ), new Date('2026-11-20T13:00:00.000Z').getTime())
  assert.equal(resolveEventEnded(ev, [occ], new Date('2026-11-20T12:00:00.000Z')), false)
  assert.equal(resolveEventEnded(ev, [occ], new Date('2026-11-20T13:30:00.000Z')), true)
})

test('with no usable occurrences the legacy answer is preserved, case by case', () => {
  const cases: { ev: EndedEventLike; now: string }[] = [
    { ev: { date: '2026-11-25T00:00:00.000Z', time: '17:00', city: 'Sydney' }, now: '2026-11-25T12:47:00.000Z' },
    { ev: { date: '2026-11-25T00:00:00.000Z', time: '17:00', city: 'Sydney' }, now: '2026-11-25T13:15:00.000Z' },
    { ev: { date: '2026-11-25T00:00:00.000Z', time: '21:00', endTime: '01:00', city: 'Sydney' }, now: '2026-11-25T13:15:00.000Z' },
    {
      ev: {
        date: '2026-11-25T00:00:00.000Z', endDate: '2026-11-30T00:00:00.000Z',
        time: '10:00', endTime: '18:00', endsAt: '2026-11-30T07:00:00.000Z', city: 'Sydney',
      },
      now: '2026-11-28T00:00:00.000Z',
    },
    {
      ev: {
        date: '2026-11-25T00:00:00.000Z', endDate: '2026-11-30T00:00:00.000Z',
        time: '10:00', endTime: '18:00', endsAt: '2026-12-01T07:00:00.000Z', city: 'Sydney',
      },
      now: '2026-11-30T09:00:00.000Z',
    },
    { ev: { date: '2026-11-25', city: 'Perth' }, now: '2026-11-25T13:15:00.000Z' },
    {
      ev: {
        date: '2026-11-14T00:00:00.000Z', time: '17:00', endTime: '18:00',
        endsAt: '2026-11-28T07:00:00.000Z', city: 'Sydney',
      },
      now: '2026-11-28T00:00:00.000Z',
    },
  ]
  for (const { ev, now } of cases) {
    const at = new Date(now)
    const legacy = isPastEvent(ev, at)
    assert.equal(resolveEventEnded(ev, undefined, at), legacy, `undefined occurrences at ${now}`)
    assert.equal(resolveEventEnded(ev, null, at), legacy, `null occurrences at ${now}`)
    assert.equal(resolveEventEnded(ev, [], at), legacy, `empty occurrences at ${now}`)
  }
})

test('cancelled occurrences alone do not decide: the legacy answer stands', () => {
  const cancelled: EventOccurrenceLike = {
    startsAt: '2026-11-18T08:00:00.000Z', endsAt: '2026-11-18T10:00:00.000Z', timezone: SYD, status: 'CANCELLED',
  }
  const before = new Date('2026-11-19T00:00:00.000Z')
  assert.equal(isPastEvent(gig, before), false)
  assert.equal(resolveEventEnded(gig, [cancelled], before), false)
  // A live row alongside a cancelled one still governs.
  assert.equal(resolveEventEnded(gig, [cancelled, gigOcc], new Date('2026-11-20T09:00:00.000Z')), false)
  assert.equal(resolveEventEnded(gig, [cancelled, gigOcc], new Date('2026-11-20T11:00:00.000Z')), true)
})

test('an occurrence whose start cannot be read falls back to the legacy answer', () => {
  const broken: EventOccurrenceLike = { startsAt: 'not-a-date', endsAt: '2026-11-18T10:00:00.000Z', timezone: SYD, status: 'SCHEDULED' }
  assert.equal(occurrenceEndInstant(gig, broken), null)
  const before = new Date('2026-11-19T00:00:00.000Z')
  assert.equal(resolveEventEnded(gig, [broken], before), isPastEvent(gig, before))
})

test('a recorded end earlier than the start is clamped to the start', () => {
  const occ: EventOccurrenceLike = {
    startsAt: '2026-11-20T08:00:00.000Z', endsAt: '2026-11-20T07:00:00.000Z', timezone: SYD, status: 'SCHEDULED',
  }
  assert.equal(occurrenceEndInstant(gig, occ), new Date('2026-11-20T08:00:00.000Z').getTime())
})

test('a stale row from before a reschedule to EARLIER is ignored: the legacy answer stands', () => {
  // The pass normalised the Nov 27 showing; a source refresh then
  // moved the event to Nov 20. The stored row still claims Nov 27.
  const ev: EndedEventLike = {
    ...gig,
    startsAt: '2026-11-20T08:00:00.000Z',
    endsAt: '2026-11-20T10:00:00.000Z',
  }
  const stale: EventOccurrenceLike = {
    startsAt: '2026-11-27T08:00:00.000Z',
    endsAt: '2026-11-27T10:00:00.000Z',
    timezone: SYD, status: 'SCHEDULED',
  }
  const now = new Date('2026-11-21T00:00:00.000Z')
  assert.equal(isPastEvent(ev, now), true)
  assert.equal(resolveEventEnded(ev, [stale], now), true)
})

test('a stale row from before a reschedule to LATER is ignored: the event stays live', () => {
  // The pass normalised the Nov 13 showing, which has since ended;
  // the event's current schedule is the Nov 27 showing.
  const ev: EndedEventLike = {
    date: '2026-11-27T00:00:00.000Z', time: '19:00', endTime: '21:00', city: 'Sydney',
    startsAt: '2026-11-27T08:00:00.000Z',
    endsAt: '2026-11-27T10:00:00.000Z',
  }
  const stale: EventOccurrenceLike = {
    startsAt: '2026-11-13T08:00:00.000Z',
    endsAt: '2026-11-13T10:00:00.000Z',
    timezone: SYD, status: 'SCHEDULED',
  }
  const now = new Date('2026-11-20T00:00:00.000Z')
  assert.equal(isPastEvent(ev, now), false)
  assert.equal(resolveEventEnded(ev, [stale], now), false)
})

test('an end-only correction (start unmoved, end moved past tolerance) makes the row stale', () => {
  // Same start; the finish was extended from 21:00 to 23:00 after the
  // row was written. The row's recorded end is two hours behind the
  // event's current endsAt, so the row is ignored.
  const ev: EndedEventLike = {
    date: '2026-11-20T00:00:00.000Z', time: '19:00', endTime: '23:00', city: 'Sydney',
    startsAt: '2026-11-20T08:00:00.000Z',
    endsAt: '2026-11-20T12:00:00.000Z', // 23:00 AEDT
  }
  const stale: EventOccurrenceLike = {
    startsAt: '2026-11-20T08:00:00.000Z',
    endsAt: '2026-11-20T10:00:00.000Z', // the pre-correction 21:00 AEDT
    timezone: SYD, status: 'SCHEDULED',
  }
  const now = new Date('2026-11-20T11:00:00.000Z') // 22:00 AEDT: past the row's end, before the corrected one
  assert.equal(isPastEvent(ev, now), false)
  assert.equal(resolveEventEnded(ev, [stale], now), false)
  // Control: with no current endsAt to compare, the same row decides
  // and says ended — the guard, not the row, changed the answer.
  assert.equal(resolveEventEnded({ ...ev, endsAt: null }, [stale], now), true)
})

test('a fresh row within the tolerance still wins over the legacy answer', () => {
  // 30s of start drift and 45s of end drift are inside the pass's own
  // 60s staleness tolerance: the row is current and governs.
  const ev: EndedEventLike = {
    ...gig,
    startsAt: '2026-11-20T08:00:00.000Z',
    endsAt: '2026-11-20T10:00:00.000Z',
  }
  const fresh: EventOccurrenceLike = {
    startsAt: '2026-11-20T08:00:30.000Z',
    endsAt: '2026-11-20T10:00:45.000Z',
    timezone: SYD, status: 'SCHEDULED',
  }
  const now = new Date('2026-11-20T10:00:20.000Z')
  // Legacy reads the event's own endsAt, already past at this instant.
  assert.equal(isPastEvent(ev, now), true)
  assert.equal(resolveEventEnded(ev, [fresh], now), false)
})

test('in a mixed set only the fresh row decides; the stale row is not max-end preferred', () => {
  const ev: EndedEventLike = {
    ...gig,
    startsAt: '2026-11-20T08:00:00.000Z',
    endsAt: '2026-11-20T10:00:00.000Z',
  }
  const staleLater: EventOccurrenceLike = {
    startsAt: '2026-11-27T08:00:00.000Z',
    endsAt: '2026-11-27T10:00:00.000Z',
    timezone: SYD, status: 'SCHEDULED',
  }
  const now = new Date('2026-11-21T00:00:00.000Z')
  // The stale row ends a week later; unguarded max-end would keep the
  // listing live until then. The fresh row ended on Nov 20.
  assert.equal(resolveEventEnded(ev, [staleLater, gigOcc], now), true)
  assert.equal(resolveEventEnded(ev, [gigOcc, staleLater], now), true)
})
