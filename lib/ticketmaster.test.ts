import assert from 'node:assert/strict'
import test from 'node:test'
import { sourceVolumeSignal, sweepRunFromLog } from './source-health'
import { createTmDisagreementWarner, ticketmasterEventDiagnostic, ticketmasterFetchFailure, ticketmasterTimeComparison } from './ticketmaster'
import { readFileSync } from 'node:fs'

const none = { attempts: 0, failures: 0, lastStatus: null }

test('a missing Ticketmaster key is a failed run, not an empty feed', () => {
  assert.equal(ticketmasterFetchFailure(undefined, 0, none), 'TICKETMASTER_API_KEY is not set')
  const signal = sourceVolumeSignal(
    [sweepRunFromLog(3428, null)],
    { events: 0, continuation: false, more: false, unmarked: false, failed: true },
  )
  assert.equal(signal.signal, null)
  assert.equal(signal.comparison.comparable, false)
})

test('a run where every Discovery call failed is an outage, not zero events', () => {
  assert.equal(
    ticketmasterFetchFailure('key', 0, { attempts: 4, failures: 4, lastStatus: 401 }),
    'Ticketmaster requests failed (4 of 4) (last HTTP 401)',
  )
  assert.equal(
    ticketmasterFetchFailure('key', 0, { attempts: 2, failures: 2, lastStatus: 429 }),
    'Ticketmaster requests failed (2 of 2) (last HTTP 429)',
  )
  assert.equal(
    ticketmasterFetchFailure('key', 0, { attempts: 3, failures: 3, lastStatus: null }),
    'Ticketmaster requests failed (3 of 3)',
  )
})

test('a real empty response and a partial save are not reported as an outage', () => {
  assert.equal(ticketmasterFetchFailure('key', 0, { attempts: 6, failures: 0, lastStatus: null }), null)
  assert.equal(ticketmasterFetchFailure('key', 0, { attempts: 6, failures: 1, lastStatus: 502 }), null)
  assert.equal(ticketmasterFetchFailure('key', 120, { attempts: 4, failures: 4, lastStatus: 401 }), null)
  assert.equal(ticketmasterFetchFailure('key', 0, none), null)
})

test('localTime and dateTime agree when the UTC instant lands on the local start', () => {
  // 17:30 in Brisbane (UTC+10, no DST) is 07:30 UTC.
  const ev = {
    id: 'abc',
    dates: {
      timezone: 'Australia/Brisbane',
      start: { localDate: '2026-12-05', localTime: '17:30:00', dateTime: '2026-12-05T07:30:00Z' },
    },
    _embedded: { venues: [{ name: 'Hall', city: { name: 'Brisbane' }, timezone: 'Australia/Brisbane' }] },
  }
  const c = ticketmasterTimeComparison(ev)
  assert.equal(c.dateTimeLocalTime, '17:30:00')
  assert.equal(c.dateTimeLocalDate, '2026-12-05')
  assert.equal(c.agrees, true)
})

test('a 15-minute localTime/dateTime disagreement is proven, not smoothed over', () => {
  // The P1-012 shape: stored 17:30, the UTC instant says 17:45 local.
  const ev = {
    id: 'abc',
    dates: {
      timezone: 'Australia/Brisbane',
      start: { localDate: '2026-12-05', localTime: '17:30:00', dateTime: '2026-12-05T07:45:00Z' },
    },
  }
  const c = ticketmasterTimeComparison(ev)
  assert.equal(c.timeAgrees, false)
  assert.equal(c.dateAgrees, true)
  assert.equal(c.agrees, false)
})

test('missing fields or an unusable timezone make the comparison undecidable, never false', () => {
  assert.equal(ticketmasterTimeComparison({ dates: { start: { localTime: '19:30:00' } } }).agrees, null)
  assert.equal(
    ticketmasterTimeComparison({
      dates: { timezone: 'Not/AZone', start: { localDate: '2026-12-05', localTime: '19:30:00', dateTime: '2026-12-05T09:30:00Z' } },
    }).agrees,
    null,
  )
  assert.equal(ticketmasterTimeComparison(null).agrees, null)
})

test('the diagnostic is a field pick: dates, venue timezone and comparison only', () => {
  const out = ticketmasterEventDiagnostic({
    id: 'xyz',
    name: 'Gig',
    dates: {
      timezone: 'Australia/Sydney',
      status: { code: 'onsale' },
      start: { localDate: '2027-01-10', localTime: '20:00:00', dateTime: '2027-01-10T09:00:00Z' },
      end: { localDate: '2027-01-10', localTime: '23:00:00', dateTime: '2027-01-10T12:00:00Z' },
    },
    _embedded: { venues: [{ name: 'Theatre', city: { name: 'Sydney' }, timezone: 'Australia/Sydney' }] },
    secretLookingExtra: 'must-not-ride-along',
  })
  assert.equal(out.id, 'xyz')
  assert.equal(out.dates.start?.localTime, '20:00:00')
  assert.equal(out.dates.end?.localTime, '23:00:00')
  assert.equal(out.venue?.timezone, 'Australia/Sydney')
  assert.equal(out.comparison.agrees, true)
  assert.ok(!JSON.stringify(out).includes('must-not-ride-along'))
})

test('an invalid localTime shape is undecidable, never a manufactured disagreement', () => {
  const c = ticketmasterTimeComparison({
    dates: {
      timezone: 'Australia/Brisbane',
      start: { localDate: '2026-12-05', localTime: '99:99:99', dateTime: '2026-12-05T07:30:00Z' },
    },
  })
  assert.equal(c.localTime, null)
  assert.equal(c.timeAgrees, null)
  assert.notEqual(c.agrees, false)
  const c2 = ticketmasterTimeComparison({
    dates: { timezone: 'Australia/Brisbane', start: { localDate: '2026-12-05', localTime: '24:00:00', dateTime: '2026-12-05T07:30:00Z' } },
  })
  assert.equal(c2.localTime, null)
})

test('ingest disagreement warnings dedupe per event and cap per run', () => {
  const warner = createTmDisagreementWarner(3)
  assert.equal(warner.shouldWarn('ev1:17:30vs17:45'), true)
  assert.equal(warner.shouldWarn('ev1:17:30vs17:45'), false, 'same event across windows warns once')
  assert.equal(warner.shouldWarn('ev2:17:30vs17:45'), true)
  assert.equal(warner.shouldWarn('ev3:17:30vs17:45'), true)
  assert.equal(warner.shouldWarn('ev4:17:30vs17:45'), false, 'cap reached')
  assert.equal(warner.warned, 3)
  assert.equal(warner.suppressed, 2)
})

test('diagnostic route wiring: encoded key, no redirects, bounded body', () => {
  const source = readFileSync(new URL('../app/api/admin/ticketmaster-event/route.ts', import.meta.url), 'utf8')
  assert.ok(source.includes('encodeURIComponent(apiKey)'), 'apikey must be encoded')
  assert.ok(source.includes("redirect: 'error'"), 'redirects must not carry the key elsewhere')
  assert.ok(source.includes('1_000_000'), 'upstream body must be bounded')
})
