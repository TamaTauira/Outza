import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  clientIpFromHeaders,
  identityReportLimitDecision,
  reportAnonIpKey,
  reportIdentity,
  reportIdentityKey,
  reportIpKey,
  reportLimitMessage,
  REPORT_IDENTITY_LIMIT_PER_DAY,
  REPORT_IDENTITY_LIMIT_PER_HOUR,
  REPORT_WINDOW_DAY_MS,
  REPORT_WINDOW_HOUR_MS,
} from './report-rate-limit'

const NOW = new Date(Date.UTC(2026, 11, 7, 12, 0, 0))
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60 * 1000)

test('a first-time reporter is always allowed', () => {
  const d = identityReportLimitDecision([], NOW)
  assert.equal(d.allowed, true)
  assert.equal(d.retryAfterSec, 0)
  assert.equal(d.hourCount, 0)
  assert.equal(d.dayCount, 0)
})

test('a burst of reports on different listings is allowed up to the hour allowance', () => {
  // One timestamp per report; the decision only sees stored-report times, so a
  // burst across distinct targets is exactly this: counts under the limit.
  const nine = Array.from({ length: REPORT_IDENTITY_LIMIT_PER_HOUR - 1 }, (_, i) => minutesAgo(i + 1))
  assert.equal(identityReportLimitDecision(nine, NOW).allowed, true)
  const atLimit = [...nine, minutesAgo(30)]
  const d = identityReportLimitDecision(atLimit, NOW)
  assert.equal(d.hourCount, REPORT_IDENTITY_LIMIT_PER_HOUR)
  assert.equal(d.allowed, false)
  assert.equal(d.limitedBy, 'hour')
})

test('a flood past the hour allowance is blocked, with retry-after at the oldest report ageing out', () => {
  const flood = Array.from({ length: REPORT_IDENTITY_LIMIT_PER_HOUR + 25 }, (_, i) => minutesAgo(59 - i))
  const d = identityReportLimitDecision(flood, NOW)
  assert.equal(d.allowed, false)
  assert.equal(d.limitedBy, 'hour')
  // Oldest in-window report is 59 minutes old, so one minute remains.
  assert.equal(d.retryAfterSec, 60)
})

test('the day allowance blocks a slower flood that never trips the hour window', () => {
  // Thirty reports spread one every 45 minutes: never ten in any hour, but
  // the thirtieth stored report fills the day allowance.
  const spread = Array.from({ length: REPORT_IDENTITY_LIMIT_PER_DAY }, (_, i) => new Date(NOW.getTime() - i * 45 * 60 * 1000))
  const d = identityReportLimitDecision(spread, NOW)
  assert.equal(d.dayCount, REPORT_IDENTITY_LIMIT_PER_DAY)
  assert.equal(d.allowed, false)
  assert.equal(d.limitedBy, 'day')
})

test('the window recovers: reports older than the window stop counting', () => {
  const old = Array.from({ length: REPORT_IDENTITY_LIMIT_PER_HOUR + 5 }, () => new Date(NOW.getTime() - REPORT_WINDOW_HOUR_MS - 1000))
  const d = identityReportLimitDecision(old, NOW)
  assert.equal(d.hourCount, 0)
  assert.equal(d.allowed, true)
  const ancient = Array.from({ length: REPORT_IDENTITY_LIMIT_PER_DAY + 5 }, () => new Date(NOW.getTime() - REPORT_WINDOW_DAY_MS - 1000))
  const d2 = identityReportLimitDecision(ancient, NOW)
  assert.equal(d2.dayCount, 0)
  assert.equal(d2.allowed, true)
})

test('retry-after shrinks as the oldest in-window report approaches the window edge', () => {
  const base = Array.from({ length: REPORT_IDENTITY_LIMIT_PER_HOUR - 1 }, (_, i) => minutesAgo(i + 2))
  const early = identityReportLimitDecision([...base, minutesAgo(10)], NOW)
  const later = identityReportLimitDecision([...base, minutesAgo(10)], new Date(NOW.getTime() + 5 * 60 * 1000))
  assert.equal(early.allowed, false)
  assert.equal(later.allowed, false)
  assert.equal(early.retryAfterSec - later.retryAfterSec, 300)
})

