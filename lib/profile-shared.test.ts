import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { test } from 'node:test'
import { NextRequest } from 'next/server'
import { POST } from '../app/api/signup/route'
import { ProfileFields } from '../components/profile-fields'
import {
  aboutYouStatus, ageBandForYear, ageState, conservativeAge, includeInAudience, isUnder18, parseBirthYear, POSTCODE_ERROR, profileDigits, promoterAgeGateApplies,
  under16GeoBlock, UNDER16_BLOCK_MESSAGE, visibleAboutErrors,
} from './profile-shared'

const OCT = new Date('2026-10-30T02:00:00Z')
const DEC31 = new Date('2026-12-30T14:00:00Z')

test('conservative age is the youngest birthday in that year, Sydney time', () => {
  assert.equal(conservativeAge(2010, OCT), 15)
  assert.equal(conservativeAge(2008, OCT), 17)
  assert.equal(conservativeAge(2007, OCT), 18)
  assert.equal(conservativeAge(2010, DEC31), 16)
  assert.equal(ageBandForYear(2001, OCT), '18–24')
  assert.equal(ageBandForYear(2000, OCT), '25–34')
})

test('year of birth keeps 15+ and drops a full date', () => {
  assert.match(parseBirthYear('2013', OCT).error ?? '', /15 or older/)
  assert.match(parseBirthYear('2011', OCT).error ?? '', /15 or older/)
  assert.equal(parseBirthYear('2010', OCT).year, 2010)
  assert.match(parseBirthYear('1990-01-01', OCT).error ?? '', /year/)
  assert.equal(includeInAudience(2010, OCT), false)
  assert.equal(includeInAudience(2007, OCT), true)
  // Children's Code P0 (P0-PLAN §1.4): an unknown age is never an adult
  // in organiser audience insights.
  assert.equal(includeInAudience(null, OCT), false)
})

test('age state: a missing year is unascertained, never adult (Children’s Code P0)', () => {
  assert.equal(ageState(null, OCT), 'unascertained')
  assert.equal(ageState(undefined, OCT), 'unascertained')
  assert.equal(ageState(2010, OCT), 'child')
  assert.equal(ageState(2008, OCT), 'child')
  assert.equal(ageState(2007, OCT), 'adult')
  assert.equal(ageState(1990, OCT), 'adult')
  assert.equal(ageState(0, OCT), 'unascertained', 'corrupt year is not adult')
  assert.equal(ageState(-5, OCT), 'unascertained')
  assert.equal(ageState(1800, OCT), 'unascertained', 'older than any living person')
})

test('promoter age gate: only a promoter with no declared year is gated (F1 legacy gap)', () => {
  // The legacy population: PROMOTER role, verified email, no birth
  // year — the gate fires on the missing declaration alone.
  assert.equal(promoterAgeGateApplies('PROMOTER', null, OCT), true)
  assert.equal(promoterAgeGateApplies('PROMOTER', undefined, OCT), true)
  // A declared year ends the gate at any settled state: an adult,
  // and a declared 15–17 year old ('child'), who has made the
  // declaration the step exists to collect.
  assert.equal(promoterAgeGateApplies('PROMOTER', 1990, OCT), false)
  assert.equal(promoterAgeGateApplies('PROMOTER', 2010, OCT), false)
  // Operator roles and consumers are outside the promoter-API
  // population, declared or not (the client guard's population rule).
  assert.equal(promoterAgeGateApplies('ADMIN', null, OCT), false)
  assert.equal(promoterAgeGateApplies('CONSUMER', null, OCT), false)
  assert.equal(promoterAgeGateApplies('PARTNER', null, OCT), false)
  assert.equal(promoterAgeGateApplies(null, null, OCT), false)
  assert.equal(promoterAgeGateApplies(undefined, null, OCT), false)
})

test('EU, EEA and UK under-16s are blocked from the country header only', () => {
  assert.equal(under16GeoBlock('DE', 2011, OCT), UNDER16_BLOCK_MESSAGE)
  assert.equal(under16GeoBlock('gb', 2011, OCT), UNDER16_BLOCK_MESSAGE)
  assert.equal(under16GeoBlock('NO', 2011, OCT), UNDER16_BLOCK_MESSAGE)
  assert.equal(under16GeoBlock('DE', 2009, OCT), null)
  assert.equal(under16GeoBlock('AU', 2011, OCT), null)
  assert.equal(under16GeoBlock(null, 2011, OCT), null)
  assert.equal(under16GeoBlock('FR', null, OCT), null)
})

