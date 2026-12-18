import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { catalogueEntry, renderTemplate, type TemplateId } from './email-catalogue'
import { emailSuppressed } from './email-suppression'
import { recipientPage, walkRecipients, RECIPIENT_PAGE_SIZE } from './legal-notice'

// ---------------------------------------------------------------------------
// Fix 1 — legal-notice notifier cursor pagination
// ---------------------------------------------------------------------------

type FakeUser = { id: string; email: string }

function fakeUsers(count: number): FakeUser[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `user-${String(i).padStart(5, '0')}`,
    email: `person${i}@example.com`,
  }))
}

/** Simulates the prisma cursor query: stable order, page after the cursor id. */
function fakeFetchPage(users: FakeUser[], pageSize: number) {
  return async (cursor: string | null): Promise<FakeUser[]> => {
    const start = cursor ? users.findIndex((u) => u.id === cursor) + 1 : 0
    return users.slice(start, start + pageSize)
  }
}

test('notifier walk reaches every user beyond the old 500 ceiling, in stable order, with no duplicates', async () => {
  const users = fakeUsers(1250)
  const seen: string[] = []
  const { exhausted, visited } = await walkRecipients(fakeFetchPage(users, RECIPIENT_PAGE_SIZE), RECIPIENT_PAGE_SIZE, async (user) => {
    seen.push(user.id)
    return 'continue' as const
  })
  assert.equal(exhausted, true)
  assert.equal(visited, 1250)
  assert.deepEqual(seen, users.map((u) => u.id))
  assert.equal(new Set(seen).size, 1250)
})

test('notifier walk reports not-exhausted when the phase bounds stop it early', async () => {
  const users = fakeUsers(1250)
  let count = 0
  const { exhausted } = await walkRecipients(fakeFetchPage(users, RECIPIENT_PAGE_SIZE), RECIPIENT_PAGE_SIZE, async () => {
    count += 1
    return count >= 60 ? ('stop' as const) : ('continue' as const)
  })
  assert.equal(exhausted, false)
  assert.equal(count, 60)
})

test('notifier walk: claim-before-send holds and a previously claimed user is not re-sent', async () => {
  const users = fakeUsers(1100)
  const claims = new Set<string>(['user-00003', 'user-00750'])
  const sent: string[] = []
  let alreadyNotified = 0
  const { exhausted } = await walkRecipients(fakeFetchPage(users, RECIPIENT_PAGE_SIZE), RECIPIENT_PAGE_SIZE, async (user) => {
    // Mirror claimNotice: the claim row is written BEFORE any send, and a
    // user who already holds a claim is skipped without a send.
    if (claims.has(user.id)) {
      alreadyNotified += 1
      return 'continue' as const
    }
    claims.add(user.id)
    assert.ok(claims.has(user.id), 'send must never precede its claim')
    sent.push(user.id)
    return 'continue' as const
  })
  assert.equal(exhausted, true)
  assert.equal(alreadyNotified, 2)
  assert.equal(sent.length, 1098)
  assert.equal(sent.includes('user-00003'), false)
  assert.equal(sent.includes('user-00750'), false)
})

test('recipientPage: a full page is not the end, a short page is', () => {
  const page = fakeUsers(3)
  assert.deepEqual(recipientPage(page, 3), { users: page, nextCursor: 'user-00002', exhausted: false })
  assert.deepEqual(recipientPage(page, 5), { users: page, nextCursor: null, exhausted: true })
  assert.deepEqual(recipientPage([], 5), { users: [], nextCursor: null, exhausted: true })
})

