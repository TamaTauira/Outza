import assert from 'node:assert/strict'
import test from 'node:test'
import { digestEmail } from './digest-mail'

const summary = {
  total: 42,
  lines: [
    { label: 'Time conflicts closed (listings unchanged)', count: 30 },
    { label: 'Possible duplicates judged', count: 12 },
  ],
  sample: [{ label: 'Possible duplicates judged', reason: 'Same listing (model 0.95; the deterministic matcher agrees).' }],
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
