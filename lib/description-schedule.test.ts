import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyScheduleConflict,
  countDatedRanges,
  findScheduleEntries,
  splitScheduleForInstants,
  splitScheduleForSpan,
} from './description-schedule'

// The BEAUTY WAREHOUSE SALE shape (Eventbrite, Revlon ANZ): the structured
// span is flattened to Thu 3 Dec 08:00 – Sat 5 Dec 17:00, while the
// description states the real per-day times, once in the body and again in
// the FAQ. 2026-12-03 is a Thursday.
const WAREHOUSE_DESCRIPTION = [
  'Big brands, low prices! Shop amazing deals across cosmetics, skincare, haircare, fragrance and body care at our warehouse sale.',
  '',
  'Beauty Warehouse Sale is here!',
  '',
  '📍 25 Hiles St, Alexandria NSW 2015',
  '📅 Thursday 3 Dec: 2pm–5pm',
  '📅 Friday 4 Dec: 8am–5pm',
  '📅 Saturday 5 Dec: 8am–5pm',
  '',
  'Featuring Revlon, Elizabeth Arden, American Crew, Revlon Professional and more!',
  '',
  'Card only.',
  '',
  'Frequently asked questions',
  'Thursday 3 Dec: 2pm–5pm',
  'Friday 4 Dec: 8am–5pm',
  'Saturday 5 Dec: 8am–5pm',
].join('\n')

const WAREHOUSE_SPAN = { startDate: '2026-12-03', startTime: '08:00', endDate: '2026-12-05', endTime: '17:00' }

const WAREHOUSE_SESSIONS = [
  { date: '2026-12-03', start: '14:00', end: '17:00' },
  { date: '2026-12-04', start: '08:00', end: '17:00' },
  { date: '2026-12-05', start: '08:00', end: '17:00' },
]

test('a flattened span with a full per-day schedule in the description splits into its real sessions', () => {
  assert.deepEqual(splitScheduleForSpan(WAREHOUSE_DESCRIPTION, WAREHOUSE_SPAN), WAREHOUSE_SESSIONS)
})

test('the same split works from instants at the stated offset', () => {
  const start = new Date('2026-12-03T08:00:00+11:00')
  const end = new Date('2026-12-05T17:00:00+11:00')
  const split = splitScheduleForInstants(WAREHOUSE_DESCRIPTION, start, end, 660)
  assert.deepEqual(
    split?.map((pair) => [pair.start.toISOString(), pair.end.toISOString()]),
    [
      ['2026-12-03T03:00:00.000Z', '2026-12-03T06:00:00.000Z'],
      ['2026-12-03T21:00:00.000Z', '2026-12-04T06:00:00.000Z'],
      ['2026-12-04T21:00:00.000Z', '2026-12-05T06:00:00.000Z'],
    ],
  )
  assert.equal(splitScheduleForInstants(WAREHOUSE_DESCRIPTION, start, end, null), null, 'no offset, no split')
})

test('time formats: spaced 12-hour, 24-hour, month-first, ordinals and a stated year all parse', () => {
  const text = [
    'Thursday, December 3, 2026, 2:00 PM - 5:00 PM',
    'Friday 4th December 2026: 08:00–17:00',
    'Sat 5 Dec 2026 8am to 5pm',
  ].join('\n')
  assert.deepEqual(splitScheduleForSpan(text, WAREHOUSE_SPAN), WAREHOUSE_SESSIONS)
})

test('a span crossing a month boundary splits day by day', () => {
  // 2027-01-30 is a Saturday, 2027-02-01 a Monday.
  const text = ['Saturday 30 Jan: 10am–4pm', 'Sunday 31 Jan: 10am–4pm', 'Monday 1 Feb: 9am–4pm'].join('\n')
  const span = { startDate: '2027-01-30', startTime: '09:00', endDate: '2027-02-01', endTime: '16:00' }
  assert.deepEqual(splitScheduleForSpan(text, span), [
    { date: '2027-01-30', start: '10:00', end: '16:00' },
    { date: '2027-01-31', start: '10:00', end: '16:00' },
    { date: '2027-02-01', start: '09:00', end: '16:00' },
  ])
})