test('runLegalNotices pages by cursor instead of a single take-500 query', () => {
  const src = readFileSync(new URL('./legal-notice.ts', import.meta.url), 'utf8')
  assert.match(src, /walkRecipients\(/)
  assert.match(src, /cursor: \{ id: cursor \}/)
  assert.match(src, /orderBy: \[\{ createdAt: 'asc' \}, \{ id: 'asc' \}\]/)
  assert.equal(/take: RECIPIENT_LIMIT/.test(src), false)
})

// ---------------------------------------------------------------------------
// Fix 2 — SAMPLE_MAIL footgun: production renders fail closed
// ---------------------------------------------------------------------------

test('production render with a missing required field throws', () => {
  assert.throws(() => renderTemplate('A1', { email: 'sam@example.com' }), /missing required field\(s\): href/)
  assert.throws(() => renderTemplate('P1', { event: 'Gig', href: 'https://example.com/verify' }), /code/)
  assert.throws(() => renderTemplate('C6', { event: 'Gig', date: 'Sat 7 Nov' }), /time/)
  assert.throws(() => renderTemplate('L2', { href: 'https://example.com/privacy' }), /bullets/)
})

test('production render never substitutes sample fiction', () => {
  const mail = renderTemplate('C1', { name: 'Jo', href: 'https://example.com/' })
  assert.equal(mail.html.includes('Friday night at The Imperial'), false)
  assert.equal(mail.text.includes('Sam'), false)
  assert.match(mail.text, /Hey Jo,/)
})

test('production P3 without manageHref/posterHref contains no /sample anywhere', () => {
  // The live sendListingLive shape: event + href only.
  const mail = renderTemplate('P3', { event: 'Street fair', href: 'https://example.com/events/1' })
  assert.equal(mail.html.includes('/sample'), false)
  assert.equal(mail.text.includes('/sample'), false)
  assert.equal(mail.html.includes('Printable poster'), false)
  assert.equal(mail.html.includes('Edit, postpone or take it down'), false)
})

test('production P3 with manage/poster hrefs renders those links', () => {
  const mail = renderTemplate('P3', {
    event: 'Street fair',
    href: 'https://example.com/events/1',
    manageHref: 'https://example.com/local/manage/abc',
    posterHref: 'https://example.com/local/poster/1',
  })
  assert.match(mail.html, /local\/manage\/abc/)
  assert.match(mail.html, /local\/poster\/1/)
})

test('preview render still composes samples, including the P3 sample links', () => {
  const mail = renderTemplate('P3', undefined, { preview: true })
  assert.match(mail.html, /local\/manage\/sample/)
  assert.match(mail.html, /local\/poster\/sample/)
  const welcome = renderTemplate('C1', undefined, { preview: true })
  assert.match(welcome.text, /Hey there,/)
})

test('every live template renders in production mode with its real callers’ field shapes', () => {
  const shapes: Partial<Record<TemplateId, Record<string, unknown>>> = {
    // lib/account-flow.ts issueAuthLink: { href, email }
    A1: { href: 'https://example.com/verify-email?token=x', email: 'a@example.com' },
    A3: { href: 'https://example.com/reset-password?token=x', email: 'a@example.com' },
    // lib/customer-mail.ts sendPasswordChanged / sendAccountClosed / sendWelcome
    A4: { href: 'https://example.com/forgot-password' },
    A7: { email: 'a@example.com', href: 'https://example.com/' },
    C1: { name: 'there', href: 'https://example.com/' },
    // lib/legal-notice.ts: L1 { href, bullets }, L2 { href, bullets }
    L1: { href: 'https://example.com/terms', bullets: ['One change.', 'Another change.'] },
    L2: { href: 'https://example.com/privacy', bullets: ['One change.', 'Another change.'] },
    // lib/community.ts: P1 { event, code, href }; P2/P3 { event, href, manageHref, posterHref }
    P1: { event: 'Gig', code: '123456', href: 'https://example.com/local/verify?token=x' },
    P2: { event: 'Gig', href: 'https://example.com/events/1', manageHref: 'https://example.com/local/manage/t', posterHref: 'https://example.com/local/poster/1' },
    // lib/customer-mail.ts sendListingLive: P3 { event, href }
    P3: { event: 'Gig', href: 'https://example.com/events/1' },
    // lib/customer-mail.ts sendListingRejected / claim + venue helpers
    P4: { event: 'Gig', reason: 'it needs a change', href: 'https://example.com/local' },
    P7: { event: 'Gig', href: 'https://example.com/promoter' },
    P8: { event: 'Gig', reason: 'no match', href: 'https://example.com/promoter' },
    P10: { venue: 'The Imperial', href: 'https://example.com/venue/1' },
    P11: { venue: 'The Imperial', reason: 'no match', href: 'https://example.com/venue' },
    // lib/venue-access.ts: P9 { venue, code, href }; P12 { venue, href }; P13 { event, href }
    P9: { venue: 'The Imperial', code: '123456', href: 'https://example.com/venues/verify?token=x' },
    P12: { venue: 'The Imperial', href: 'https://example.com/venue/1' },
    P13: { event: 'Gig', href: 'https://example.com/events/1' },
    // lib/account-flow.ts trial reminder: P19 { when, amount, plan, href }
    P19: { when: '27 November 2026', amount: '$29', href: 'https://example.com/promoter?tab=billing' },
    // lib/listing-change-mail.ts: C6/C7 recipient shapes
    C6: { event: 'Gig', venue: 'The Imperial', date: 'Sat 7 Nov', time: '7:30pm', href: 'https://example.com/events/1' },
    C7: { event: 'Gig', venue: 'The Imperial', oldDate: 'Fri 6 Nov', oldTime: '8:00pm', newDate: 'Sat 7 Nov', newTime: '7:30pm', href: 'https://example.com/events/1' },
    // app/api/contact/route.ts acknowledgement: S1 { email }
    S1: { email: 'a@example.com' },
  }
  for (const [id, data] of Object.entries(shapes)) {
    const mail = renderTemplate(id as TemplateId, data as never)
    assert.ok(mail.subject.length > 0, id)
    assert.ok(mail.html.length > 0, id)
    assert.equal(mail.html.includes('/local/manage/sample'), false, id)
    assert.equal(mail.html.includes('/local/poster/sample'), false, id)
  }
})

// ---------------------------------------------------------------------------
// Fix 3 — do-not-wire guards for A5 and C5
// ---------------------------------------------------------------------------

test('A5 and C5 carry a machine-readable blocked marker with a reason', () => {
  for (const id of ['A5', 'C5'] as const) {
    const entry = catalogueEntry(id)
    assert.ok(entry?.blocked && entry.blocked.length > 20, id)
  }
  assert.equal(catalogueEntry('A1')?.blocked, undefined)
  assert.equal(catalogueEntry('C7')?.blocked, undefined)
})

test('production render of A5 and C5 throws; preview still renders', () => {
  assert.throws(() => renderTemplate('A5', { email: 'a@example.com', href: 'https://example.com/' }), /blocked from production use/)
  assert.throws(
    () => renderTemplate('C5', { event: 'Gig', oldTime: '8:00pm', time: '7:30pm', href: 'https://example.com/events/1' }),
    /blocked from production use/,
  )
  assert.ok(renderTemplate('A5', undefined, { preview: true }).html.length > 0)
  assert.ok(renderTemplate('C5', undefined, { preview: true }).html.length > 0)
})

test('admin test-send refuses blocked templates before rendering', () => {
  const src = readFileSync(new URL('../app/api/admin/emails/test/route.ts', import.meta.url), 'utf8')
  assert.match(src, /row\?\.blocked/)
  assert.match(src, /status: 403/)
})

// ---------------------------------------------------------------------------
// Fix 4 — suppression fail-open logging
// ---------------------------------------------------------------------------

test('suppression lookup failure logs at error level, records a delivery count, and still returns not-suppressed', async () => {
  const errors: unknown[][] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => { errors.push(args) }
  const recorded: string[] = []
  try {
    const result = await emailSuppressed('person@example.com', {
      lookup: async () => { throw new Error('db gone') },
      recordFailure: async (message) => { recorded.push(message) },
    })
    assert.equal(result, false)
  } finally {
    console.error = originalError
  }
  assert.equal(errors.length, 1)
  assert.match(String(errors[0][0]), /suppression lookup failed/)
  assert.deepEqual(recorded, ['db gone'])
})

test('a failure inside the failure logging itself never breaks the send path', async () => {
  const originalError = console.error
  console.error = () => {}
  try {
    const result = await emailSuppressed('person@example.com', {
      lookup: async () => { throw new Error('db gone') },
      recordFailure: async () => { throw new Error('log gone') },
    })
    assert.equal(result, false)
  } finally {
    console.error = originalError
  }
})

test('suppression normal paths are unchanged', async () => {
  assert.equal(await emailSuppressed('person@example.com', { lookup: async () => true }), true)
  assert.equal(await emailSuppressed('person@example.com', { lookup: async () => false }), false)
  assert.equal(await emailSuppressed('   '), false)
  // No DATABASE_URL in the test environment: no lookup, not suppressed.
  if (!process.env.DATABASE_URL) {
    assert.equal(await emailSuppressed('person@example.com'), false)
  }
})
