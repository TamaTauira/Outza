import assert from 'node:assert/strict'
import test from 'node:test'
import { digestEmail } from './digest-mail'

const summary = {
  total: 42,
  lines: [
    { label: 'Time conflicts closed (listings unchanged)', count: 30 },
    { label: 'Possible duplicates judged', count: 12 },
  ],
  sample: [{ label: 'Possible duplicates judged', subject: 'Possible duplicate pair: "Jazz Night" and "Jazz Night Live" — The Vanguard, Sydney · Sat 6 Dec 2026', reason: 'Same listing (model 0.95; the deterministic matcher agrees).' }],
  adminUrl: 'https://example.test/admin/ops',
}

test('the digest leads with the bot summary and the spot-check sample', () => {
  const mail = digestEmail({
    items: [{ summary: 'A claim needs a person.', approveUrl: 'https://example.test/a', declineUrl: 'https://example.test/d' }],
    handled: 42,
    extra: 0,
    undoUrl: 'https://example.test/admin/ops',
    botSummary: summary,
  })
  assert.equal(mail.subject, 'VibePeep approvals: 1 item needs you')
  const summaryAt = mail.html.indexOf('What the bots decided')
  const itemAt = mail.html.indexOf('A claim needs a person.')
  assert.ok(summaryAt >= 0 && itemAt > summaryAt, 'summary must render before the waiting items')
  assert.ok(mail.html.includes('Time conflicts closed (listings unchanged): 30'))
  assert.ok(mail.html.includes('Spot-check sample'))
  // The card names the actual pair, so the owner can judge it.
  assert.ok(mail.html.includes('Possible duplicate pair: &quot;Jazz Night&quot;'))
  assert.ok(mail.text.includes('Possible duplicate pair: "Jazz Night"'))
  assert.ok(mail.text.includes('Possible duplicates judged: 12'))
  assert.ok(mail.text.includes('Same listing (model 0.95; the deterministic matcher agrees).'))
  const textSummaryAt = mail.text.indexOf('What the bots decided')
  const textItemAt = mail.text.indexOf('A claim needs a person.')
  assert.ok(textSummaryAt >= 0 && textItemAt > textSummaryAt, 'summary must lead the text version too')
})

test('a week with nothing waiting still sends, with an adapted subject', () => {
  const mail = digestEmail({ items: [], handled: 42, extra: 0, undoUrl: 'https://example.test/admin/ops', botSummary: summary })
  assert.equal(mail.subject, 'VibePeep approvals: bots handled 42 this week — nothing waiting')
  assert.ok(mail.html.includes('What the bots decided'))
})

test('without a bot summary the email is the classic approvals email', () => {
  const mail = digestEmail({
    items: [{ summary: 'A claim needs a person.', approveUrl: 'https://example.test/a', declineUrl: 'https://example.test/d' }],
    handled: 3,
    extra: 0,
    undoUrl: 'https://example.test/admin/ops',
  })
  assert.equal(mail.subject, 'VibePeep approvals: 1 item needs you')
  assert.ok(!mail.html.includes('What the bots decided'))
})

test('a zero-total bot summary renders nothing extra', () => {
  const mail = digestEmail({
    items: [{ summary: 'A claim needs a person.', approveUrl: 'https://example.test/a', declineUrl: 'https://example.test/d' }],
    handled: 0,
    extra: 0,
    undoUrl: 'https://example.test/admin/ops',
    botSummary: { total: 0, lines: [], sample: [], adminUrl: 'https://example.test/admin/ops' },
  })
  assert.equal(mail.subject, 'VibePeep approvals: 1 item needs you')
  assert.ok(!mail.html.includes('What the bots decided'))
})

test('an empty sample shows the counts without a spot-check block', () => {
  const mail = digestEmail({
    items: [],
    handled: 3,
    extra: 0,
    undoUrl: 'https://example.test/admin/ops',
    botSummary: { total: 3, lines: [{ label: 'Held listings decided', count: 3 }], sample: [], adminUrl: 'https://example.test/admin/ops' },
  })
  assert.ok(mail.html.includes('Held listings decided: 3'))
  assert.ok(!mail.html.includes('Spot-check sample'))
})

test('sample subjects and reasons are escaped in the HTML part', () => {
  const mail = digestEmail({
    items: [],
    handled: 1,
    extra: 0,
    undoUrl: 'https://example.test/admin/ops',
    botSummary: {
      total: 1,
      lines: [{ label: 'Held listings decided', count: 1 }],
      sample: [{ label: 'Held listings decided', subject: '<script>alert(1)</script>', reason: 'A <b>bold</b> claim & "quotes"' }],
      adminUrl: 'https://example.test/admin/ops',
    },
  })
  assert.ok(!mail.html.includes('<script>alert(1)</script>'))
  assert.ok(mail.html.includes('&lt;script&gt;'))
  assert.ok(!mail.html.includes('A <b>bold</b> claim'))
})