test('Save Details follows the age rule, not a dirty check or a string/number mismatch', () => {
  assert.equal(profileDigits('1987'), '1987')
  assert.equal(profileDigits('year 1987'), '1987')
  assert.equal(profileDigits('20 33'), '2033')
  assert.equal(profileDigits('12345'), '1234')

  const ready = aboutYouStatus('1987', '2033', { now: OCT })
  assert.equal(ready.canSave, true)
  assert.equal(ready.year, 1987)
  assert.equal(ready.yearError, undefined)
  assert.equal(ready.postcodeError, undefined)
  // A number must enable the same way a string does.
  assert.equal(aboutYouStatus(1987, '2033', { now: OCT }).canSave, true)
  assert.equal(aboutYouStatus('1987', '', { now: OCT }).canSave, true)
  assert.equal(aboutYouStatus('1987', '   ', { now: OCT }).canSave, true)
  assert.equal(visibleAboutErrors('1987', '2033', { now: OCT, yearTouched: true }).yearError, undefined)
  assert.equal(visibleAboutErrors('1987', '2033', { now: OCT }).postcodeError, undefined)

  const young = aboutYouStatus('2013', '', { now: OCT })
  assert.equal(young.canSave, false)
  assert.match(young.yearError ?? '', /15 or older/)
  assert.match(visibleAboutErrors('2013', '2033', { now: OCT }).yearError ?? '', /15 or older/)
  assert.equal(aboutYouStatus('2010', '', { now: OCT }).canSave, true)

  assert.match(aboutYouStatus('1900', '', { now: OCT }).yearError ?? '', /Please check the year/)
  assert.equal(visibleAboutErrors('198', '', { now: OCT }).yearError, undefined)
  assert.match(visibleAboutErrors('', '', { now: OCT, yearTouched: true }).yearError ?? '', /year you were born/)

  const partialPc = aboutYouStatus('1987', '203', { now: OCT })
  assert.equal(partialPc.canSave, false)
  assert.equal(partialPc.postcodeError, POSTCODE_ERROR)
  assert.equal(visibleAboutErrors('1987', '203', { now: OCT }).postcodeError, POSTCODE_ERROR)
  assert.equal(visibleAboutErrors('1987', '', { now: OCT }).postcodeError, undefined)

  const saving = aboutYouStatus('1987', '2033', { saving: true, now: OCT })
  assert.equal(saving.canSave, false)
  assert.equal(saving.yearError, undefined)

  assert.equal(aboutYouStatus('', '2033', { yearRequired: false, now: OCT }).canSave, true)
  assert.equal(aboutYouStatus('2013', '', { yearRequired: false, now: OCT }).canSave, false)
})

test('a valid year clears the red field state and an invalid one says why', () => {
  const valid = renderToStaticMarkup(createElement(ProfileFields, {
    birthYear: '1987', homePostcode: '2033', onBirthYear: () => {}, onPostcode: () => {}, idPrefix: 'acct', showNote: false,
  }))
  assert.match(valid, /value="1987"/)
  assert.match(valid, /value="2033"/)
  assert.match(valid, /aria-invalid="false"/)
  assert.doesNotMatch(valid, /border-destructive/)
  assert.doesNotMatch(valid, /role="alert"/)
  assert.match(valid, /inputMode="numeric"/)
  assert.match(valid, /autoComplete="off"/)
  assert.match(valid, /name="home-postcode"/)

  const invalid = renderToStaticMarkup(createElement(ProfileFields, {
    birthYear: '2013', homePostcode: '203', onBirthYear: () => {}, onPostcode: () => {}, idPrefix: 'acct', showNote: false,
    yearError: 'You need to be 15 or older to use VibePeep', postcodeError: 'Postcodes are 4 digits',
  }))
  assert.match(invalid, /aria-invalid="true"/)
  assert.match(invalid, /border-destructive/)
  assert.match(invalid, /You need to be 15 or older to use VibePeep/)
  assert.match(invalid, /Postcodes are 4 digits/)
  assert.doesNotMatch(invalid, /focus-visible:ring-foreground/)
})

test('the age gate reaches the server and the API holds the line (red review C1/H3)', () => {
  const gate = readFileSync(new URL('../components/age-gate.tsx', import.meta.url), 'utf8')
  // C1: an under-15 declaration is sent to PATCH /api/me (whose gate
  // branch hard-deletes the shell), not stopped in the form.
  assert.match(gate, /ageFloorOnly/)
  assert.match(gate, /birthYear: declaredYear/)
  // H3: the confirm and verify doors stay open to a gated user — they
  // are ascertainment paths themselves.
  assert.match(gate, /'\/digest\/confirm'/)
  assert.match(gate, /'\/verify-email'/)
  // H3: arriving at the age step re-arms the guard (no one-shot bounce).
  assert.match(gate, /bouncedFrom\.current = null/)
  const route = readFileSync(new URL('../app/api/me/route.ts', import.meta.url), 'utf8')
  // H3: a raw PATCH cannot arm role or marketing flags while the
  // account has no year on record.
  assert.match(route, /if \(!\('birthYear' in b\)\)/)
  assert.match(route, /currentYear\.birthYear == null/)
  // L2: the hard-delete branch is scoped to the gated roles.
  assert.match(route, /current\.role === 'CONSUMER' \|\| current\.role === 'PROMOTER'\)/)
  // Delta M1: a digest tick applied at a first declaration is honoured
  // only for an account created within the cookie's own day, and the
  // tick cookie is cleared when the shell is deleted.
  assert.match(route, /delete data\.emailOptIn/)
  assert.match(route, /24 \* 60 \* 60 \* 1000/)
  const clear = "document.cookie = 'vp-auth-digest=; Path=/; Max-Age=0'"
  assert.ok(gate.indexOf(clear) !== gate.lastIndexOf(clear), 'the tick cookie is cleared on both the success and account-closed paths')
})