test('identity keys are namespaced and independent per reporter', () => {
  const user = reportIdentity({ userId: 'user-a', email: 'a@example.com' })
  const emailOnly = reportIdentity({ userId: null, email: '  A@Example.com ' })
  const otherEmail = reportIdentity({ email: 'b@example.com' })
  assert.deepEqual(user, { type: 'user', value: 'user-a' })
  assert.deepEqual(emailOnly, { type: 'email', value: 'a@example.com' })
  assert.notEqual(reportIdentityKey(user!), reportIdentityKey(emailOnly!))
  assert.notEqual(reportIdentityKey(emailOnly!), reportIdentityKey(otherEmail!))
  // One identity's flood never judges another's: the decision is a pure
  // function of the timestamps it is handed.
  const flood = Array.from({ length: 100 }, () => minutesAgo(1))
  assert.equal(identityReportLimitDecision(flood, NOW).allowed, false)
  assert.equal(identityReportLimitDecision([], NOW).allowed, true)
  assert.equal(reportIdentity({}), null)
  assert.equal(reportIdentity({ email: '   ' }), null)
})

test('anonymous and general IP keys are independent, and never contain the raw address', () => {
  const ip = '203.0.113.7'
  assert.notEqual(reportIpKey(ip), reportAnonIpKey(ip))
  assert.equal(reportIpKey(ip), reportIpKey(ip))
  assert.notEqual(reportIpKey(ip), reportIpKey('203.0.113.8'))
  assert.equal(reportIpKey(ip).includes(ip), false)
  assert.equal(reportAnonIpKey(ip).includes(ip), false)
})