test('a day whose stated times equal the flattened ones does not block the split', () => {
  const text = ['Thursday 3 Dec: 8am–5pm', 'Friday 4 Dec: 8am–5pm', 'Saturday 5 Dec: 9am–5pm'].join('\n')
  const span = { startDate: '2026-12-03', startTime: '08:00', endDate: '2026-12-05', endTime: '17:00' }
  assert.deepEqual(splitScheduleForSpan(text, span), [
    { date: '2026-12-03', start: '08:00', end: '17:00' },
    { date: '2026-12-04', start: '08:00', end: '17:00' },
    { date: '2026-12-05', start: '09:00', end: '17:00' },
  ])
})

test('a span ending at midnight closes the day before and still splits', () => {
  const span = { startDate: '2026-12-03', startTime: '08:00', endDate: '2026-12-06', endTime: '00:00' }
  assert.deepEqual(splitScheduleForSpan(WAREHOUSE_DESCRIPTION, span), WAREHOUSE_SESSIONS)
})

test('a meridiem stated once is inherited, flipping when it must be', () => {
  const [late] = findScheduleEntries('Thursday 3 Dec: 11–1pm')
  assert.equal(late.start, '11:00')
  assert.equal(late.end, '13:00')
  const [early] = findScheduleEntries('Thursday 3 Dec: 11am–1')
  assert.equal(early.start, '11:00')
  assert.equal(early.end, '13:00')
})

test('no split when the schedule covers fewer days than the span', () => {
  const text = ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8am–5pm'].join('\n')
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' })
})

test('no split when the schedule covers more days than the span', () => {
  const text = [...WAREHOUSE_DESCRIPTION.split('\n'), 'Sunday 6 Dec: 8am–5pm'].join('\n')
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' })
})

test('no split when a stated weekday contradicts its date', () => {
  const text = WAREHOUSE_DESCRIPTION.replace('Thursday 3 Dec: 2pm–5pm', 'Friday 3 Dec: 2pm–5pm')
  // The FAQ repeat still states Thursday; body and FAQ now disagree about the day itself.
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
})

test('no split when two statements give one day different times', () => {
  const text = WAREHOUSE_DESCRIPTION.replace(
    'Frequently asked questions\nThursday 3 Dec: 2pm–5pm',
    'Frequently asked questions\nThursday 3 Dec: 3pm–5pm',
  )
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' })
})

test('no split when the structured times do not anchor the schedule', () => {
  assert.equal(splitScheduleForSpan(WAREHOUSE_DESCRIPTION, { ...WAREHOUSE_SPAN, startTime: '09:30' }), null)
  assert.equal(splitScheduleForSpan(WAREHOUSE_DESCRIPTION, { ...WAREHOUSE_SPAN, endTime: '18:00' }), null)
})

test('festival prose with several sessions in a day is not a daily schedule', () => {
  const text = [
    'Thursday 3 Dec: 2pm–5pm',
    'Friday 4 Dec: 8am–5pm',
    'Saturday 5 Dec: 10am–12pm and 2pm–5pm',
  ].join('\n')
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' })
})

test('a doors line is not a session time', () => {
  const text = [
    'Thursday 3 Dec: 2pm–5pm',
    'Friday 4 Dec: doors 2pm, show 8pm–10pm',
    'Saturday 5 Dec: 8am–5pm',
  ].join('\n')
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' })
})

test('dates without times and times without dates say nothing', () => {
  const text = 'Open Thursday 3 Dec, Friday 4 Dec and Saturday 5 Dec. Daily entry 8am–5pm, last entry 4pm.'
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
  assert.equal(classifyScheduleConflict(text, WAREHOUSE_SPAN), null)
  assert.equal(countDatedRanges(text), 0)
})

test('a single-day span never splits, whatever the description mentions', () => {
  const span = { startDate: '2026-12-03', startTime: '08:00', endDate: '2026-12-03', endTime: '17:00' }
  assert.equal(splitScheduleForSpan(WAREHOUSE_DESCRIPTION, span), null)
  assert.equal(classifyScheduleConflict(WAREHOUSE_DESCRIPTION, span), null)
})