test('account About you enables Save Details from validity and still writes the profile', () => {
  const account = readFileSync(new URL('../app/account/account-client.tsx', import.meta.url), 'utf8')
  const fields = readFileSync(new URL('../components/profile-fields.tsx', import.meta.url), 'utf8')
  const route = readFileSync(new URL('../app/api/me/route.ts', import.meta.url), 'utf8')
  assert.match(account, /disabled=\{!about\.canSave\}/)
  assert.doesNotMatch(account, /year === \(me\.birthYear/)
  assert.match(account, /body\.birthYear = check\.year/)
  assert.match(account, /method: 'PATCH'/)
  assert.match(account, /fetch\('\/api\/me', \{ cache: 'no-store' \}/)
  assert.match(account, /Details saved/)
  assert.match(fields, /onInput=\{sync\}/)
  assert.match(fields, /inputMode="numeric"/)
  assert.match(fields, /autoComplete="off"/)
  assert.match(fields, /name="birth-year"/)
  assert.match(fields, /aria-invalid=\{error \? true : false\}/)
  assert.match(fields, /variant=\{error \? 'error' : 'default'\}/)
  assert.match(route, /data\.birthYear = p\.year/)
  assert.match(route, /data\.homePostcode = pc \|\| null/)
  assert.match(route, /prisma\.user\.update/)
})

test('signup API requires a birth year before anything else (Children’s Code P0: ascertainment at the door)', async () => {
  // No birth year and a too-short password: the year check runs first,
  // so the request is refused with the year error before the password
  // rule — and before any account is written. (This supersedes the D2
  // deferral pin: the year moved to the form in P0-PLAN §1.1.)
  const res = await POST(new NextRequest('http://localhost/api/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'noyer@example.com', password: 'secret', role: 'CONSUMER' }),
  }))
  assert.equal(res.status, 400)
  const body = await res.json()
  assert.match(body.error, /year you were born/)
  assert.doesNotMatch(body.error, /at least 8 characters/)
})

test('signup API refuses an under-15 declaration before creating an account', async () => {
  const year = String(new Date().getFullYear() - 14)
  const res = await POST(new NextRequest('http://localhost/api/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'young@example.com', password: 'secret1', birthYear: year }),
  }))
  assert.equal(res.status, 400)
  const body = await res.json()
  assert.match(body.error, /15 or older/)
})

test('signup API blocks an EU under-16 before creating an account', async () => {
  // A 15-year-old passes the age floor but is still blocked from an
  // EU/EEA/UK country header by the geo rule. Pick the birth year by
  // conservative age rather than calendar subtraction: on 31 Dec
  // Sydney time conservativeAge steps up (everyone born that year
  // has had their birthday), so currentYear-16 is already 16 and the
  // geo rule correctly does not fire — this test failed every
  // 31 Dec until it asked for a year that is 15 today.
  const now = new Date()
  let birthYear = now.getFullYear() - 15
  while (conservativeAge(birthYear, now) > 15) birthYear += 1
  while (conservativeAge(birthYear, now) < 15) birthYear -= 1
  const year = String(birthYear)
  const res = await POST(new NextRequest('http://localhost/api/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vercel-ip-country': 'DE' },
    body: JSON.stringify({ email: 'young@example.com', password: 'secret1', birthYear: year }),
  }))
  assert.equal(res.status, 403)
  const body = await res.json()
  assert.equal(body.error, UNDER16_BLOCK_MESSAGE)
})

test('isUnder18 agrees with ageState on future/corrupt years', () => {
  assert.equal(isUnder18(3000, OCT), false, 'future year is unascertained, not a minor')
  assert.equal(ageState(3000, OCT), 'unascertained')
  assert.equal(isUnder18(2010, OCT), true)
  assert.equal(isUnder18(1990, OCT), false)
  assert.equal(isUnder18(null, OCT), false)
})
