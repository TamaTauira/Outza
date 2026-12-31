import assert from 'node:assert/strict'
import test from 'node:test'
import { distinctReporterCount, emailIdentityCandidateDomains, isSafeEmailDomain, normaliseEmailIdentity, reporterIdentityKey } from './email-normalise'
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
})

test('trailing-dot domains canonicalise to the base inbox (red delta-2 M-a′)', () => {
  // The report routes' regex accepts these shapes; each triple used
  // to count as three distinct reporters and trip a hold alone.
  for (const variant of ['a@x.example', 'a@x.example.', 'a@x.example..']) {
    assert.equal(normaliseEmailIdentity(variant), 'a@x.example', variant)
  }
  assert.equal(
    distinctReporterCount([{ email: 'a@x.example' }, { email: 'a@x.example.' }, { email: 'a@x.example..' }]),
    1,
  )
  // A trailing dot must not defeat the Gmail dot/googlemail rules.
  for (const variant of ['victim@gmail.com', 'victim@gmail.com.', 'v.i.c.t.i.m@gmail.com.', 'victim@googlemail.com.']) {
    assert.equal(normaliseEmailIdentity(variant), 'victim@gmail.com', variant)
  }
  assert.equal(
    distinctReporterCount([
      { email: 'victim@gmail.com' },
      { email: 'victim@gmail.com.' },
      { email: 'v.i.c.t.i.m@gmail.com.' },
    ]),
    1,
  )
  // Same class: leading/doubled empty domain labels are not a
  // distinct domain either.
  assert.equal(normaliseEmailIdentity('a@.x.example'), 'a@x.example')
  assert.equal(normaliseEmailIdentity('a@x..example'), 'a@x.example')
})

test('degenerate local parts have no identity, never a distinct one (red delta-2 M-a′)', () => {
  for (const variant of ['+1@x.example', '+2@x.example', '+3@x.example', '+tag@example.com']) {
    assert.equal(normaliseEmailIdentity(variant), '', variant)
  }
  for (const variant of ['.@gmail.com', '..@gmail.com', '...@gmail.com']) {
    assert.equal(normaliseEmailIdentity(variant), '', variant)
  }
  // Dots-only local/domain and a missing local part, same rule.
  assert.equal(normaliseEmailIdentity('.@x.example'), '')
  assert.equal(normaliseEmailIdentity('..@x.example'), '')
  assert.equal(normaliseEmailIdentity('a@...'), '')
  assert.equal(normaliseEmailIdentity('@x.example'), '')
  // Anonymous for the holds: three degenerate spellings are zero
  // identified reporters, not three.
  assert.equal(
    distinctReporterCount([{ email: '+1@x.example' }, { email: '+2@x.example' }, { email: '+3@x.example' }]),
    0,
  )
  assert.equal(distinctReporterCount([{ email: '.@gmail.com' }, { email: '..@gmail.com' }, { email: '...@gmail.com' }]), 0)
  assert.equal(reporterIdentityKey({ email: '+1@x.example' }), null)
  assert.equal(reporterIdentityKey({ email: 'a@x.example.' }), 'email:a@x.example')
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
  assert.equal(await emailSuppressed('victim@example.com.', deps), true)
  assert.equal(await emailSuppressed('p.e.r.s.o.n@googlemail.com', deps), true)
  assert.equal(await emailSuppressed('p.e.r.s.o.n@gmail.com.', deps), true)
  // A degenerate address looks up exact + '' — no such row, not suppressed.
  assert.equal(await emailSuppressed('+1@example.com', deps), false)
  assert.equal(await emailSuppressed('someone.else@example.com', deps), false)
  assert.equal(await emailSuppressed('victim2@example.com', deps), false)
})

test('candidate domains reject LIKE wildcards and malformed domains', () => {
  // The typed domain reaches an endsWith lookup; % and _ must never
  // ride into it as pattern wildcards.
  assert.deepEqual(emailIdentityCandidateDomains('a@%.gmail.com'), [])
  assert.deepEqual(emailIdentityCandidateDomains('a@_.com'), [])
  assert.deepEqual(emailIdentityCandidateDomains('a@gmail%.com'), [])
  assert.deepEqual(emailIdentityCandidateDomains('a@gm_ail.com'), [])
  assert.deepEqual(emailIdentityCandidateDomains('a@gmail.com.'), [])
  assert.deepEqual(emailIdentityCandidateDomains('a@localhost'), [])
  assert.deepEqual(emailIdentityCandidateDomains('not-an-email'), [])
  assert.equal(isSafeEmailDomain('gmail.com'), true)
  assert.equal(isSafeEmailDomain('mail.example.co.uk'), true)
  assert.equal(isSafeEmailDomain('xn--nxasmq6b.example'), true)
  assert.equal(isSafeEmailDomain('-bad.example'), false)
  assert.equal(isSafeEmailDomain('bad-.example'), false)
  assert.equal(isSafeEmailDomain('a..example'), false)
})

test('distinct reporters count normalised inboxes, accounts, and never anonymous rows', () => {
  assert.equal(distinctReporterCount([{ email: 'victim@x' }, { email: 'victim+1@x' }, { email: 'VICTIM@x' }]), 1)
  assert.equal(distinctReporterCount([{ userId: 'user-a' }, { userId: 'user-a' }, { email: 'a@example.com' }]), 2)
  assert.equal(distinctReporterCount([{}, { userId: null, email: null }, { email: '  ' }]), 0)
  assert.equal(reporterIdentityKey({ userId: 'user-a', email: 'victim@example.com' }), 'user:user-a')
  assert.equal(reporterIdentityKey({ email: 'Victim+1@Example.com' }), 'email:victim@example.com')
  assert.equal(reporterIdentityKey({}), null)
})
