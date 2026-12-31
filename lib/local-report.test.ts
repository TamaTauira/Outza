import assert from 'node:assert/strict'
import test from 'node:test'
import { REPORT_REASONS } from './trust-shared'
import { localListingHold, localReportSummary, parseLocalReportInput } from './local-report'

test('every report reason the event form offers is accepted for a local listing', () => {
  for (const r of REPORT_REASONS) {
    const parsed = parseLocalReportInput({ reason: r.key, details: 'extra detail' })
    assert.equal(parsed.ok, true, r.key)
    if (parsed.ok) assert.equal(parsed.reason, r.key)
  }
})

test('a missing or unknown reason is refused with the event form’s wording', () => {
  assert.deepEqual(parseLocalReportInput({}), { ok: false, error: 'Please choose what is wrong.' })
  assert.deepEqual(parseLocalReportInput({ reason: 'SPAM' }), { ok: false, error: 'Please choose what is wrong.' })
  assert.deepEqual(parseLocalReportInput(null), { ok: false, error: 'Please choose what is wrong.' })
})

test('OTHER needs details, other reasons do not', () => {
  assert.deepEqual(parseLocalReportInput({ reason: 'OTHER' }), { ok: false, error: 'Please tell us what is wrong.' })
  assert.deepEqual(parseLocalReportInput({ reason: 'OTHER', details: '   ' }), { ok: false, error: 'Please tell us what is wrong.' })
  assert.equal(parseLocalReportInput({ reason: 'OTHER', details: 'It is a private party' }).ok, true)
  assert.equal(parseLocalReportInput({ reason: 'WRONG_DATE' }).ok, true)
})

test('details are trimmed and capped at the event form’s 2000 characters', () => {
  const parsed = parseLocalReportInput({ reason: 'WRONG_VENUE', details: `  ${'x'.repeat(2500)}  ` })
  assert.equal(parsed.ok, true)
  if (parsed.ok) assert.equal(parsed.details?.length, 2000)
  const blank = parseLocalReportInput({ reason: 'WRONG_VENUE', details: '   ' })
  assert.equal(blank.ok, true)
  if (blank.ok) assert.equal(blank.details, null)
})

test('the optional email is validated and capped like the event form’s', () => {
  assert.deepEqual(parseLocalReportInput({ reason: 'CANCELLED', email: 'not-an-email' }), { ok: false, error: 'That email address doesn’t look right' })
  const good = parseLocalReportInput({ reason: 'CANCELLED', email: '  reader@example.com ' })
  assert.equal(good.ok, true)
  if (good.ok) assert.equal(good.email, 'reader@example.com')
  const none = parseLocalReportInput({ reason: 'CANCELLED' })
  assert.equal(none.ok, true)
  if (none.ok) assert.equal(none.email, '')
})

test('the hold needs three distinct identified reporters', () => {
  assert.equal(localListingHold([]), false)
  assert.equal(localListingHold([{ userId: 'user-a' }, { userId: 'user-b' }]), false)
  assert.equal(localListingHold([{ userId: 'user-a' }, { userId: 'user-b' }, { userId: 'user-c' }]), true)
  assert.equal(
    localListingHold([{ userId: 'user-a' }, { userId: 'user-b' }, { userId: 'user-c' }, { userId: 'user-d' }]),
    true,
  )
})

test('one reporter filing under several reasons still counts once', () => {
  assert.equal(localListingHold([{ userId: 'user-a' }, { userId: 'user-a' }, { userId: 'user-a' }]), false)
  assert.equal(localListingHold([{ userId: 'user-a' }, { userId: 'user-a' }, { userId: 'user-b' }]), false)
})

test('guest address variants are one reporter and cannot hold a listing alone', () => {
  // The red-delta bypass: three reasons as victim@x / victim+1@x /
  // VICTIM@x used to count as three distinct reporters.
  assert.equal(
    localListingHold([{ email: 'victim@x.example' }, { email: 'victim+1@x.example' }, { email: 'VICTIM@x.example' }]),
    false,
  )
  assert.equal(
    localListingHold([{ email: 'v.i.c.t.i.m@gmail.com' }, { email: 'victim@googlemail.com' }, { email: 'victim+tag@gmail.com' }]),
    false,
  )
  // Variants plus two genuinely other reporters do hold.
  assert.equal(
    localListingHold([
      { email: 'victim@x.example' },
      { email: 'victim+1@x.example' },
      { email: 'other@x.example' },
      { userId: 'user-a' },
    ]),
    true,
  )
  // An account id never collides with a typed address.
  assert.equal(
    localListingHold([{ userId: 'victim@x.example' }, { email: 'victim@x.example' }, { email: 'other@x.example' }]),
    true,
  )
})

test('trailing-dot and degenerate variants cannot hold a listing alone (red delta-2 M-a′)', () => {
  // Each triple is one guest (or no identified reporter at all)
  // filing under three reasons; none may trip the hold.
  assert.equal(
    localListingHold([{ email: 'a@x.example' }, { email: 'a@x.example.' }, { email: 'a@x.example..' }]),
    false,
  )
  assert.equal(
    localListingHold([{ email: '+1@x.example' }, { email: '+2@x.example' }, { email: '+3@x.example' }]),
    false,
  )
  assert.equal(
    localListingHold([{ email: '.@gmail.com' }, { email: '..@gmail.com' }, { email: '...@gmail.com' }]),
    false,
  )
  assert.equal(
    localListingHold([
      { email: 'victim@gmail.com' },
      { email: 'victim@gmail.com.' },
      { email: 'v.i.c.t.i.m@gmail.com.' },
    ]),
    false,
  )
  // Trailing-dot variants plus two genuinely other reporters do hold.
  assert.equal(
    localListingHold([
      { email: 'a@x.example' },
      { email: 'a@x.example.' },
      { email: 'other@x.example' },
      { userId: 'user-a' },
    ]),
    true,
  )
})

test('anonymous reports never trip the hold on their own', () => {
  assert.equal(localListingHold([{}, {}, {}]), false)
  assert.equal(localListingHold([{ userId: null, email: null }, { userId: 'user-a' }, {}, { userId: 'user-b' }]), false)
  assert.equal(localListingHold([{}, { userId: 'user-a' }, { userId: 'user-b' }, { userId: 'user-c' }]), true)
})

test('the trust-queue summary names the reason and trims long titles', () => {
  assert.equal(localReportSummary('WRONG_DATE', 'Salamanca Market'), 'Local listing report: Wrong date or time — Salamanca Market')
  const long = localReportSummary('OTHER', 'x'.repeat(120))
  assert.equal(long, `Local listing report: Something else — ${'x'.repeat(80)}`)
})