test('a bare range with no meridiem and no 24-hour anchor is ambiguous', () => {
  const text = ['Thursday 3 Dec: 8–5', 'Friday 4 Dec: 8–5', 'Saturday 5 Dec: 8–5'].join('\n')
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' })
})

test('an overnight range is not a same-day session', () => {
  const text = ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8pm–2am', 'Saturday 5 Dec: 8am–5pm'].join('\n')
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
})

test('no split when a day states a second session the grammar cannot use', () => {
  // Red-team repros: the extra range is dropped by the entry grammar
  // (overnight, over-long, ambiguous, invalid), so only the unaccounted-
  // range guard can see it. Every variant must refuse the split.
  const base = ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8am–5pm', 'Saturday 5 Dec: 8am–5pm']
  const variants = [
    [...base.slice(0, 2), 'Friday 4 Dec: 8pm–2am (late session)', base[2]],
    ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8am–5pm, Friday 4 Dec: 8pm–2am (late-night session)', 'Saturday 5 Dec: 8am–5pm'],
    ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8am–5pm, Friday 4 Dec: 6am–11pm (all-day gala)', 'Saturday 5 Dec: 8am–5pm'],
    ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8am–5pm', 'Friday 4 Dec: 8–5 (extra viewing)', 'Saturday 5 Dec: 8am–5pm'],
    ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8am–5pm, Friday 4 Dec: 2:75pm–5pm', 'Saturday 5 Dec: 8am–5pm'],
  ]
  for (const lines of variants) {
    assert.equal(splitScheduleForSpan(lines.join('\n'), WAREHOUSE_SPAN), null)
  }
})

test('no split when an extra session hides in wording or on its own line', () => {
  const appended = `${WAREHOUSE_DESCRIPTION}\nNote: Saturday 5 Dec also has a preview session, 6am–7am.`
  assert.equal(splitScheduleForSpan(appended, WAREHOUSE_SPAN), null)
  const morningElsewhere = [
    'Thursday 3 Dec: 2pm–5pm',
    'Friday 4 Dec: 8am–5pm',
    'Saturday 5 Dec: 1pm–5pm',
    'Saturday morning session 8am–12pm (same day, listed separately)',
  ].join('\n')
  assert.equal(splitScheduleForSpan(morningElsewhere, WAREHOUSE_SPAN), null)
  const wordingBetween = [
    'Thursday 3 Dec: 2pm–5pm',
    'Friday 4 Dec: 8am–5pm',
    'Saturday 5 Dec: 1pm–5pm',
    'Saturday 5 Dec morning session: 8am–12pm',
  ].join('\n')
  assert.equal(splitScheduleForSpan(wordingBetween, WAREHOUSE_SPAN), null)
})