test('the client IP prefers the platform-set Vercel header over any forwarded-for value', () => {
  const headers = (map: Record<string, string>) => (name: string) => map[name] ?? null
  // A forged x-forwarded-for is ignored when the platform header is present.
  assert.equal(
    clientIpFromHeaders(headers({ 'x-vercel-forwarded-for': '203.0.113.7', 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' })),
    '203.0.113.7',
  )
  // Without it, the first hop of x-forwarded-for wins over x-real-ip.
  assert.equal(clientIpFromHeaders(headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1', 'x-real-ip': '198.51.100.2' })), '203.0.113.7')
  assert.equal(clientIpFromHeaders(headers({ 'x-real-ip': '198.51.100.2' })), '198.51.100.2')
  // An unusable platform value falls through to the next header, and no
  // usable header at all yields null.
  assert.equal(clientIpFromHeaders(headers({ 'x-vercel-forwarded-for': '  ', 'x-forwarded-for': '  ', 'x-real-ip': '198.51.100.2' })), '198.51.100.2')
  assert.equal(clientIpFromHeaders(headers({})), null)
  // Non-IP values never become a key: rotating garbage falls through
  // to the next header, and with nothing valid the answer is null
  // (the callers' shared unknown bucket), not a fresh key per forgery.
  assert.equal(clientIpFromHeaders(headers({ 'x-forwarded-for': 'unknown' })), null)
  assert.equal(clientIpFromHeaders(headers({ 'x-forwarded-for': 'garbage-1', 'x-real-ip': '198.51.100.2' })), '198.51.100.2')
  assert.equal(clientIpFromHeaders(headers({ 'x-vercel-forwarded-for': '999.1.1.1', 'x-forwarded-for': '203.0.113.7' })), '203.0.113.7')
  assert.equal(clientIpFromHeaders(headers({ 'x-forwarded-for': '2001:db8::1' })), '2001:db8::1')
})

test('the limit messages are truthful per window', () => {
  assert.match(reportLimitMessage('hour'), /short time/)
  assert.match(reportLimitMessage('day'), /today/)
})

test('email identity is the normalised inbox: plus/dot variants share one allowance', () => {
  const base = reportIdentity({ email: 'victim@example.com' })
  assert.deepEqual(reportIdentity({ email: 'Victim+1@Example.com' }), base)
  assert.deepEqual(reportIdentity({ email: 'victim+2@example.com' }), base)
  const gmail = reportIdentity({ email: 'person@gmail.com' })
  assert.deepEqual(reportIdentity({ email: 'p.e.r.s.o.n@googlemail.com' }), gmail)
  assert.deepEqual(reportIdentity({ email: 'person+tag@gmail.com' }), gmail)
  // Trailing-dot domains share the base allowance (red delta-2 M-a′),
  // and a degenerate address has no identity at all, so it falls
  // back to the anonymous IP bound instead of minting a fresh one.
  assert.deepEqual(reportIdentity({ email: 'victim@example.com.' }), base)
  assert.deepEqual(reportIdentity({ email: 'p.e.r.s.o.n@gmail.com.' }), gmail)
  assert.equal(reportIdentity({ email: '+1@example.com' }), null)
  assert.equal(reportIdentity({ email: '.@gmail.com' }), null)
  // Signed-in identity is unchanged: the account wins over any email.
  assert.deepEqual(reportIdentity({ userId: 'user-a', email: 'victim+1@example.com' }), { type: 'user', value: 'user-a' })
})

test('guest ack caps key on the normalised recipient and the IP, never the raw address', async () => {
  const { reportAckIpKey, reportAckRecipientKey, REPORT_ACK_RECIPIENT_LIMIT_PER_DAY } = await import('./report-rate-limit')
  assert.equal(reportAckRecipientKey('victim+1@example.com'), reportAckRecipientKey('victim@example.com'))
  assert.equal(reportAckRecipientKey('victim@example.com.'), reportAckRecipientKey('victim@example.com'))
  assert.equal(reportAckRecipientKey('p.e.r.s.o.n@googlemail.com'), reportAckRecipientKey('person@gmail.com'))
  // Degenerate addresses share one recipient hash, never a fresh
  // allowance per spelling.
  assert.equal(reportAckRecipientKey('+1@example.com'), reportAckRecipientKey('+2@example.com'))
  assert.equal(reportAckRecipientKey('.@gmail.com'), reportAckRecipientKey('+1@example.com'))
  assert.notEqual(reportAckRecipientKey('victim@example.com'), reportAckRecipientKey('other@example.com'))
  assert.equal(reportAckRecipientKey('victim@example.com').includes('victim'), false)
  assert.equal(reportAckIpKey('203.0.113.7'), reportAckIpKey('203.0.113.7'))
  assert.notEqual(reportAckIpKey('203.0.113.7'), reportAckIpKey('203.0.113.8'))
  assert.equal(reportAckIpKey('203.0.113.7').includes('203.0.113.7'), false)
  // The per-inbox daily ack bound is a small number, not the report bound.
  assert.ok(REPORT_ACK_RECIPIENT_LIMIT_PER_DAY <= 5)
})

test('the identity candidate fetch is capped newest-first on both tables, domain sanitised', async () => {
  const { REPORT_IDENTITY_CANDIDATE_TAKE } = await import('./report-rate-limit')
  // Sufficient for the decision: far past the 30/day identity
  // allowance the stored-row read has to judge, small enough that a
  // same-domain flood cannot pull an unbounded day into memory.
  assert.ok(REPORT_IDENTITY_CANDIDATE_TAKE >= REPORT_IDENTITY_LIMIT_PER_DAY)
  assert.ok(REPORT_IDENTITY_CANDIDATE_TAKE <= 1000)
  const source = readFileSync(new URL('./report-rate-limit.ts', import.meta.url), 'utf8')
  const fn = source.slice(source.indexOf('export async function recentIdentityReportTimestamps'))
  const body = fn.slice(0, fn.indexOf('\n}\n'))
  // All four fetches (user + email, both tables) capped newest-first.
  assert.equal(body.split("orderBy: { createdAt: 'desc' }").length - 1, 4)
  assert.equal(body.split('take: REPORT_IDENTITY_CANDIDATE_TAKE').length - 1, 4)
  assert.ok(body.includes('prisma.eventReport.findMany'), 'event table fetched')
  assert.ok(body.includes('prisma.localListingReport.findMany'), 'local table fetched')
  // The endsWith domain comes only from the sanitising helper, and a
  // rejected domain fetches nothing.
  assert.ok(body.includes('emailIdentityCandidateDomains(identity.value)'))
  assert.ok(body.includes('if (!domains.length) return []'))
})
