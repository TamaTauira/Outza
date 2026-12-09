import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventsToIcs, foldIcsLine } from './ics'

function unfold(value: string): string {
  return value.replace(/\r\n[ \t]/g, '')
}

function unpairedSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

test('ICS lines fold on UTF-8 octets and keep a surrogate pair intact', () => {
  const short = 'SUMMARY:Jazz'
  assert.equal(foldIcsLine(short), short)

  const ascii = `SUMMARY:${'A'.repeat(90)}`
  const folded = foldIcsLine(ascii)
  assert.equal(unfold(folded), ascii)
  for (const line of folded.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, line)
  }
  assert.match(folded, /\r\n /)

  const emoji = `${'A'.repeat(73)}😀${'B'.repeat(8)}`
  const withEmoji = foldIcsLine(emoji)
  assert.equal(unfold(withEmoji), emoji)
  assert.equal(unpairedSurrogate(withEmoji), false)
  assert.ok(withEmoji.split('\r\n').some((line) => line.includes('😀')))
  for (const line of withEmoji.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75)
    assert.equal(unpairedSurrogate(line), false)
  }

  const accented = `${'A'.repeat(74)}éZ`
  const withAccent = foldIcsLine(accented)
  assert.equal(unfold(withAccent), accented)
  assert.ok(withAccent.split('\r\n').some((line) => line.includes('é')))
  for (const line of withAccent.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75)
})

const STAMP = new Date('2026-12-09T00:00:00Z')

test('a lone carriage return in free text is escaped, never a raw CR byte', () => {
  const out = eventsToIcs(
    [{ id: 'x1', title: 'Line one\rLine two', date: '2026-12-20', time: '19:00', endTime: '21:00', venueName: 'Hall\rMain', city: 'Sydney' }],
    { stamp: STAMP },
  )
  const withoutCrlf = out.replace(/\r\n/g, '')
  assert.equal(withoutCrlf.includes('\r'), false)
  assert.equal(withoutCrlf.includes('\n'), false)
  assert.ok(out.includes('SUMMARY:Line one\\nLine two'))
})

test("an end time of '24:00' becomes midnight at the end of that day", () => {
  const out = eventsToIcs(
    [{ id: 'x2', title: 'Open till midnight', date: '2026-12-20', time: '20:00', endTime: '24:00', venueName: 'Bar', city: 'Sydney' }],
    { stamp: STAMP },
  )
  assert.ok(out.includes('DTSTART;TZID=Australia/Sydney:20261220T200000'))
  assert.ok(out.includes('DTEND;TZID=Australia/Sydney:20261221T000000'))
})

test('an out-of-range end time is dropped, never emitted verbatim', () => {
  const out = eventsToIcs(
    [{ id: 'x3', title: 'Odd end', date: '2026-12-20', time: '19:00', endTime: '19:75', venueName: 'Bar', city: 'Sydney' }],
    { stamp: STAMP },
  )
  assert.equal(out.includes('197500'), false)
  assert.equal(out.includes('DTEND'), false)
  assert.ok(out.includes('DTSTART;TZID=Australia/Sydney:20261220T190000'))
})

test('an out-of-range start time falls back to an all-day event', () => {
  const out = eventsToIcs(
    [{ id: 'x4', title: 'Odd start', date: '2026-12-20', time: '25:00', endTime: null, venueName: 'Bar', city: 'Sydney' }],
    { stamp: STAMP },
  )
  assert.equal(out.includes('T250000'), false)
  assert.ok(out.includes('DTSTART;VALUE=DATE:20261220'))
  assert.ok(out.includes('DTEND;VALUE=DATE:20261221'))
})

test('ordinary shapes are unchanged: overnight rollover and no-end events', () => {
  const out = eventsToIcs(
    [
      { id: 'x5', title: 'Warehouse', date: '2026-12-22', time: '22:00', endTime: '01:00', venueName: 'Shed', city: 'Sydney' },
      { id: 'x6', title: 'No end listed', date: '2026-12-22', time: '19:00', endTime: null, venueName: 'Hall', city: 'Perth' },
    ],
    { stamp: STAMP },
  )
  assert.ok(out.includes('DTEND;TZID=Australia/Sydney:20261223T010000'))
  assert.ok(out.includes('DTSTART;TZID=Australia/Perth:20261222T190000'))
})

test("a start time of '24:00' moves the event to midnight starting the next day", () => {
  const out = eventsToIcs(
    [{ id: 'x7', title: 'Starts at the midnight close', date: '2026-12-20', time: '24:00', endTime: '01:00', venueName: 'Bar', city: 'Sydney' }],
    { stamp: STAMP },
  )
  assert.ok(out.includes('DTSTART;TZID=Australia/Sydney:20261221T000000'))
  // The end day clamps up to the shifted start day, so the end stays after the start.
  assert.ok(out.includes('DTEND;TZID=Australia/Sydney:20261221T010000'))
})

test('control characters other than tab are stripped from text values', () => {
  const out = eventsToIcs(
    [{ id: 'x8', title: 'Gig\x0Bnight\x07', date: '2026-12-20', time: '19:00', endTime: '21:00', venueName: 'Hall', city: 'Sydney' }],
    { stamp: STAMP },
  )
  assert.ok(out.includes('SUMMARY:Gignight'))
  const withoutCrlf = out.replace(/\r\n/g, '')
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(withoutCrlf), false)
})

test('a malformed date with a 24:00 end does not throw', () => {
  assert.doesNotThrow(() =>
    eventsToIcs(
      [{ id: 'x9', title: 'Bad date', date: 'not-a-date', time: '20:00', endTime: '24:00', venueName: 'Bar', city: 'Sydney' }],
      { stamp: STAMP },
    ),
  )
})
