import assert from 'node:assert/strict'
import test from 'node:test'
import { emailIdentityCandidateDomains, normaliseEmailIdentity } from './email-normalise'
import { emailSuppressed } from './email-suppression'

test('plus-tag variants collapse to the base inbox on any domain', () => {
  assert.equal(normaliseEmailIdentity('Victim+1@Example.com'), 'victim@example.com')
  assert.equal(normaliseEmailIdentity('victim+anything.else@example.com'), 'victim@example.com')
  assert.equal(normaliseEmailIdentity(' victim@example.com '), 'victim@example.com')
})

test('Gmail dot variants and googlemail collapse; other domains keep dots', () => {
  assert.equal(normaliseEmailIdentity('v.i.c.t.i.m@gmail.com'), 'victim@gmail.com')
  assert.equal(normaliseEmailIdentity('victim@googlemail.com'), 'victim@gmail.com')
  assert.equal(normaliseEmailIdentity('v.i.c+tag@googlemail.com'), 'vic@gmail.com')
  assert.equal(normaliseEmailIdentity('v.i.c.t.i.m@example.com'), 'v.i.c.t.i.m@example.com')
})

test('malformed values pass through lowercased, never crash', () => {
  assert.equal(normaliseEmailIdentity(''), '')
  assert.equal(normaliseEmailIdentity(null), '')
  assert.equal(normaliseEmailIdentity('Not-An-Email'), 'not-an-email')
  assert.equal(normaliseEmailIdentity('+tag@example.com'), '+tag@example.com')
})

test('candidate domains cover both Gmail spellings only for Gmail identities', () => {
  assert.deepEqual(emailIdentityCandidateDomains('victim@gmail.com'), ['gmail.com', 'googlemail.com'])
  assert.deepEqual(emailIdentityCandidateDomains('victim@example.com'), ['example.com'])
})

test('suppression follows the normalised inbox: variants of a suppressed address stay suppressed', async () => {
  const suppressed = new Set(['victim@example.com', 'person@gmail.com'])
  const deps = { lookup: async (email: string) => suppressed.has(email) }
  assert.equal(await emailSuppressed('victim@example.com', deps), true)
  assert.equal(await emailSuppressed('victim+spam@example.com', deps), true)
  assert.equal(await emailSuppressed('p.e.r.s.o.n@googlemail.com', deps), true)
  assert.equal(await emailSuppressed('someone.else@example.com', deps), false)
  assert.equal(await emailSuppressed('victim2@example.com', deps), false)
})