test('any range beyond the schedule refuses the split, attributed or not', () => {
  // Red-team round two: a second session and an amenity's hours are
  // indistinguishable to the parser (a "(plus a late session 8pm–11pm)"
  // continuation line vs "the venue cafe is open 7am–3pm"), and ranges
  // hide behind numeric dates, unicode dashes and other formats the
  // entry grammar does not take. The text may contain no range beyond
  // the entries' own; anything else is flagged, never split.
  const extras = [
    'The venue cafe is open 7am–3pm.',
    '5/12: 8am–12pm (morning session)',
    '05.12.2026: 8am–12pm (morning session)',
    '(plus a late session 8pm–11pm)',
    '[plus an early session 8am–12pm]',
    'Saturday morning session 8am\u201012pm',
    'Saturday morning session 8am\u221212pm',
    'Saturday morning session 8am~12pm',
    'Extra session on the 5th: 8am–12pm',
    'Day 3 morning session: 8am–12pm',
    'Early entry 8am–12pm for members.',
    'Saturday dot session 9.00–14.00',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
  // A chained range on an entry itself ("8am–5pm–9pm") is unaccounted too.
  const chained = [
    'Thursday 3 Dec: 2pm–5pm',
    'Friday 4 Dec: 8am–5pm–9pm',
    'Saturday 5 Dec: 8am–5pm',
  ].join('\n')
  assert.equal(splitScheduleForSpan(chained, WAREHOUSE_SPAN), null)
})

test('no split when an extra range hides behind timezone tokens, word separators, entities or markup', () => {
  // Red-team round three: each extra range below is invisible to a
  // grammar that only reads plain "time - time" shapes.
  const extras = [
    'Extra session 6am AEST – 7am AEST',
    'Extra session 6am (AEST) – 7am',
    'Extra session 6am until 7am',
    'Extra session 6am till 7am',
    'Extra session 6am&ndash;7am',
    'Extra session 6am&#8211;7am',
    'Extra session 6am&nbsp;–&nbsp;7am',
    'Extra session 6am<br>–<br>7am',
    'Extra session 6am <span>–</span> 7am',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('no split when a chained range hides behind doubled or widely spaced separators', () => {
  const doubled = ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8am–5pm––9pm', 'Saturday 5 Dec: 8am–5pm'].join('\n')
  assert.equal(splitScheduleForSpan(doubled, WAREHOUSE_SPAN), null)
  const spaced = ['Thursday 3 Dec: 2pm–5pm', `Friday 4 Dec: 8am–5pm${' '.repeat(18)}– 9pm`, 'Saturday 5 Dec: 8am–5pm'].join('\n')
  assert.equal(splitScheduleForSpan(spaced, WAREHOUSE_SPAN), null)
})

test('no split when an extra range uses bare hours, in any separator style', () => {
  // Red-team round four, the headline class: a strict-grammar range with
  // a bare hour is invisible to a loose-only remainder scan.
  const extras = [
    'Extra session 2–5pm',
    'Extra session 11–1pm',
    'Extra session 13–17',
    'Extra session 8–5',
    'Extra session 2–5 pm',
    'Extra session 6–7am',
    'Extra session 10am–12',
    'Extra session 2 to 5pm',
    'Cafe open 9–17 daily.',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('no split when an extra range hides in entities, attributes or angle brackets', () => {
  const extras = [
    'Extra session 6am&ndash 7am',
    'Extra session 6am&#8211 7am',
    'Extra session 6am&amp;ndash;7am',
    'Extra session 6am&ensp;–&ensp;7am',
    "Extra session 6am <span title='2 > 1'>–</span> 7am",
    'Extra session <6am–7am>',
    'Note: early entry < 6am–7am for members >',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('no split when an extra range carries other zone suffixes, offsets or wording before its separator', () => {
  const extras = [
    'Extra session 6am WST – 7am WST',
    'Extra session 6am (UTC+11:00) – 7am',
    'Extra session 6am Sydney time – 7am',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('no split when a chain tail starts the following line', () => {
  for (const tail of ['–9pm', 'to 9pm', '(then –9pm late)']) {
    const text = ['Thursday 3 Dec: 2pm–5pm', 'Friday 4 Dec: 8am–5pm', tail, 'Saturday 5 Dec: 8am–5pm'].join('\n')
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, tail)
  }
})

test('no split when a range is separated by prose, parentheses or an o’clock time', () => {
  // Red-team round five: the remainder scan treats a separator with a
  // time in a short window on both sides as a range, however much prose
  // sits between the parts; o'clock is a time like any other.
  const extras = [
    'Extra session 6am in the early morning – 7am',
    'Extra session 6am on the Saturday morning – 7am',
    'Extra session 6am (Sydney time) – 7am',
    'Extra session 6am day 2 session – 7am',
    'Extra session 6am early-morning session – 7am',
    'Extra session 6am, morning session – 7am',
    'Extra session 6am – morning session 7am',
    'Extra session 6am AEST (Sydney) – 7am',
    "Extra session 6 o'clock–7 o'clock",
    "Happy hour 5 o'clock to 7 o'clock",
    'Extra session 6am <span title="&quot;">–</span> 7am',
    'Extra session 6am <span title="&quot;Sale">–</span> 7am',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('no split when a range is stated as between-and, apostrophe-less o’clock, a long prose gap, or noon', () => {
  // Red-team round six.
  const extras = [
    'Early entry between 6am and 7am for members.',
    'Cafe open between 6am and 7am.',
    'Extra session 6 o clock–7 o clock',
    'Extra session 6oclock–7oclock',
    'Extra session 6am – the early morning session for members, guests and keen bargain hunters alike 7am',
    'Extra session 6am in the early morning before the warehouse doors open for the general public – 7am',
    'Extra session noon–2pm',
    'Extra session midday–2pm',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('no split when a prose gap contains an abbreviation or punctuation', () => {
  // Red-team round seven: a period inside "e.g." or "incl." is not a
  // sentence break. On one line, a separator with a time on each side
  // is a range whatever punctuation the gap carries.
  const extras = [
    'Extra session 6am e.g. members – 7am',
    'Extra session 6am (AEST) approx. – 7am',
    'Extra session 6am incl. GST – 7am',
    'Extra session 6am – approx. 7am',
    'Extra session 6am to approx. 7am',
    'Extra session 6am – wow! 7am',
    'Extra session 6am? – 7am',
    'Early entry 6am incl. GST – 7am for members',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('no split when an abbreviation and a line wrap combine around a separator', () => {
  // Red-team round eight: one gap fails the line test (a wrap), the
  // other fails a naive sentence test (an abbreviation's period). An
  // abbreviation is not a sentence break, so the sentence pairing holds.
  const extras = [
    'Early entry 6am incl. GST –\n7am for members.',
    'Early entry 6am incl. GST\n– 7am for members.',
    'Early entry 6am incl. GST\n– approx.\n7am for members.',
    'Early entry 6am e.g. members –\n7am sharp.',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('no split when a wrapped gap carries an unlisted capitalised abbreviation', () => {
  // Red-team round nine: the abbreviation list cannot enumerate copy.
  // A period after a short capitalised word (Hwy., Cres., AEST.) is an
  // abbreviation by shape, not a sentence break.
  const extras = [
    'Early entry 6am via Pacific Hwy. –\n7am for members.',
    'Early entry 6am via Rose Cres. –\n7am for members.',
    'Early entry 6am –\nvia Pacific Hwy. 7am for members.',
    'Early entry 6am off Pacific Hwy. –\n7am sharp.',
    'Early entry 6am AEST. –\n7am for members.',
  ]
  for (const extra of extras) {
    const text = `${WAREHOUSE_DESCRIPTION}\n${extra}`
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, extra)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, extra)
  }
})

test('a Day 1 / Day 2 / Day 3 schedule attempt is flagged, never silent', () => {
  const numeric = ['Day 1: 2pm–5pm', 'Day 2: 8am–5pm', 'Day 3: 8am–5pm'].join('\n')
  assert.equal(splitScheduleForSpan(numeric, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(numeric, WAREHOUSE_SPAN), { kind: 'partial' })
  const spelled = ['Day One: 2pm–5pm', 'Day Two: 8am–5pm', 'Day Three: 8am–5pm'].join('\n')
  assert.equal(splitScheduleForSpan(spelled, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(spelled, WAREHOUSE_SPAN), { kind: 'partial' })
})

test('a dated gap attempt whose gap words carry punctuation is flagged, never silent', () => {
  const attempts = [
    ['Thursday 3 Dec: 6am incl. GST – 7am', 'Friday 4 Dec: 6am incl. GST – 7am', 'Saturday 5 Dec: 6am incl. GST – 7am'],
    ['3 Dec: 6am approx. – 7am', '4 Dec: 6am approx. – 7am', '5 Dec: 6am approx. – 7am'],
    ['3 Dec: 6am e.g. entry – 7am', '4 Dec: 6am e.g. entry – 7am', '5 Dec: 6am e.g. entry – 7am'],
    ['3 Dec: 6am AEST. – 7am', '4 Dec: 6am AEST. – 7am', '5 Dec: 6am AEST. – 7am'],
    ['3 Dec: 6am early-morning – 7am', '4 Dec: 6am early-morning – 7am', '5 Dec: 6am early-morning – 7am'],
  ]
  for (const lines of attempts) {
    const text = lines.join('\n')
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, lines[0])
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, lines[0])
  }
})

test('a schedule attempt in numeric, worded, gap or o’clock form is flagged, never silent', () => {
  const attempts = [
    ['5/12: 8am–12pm', '6/12: 8am–12pm'],
    ['Thursday 3 Dec doors: 2pm–5pm', 'Friday 4 Dec doors: 8am–5pm', 'Saturday 5 Dec doors: 8am–5pm'],
    ['3 Dec doors 2pm–5pm', '4 Dec doors 8am–5pm'],
    ['3 Dec: 6am Sydney time – 7am', '4 Dec: 6am Sydney time – 7am'],
    ["3 Dec: 6 o'clock–7 o'clock", "4 Dec: 6 o'clock–7 o'clock"],
  ]
  for (const lines of attempts) {
    const text = lines.join('\n')
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null, lines[0])
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' }, lines[0])
  }
})

test('entries carrying numeric-offset timezone suffixes still split', () => {
  const text = [
    'Thursday 3 Dec: 2pm (UTC+11:00) – 5pm',
    'Friday 4 Dec: 8am (UTC+11:00) – 5pm',
    'Saturday 5 Dec: 8am (UTC+11:00) – 5pm',
  ].join('\n')
  assert.deepEqual(splitScheduleForSpan(text, WAREHOUSE_SPAN), WAREHOUSE_SESSIONS)
})

test('entries carrying timezone suffixes still split', () => {
  const text = [
    'Thursday 3 Dec: 2pm AEST – 5pm AEST',
    'Friday 4 Dec: 8am AEST – 5pm AEST',
    'Saturday 5 Dec: 8am AEST – 5pm AEST',
  ].join('\n')
  assert.deepEqual(splitScheduleForSpan(text, WAREHOUSE_SPAN), WAREHOUSE_SESSIONS)
})

test('a full schedule in a format the entry grammar does not take is flagged, never split', () => {
  // The safety net must see these even though no entry parses: dot
  // times with meridiems, seconds, single-digit minutes.
  const formats = [
    ['Thursday 3 Dec: 2.00pm–5.00pm', 'Friday 4 Dec: 8.00am–5.00pm', 'Saturday 5 Dec: 8.00am–5.00pm'],
    ['Thursday 3 Dec: 14:00:00–17:00:00', 'Friday 4 Dec: 08:00:00–17:00:00', 'Saturday 5 Dec: 08:00:00–17:00:00'],
    ['Thursday 3 Dec: 2:5pm–5:5pm', 'Friday 4 Dec: 8:5am–5:5pm', 'Saturday 5 Dec: 8:5am–5:5pm'],
  ]
  for (const lines of formats) {
    const text = lines.join('\n')
    assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
    assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' })
  }
})

test('single times elsewhere in the text do not block the split', () => {
  // Doors, last entry, an opening time: single times are not ranges and
  // state no session the split would drop.
  const text = `${WAREHOUSE_DESCRIPTION}\nDoors 1:30pm. Last entry 4:30pm. The venue cafe opens at 7am.`
  assert.deepEqual(splitScheduleForSpan(text, WAREHOUSE_SPAN), WAREHOUSE_SESSIONS)
})

test('a weekday-less per-day schedule is flagged, never split', () => {
  const text = ['3 Dec: 2pm–5pm', '4 Dec: 8am–5pm', '5 Dec: 8am–5pm'].join('\n')
  assert.equal(splitScheduleForSpan(text, WAREHOUSE_SPAN), null)
  assert.deepEqual(classifyScheduleConflict(text, WAREHOUSE_SPAN), { kind: 'partial' })
})

test('a stored flattened row with an exact schedule in its description is clearly wrong', () => {
  assert.deepEqual(classifyScheduleConflict(WAREHOUSE_DESCRIPTION, WAREHOUSE_SPAN), {
    kind: 'split',
    sessions: WAREHOUSE_SESSIONS,
  })
})

test('plain prose over a multi-day span is no conflict', () => {
  const text = 'A three-day celebration of street food, with stalls from forty local makers and live music throughout.'
  assert.equal(classifyScheduleConflict(text, WAREHOUSE_SPAN), null)
})
