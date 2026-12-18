import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import {
  CATALOGUE_IDS,
  REMINDER_CLASSIFICATION_RULE,
  catalogueEntry,
  catalogueSpecs,
  renderTemplate,
  templateMailHeaders,
  type TemplateId,
} from './email-catalogue'
import { listUnsubscribeHeaders, resetEmailTransportForTests, sendEmail, setEmailTestAdapters } from './email'
import { LEGAL_DOCS } from './legal-docs'
import { PRIVACY_CHANGE_NOTES, TERMS_CHANGE_NOTES, changeNotesFor } from './legal-notice'
import { assemblePromoterReport, previewPromoterReport, weekFiguresByEvent } from './promoter-report'

// ---------------------------------------------------------------------------
// P1-1 — legal notices say what changed (L1, L2)
// ---------------------------------------------------------------------------

test('change notes are per-version records, seeded for the live versions', () => {
  assert.deepEqual(changeNotesFor('terms', LEGAL_DOCS.terms.version), TERMS_CHANGE_NOTES[LEGAL_DOCS.terms.version])
  assert.deepEqual(changeNotesFor('privacy', LEGAL_DOCS.privacy.version), PRIVACY_CHANGE_NOTES[LEGAL_DOCS.privacy.version])
  assert.ok((changeNotesFor('terms', LEGAL_DOCS.terms.version) ?? []).length >= 2)
  assert.ok((changeNotesFor('privacy', LEGAL_DOCS.privacy.version) ?? []).length >= 2)
})

test('a version with no change notes resolves to null, so the send anchors instead', () => {
  assert.equal(changeNotesFor('terms', '2999-01-01'), null)
  assert.equal(changeNotesFor('privacy', '2999-01-01'), null)
})

test('the legal-notice runner anchors a version with no notes before any send', () => {
  const src = readFileSync(new URL('./legal-notice.ts', import.meta.url), 'utf8')
  assert.match(src, /changeNotesFor\(doc, version\)/)
  assert.match(src, /anchored-no-notes/)
  // The notes check sits ahead of the recipient walk.
  assert.ok(src.indexOf('anchored-no-notes') < src.indexOf('walkRecipients('))
})

test('L1 renders its change bullets in HTML and text, with the new preheader', () => {
  const mail = renderTemplate('L1', {
    href: 'https://example.com/terms',
    bullets: ['The minimum account age is now 15.', 'Promoters get 14 days’ notice of changes.'],
  })
  assert.equal(mail.subject, 'We’ve updated our terms — please take a look')
  assert.match(mail.html, /The terms changed — the short version and the full text are inside\./)
  assert.match(mail.html, /The minimum account age is now 15\./)
  assert.match(mail.text, /- The minimum account age is now 15\./)
  assert.match(mail.text, /- Promoters get 14 days’ notice of changes\./)
  assert.match(mail.text, /The current terms stay in place until you accept\./)
})

test('L2 renders its change bullets in HTML and text, with the new preheader', () => {
  const mail = renderTemplate('L2', {
    href: 'https://example.com/privacy',
    bullets: ['We now share only grouped percentages with organisers.'],
  })
  assert.equal(mail.subject, 'A privacy update on VibePeep')
  assert.match(mail.html, /The privacy policy changed — what’s different is in this note\./)
  assert.match(mail.html, /We now share only grouped percentages with organisers\./)
  assert.match(mail.text, /- We now share only grouped percentages with organisers\./)
})

test('L1 without bullets fails closed in production, like L2 always did', () => {
  assert.throws(() => renderTemplate('L1', { href: 'https://example.com/terms' }), /missing required field\(s\): bullets/)
  assert.throws(() => renderTemplate('L2', { href: 'https://example.com/privacy' }), /missing required field\(s\): bullets/)
})

// ---------------------------------------------------------------------------
// P1-4 — P15 promoter weekly report
// ---------------------------------------------------------------------------

test('promoter report: new intro, catalogue preheader, aligned CTA, table in the text part', () => {
  const mail = assemblePromoterReport({
    greeting: 'Sam',
    rowsHtml: '<tr><td>Friday night</td></tr>',
    rowsText: 'Friday night (7 Nov 2026)\n  Totals since it went live: 120 views\n  This week: 40 views, 6 ticket clicks, 8 saves',
    referralBlock: '',
    recapHtml: '<p>Recap</p>',
    recapText: 'This week on VibePeep\nOpens: 40',
    audience: '',
    pro: true,
    home: 'https://example.com',
    unsub: 'https://example.com/unsubscribe/report?u=1',
  })
  assert.equal(mail.subject, 'Your VibePeep week, in one note')
  assert.match(mail.html, /Views, clicks and saves from the week, as we recorded them\./)
  assert.match(mail.html, /Hi Sam, here's the read on your listings\. The recap is this week; the table shows totals since each listing went live\./)
  assert.match(mail.html, /Open promoter tools/)
  assert.equal(mail.html.includes('Open Promoter Dashboard'), false)
  assert.equal(mail.html.includes('Figures are totals since each one went live'), false)
  // The plain-text part carries the per-event table again, not just the recap.
  assert.match(mail.text, /Friday night \(7 Nov 2026\)/)
  assert.match(mail.text, /This week: 40 views, 6 ticket clicks, 8 saves/)
  assert.match(mail.text, /Hi Sam, here's the read on your listings\. The recap is this week/)
})

test('week figures come from engagementDay rows and follow the recap counting rules', () => {
  const figures = weekFiguresByEvent(
    [
      { eventId: 'e1', kind: 'VIEW', count: 5 },
      { eventId: 'e1', kind: 'TICKET', count: 2 },
      { eventId: 'e1', kind: 'SAVE', count: 3 },
      { eventId: 'e1', kind: 'REACTION', count: 9 },
      { eventId: 'e2', kind: 'VIEW', count: 7 },
      { eventId: 'e2', kind: 'TICKET', count: 1 },
      { eventId: 'e2', kind: 'SAVE', count: 4 },
    ],
    new Set(['e1']),
  )
  // Unlocked event: every column counted; reactions are not a table column.
  assert.deepEqual(figures.get('e1'), { views: 5, ticketClicks: 2, saves: 3 })
  // Locked event: views/ticket clicks are private figures (not counted,
  // shown as Locked); saves still count, exactly as the recap counts them.
  assert.deepEqual(figures.get('e2'), { views: 0, ticketClicks: 0, saves: 4 })
})

test('the catalogue preview of P15 shows the week columns and the text table', () => {
  const mail = previewPromoterReport()
  assert.match(mail.html, /This week/)
  assert.match(mail.text, /This week: 40 views, 6 ticket clicks, 8 saves/)
})

// ---------------------------------------------------------------------------
// P1-6 — P19 trial-ending states the charge
// ---------------------------------------------------------------------------

test('P19 states the amount in the body and the end date in the subject', () => {
  const mail = renderTemplate('P19', {
    when: '27 November 2026',
    amount: '$29',
    href: 'https://example.com/promoter?tab=billing',
  })
  assert.equal(mail.subject, 'Your VibePeep free month ends on 27 November 2026')
  assert.match(
    mail.text,
    /The free month ends on 27 November 2026\. After that, \$29 a month is charged to your card unless you cancel before 27 November 2026 from Promoter billing\. Nothing is charged if you cancel in time\./,
  )
})

test('P19 without an amount fails closed in production — no blank-amount send', () => {
  assert.throws(
    () => renderTemplate('P19', { when: '27 November 2026', href: 'https://example.com/promoter?tab=billing' }),
    /missing required field\(s\): amount/,
  )
})

test('the trial-reminder caller formats the plan price and skips when it cannot be determined', () => {
  const src = readFileSync(new URL('./account-flow.ts', import.meta.url), 'utf8')
  assert.match(src, /formatAud\(cents\)/)
  assert.match(src, /reminder skipped: no plan price for subscription/)
  assert.match(src, /amount,/)
})

// ---------------------------------------------------------------------------
// P1-7 — one header policy, enforced in sendTemplate
// ---------------------------------------------------------------------------

test('listUnsubscribeHeaders refuses transactional kind unless forced', () => {
  const url = 'https://vibepeep.example/unsubscribe?u=1&k=abc'
  assert.deepEqual(listUnsubscribeHeaders({ kind: 'transactional', unsubscribeUrl: url }), {})
  assert.deepEqual(listUnsubscribeHeaders({ unsubscribeUrl: url }), {})
  const forced = listUnsubscribeHeaders({ kind: 'transactional', unsubscribeUrl: url, force: true })
  assert.equal(forced['List-Unsubscribe'], `<${url}>`)
  assert.equal(forced['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
})

test('templateMailHeaders is the policy for every kind', () => {
  // Transactional: no one-click headers.
  assert.deepEqual(templateMailHeaders('A1'), {})
  assert.deepEqual(templateMailHeaders('L1'), {})
  // Marketing without a user: the generic one-click endpoint.
  assert.match(templateMailHeaders('C11')['List-Unsubscribe'] ?? '', /\/api\/nl\/unsubscribe/)
  // Marketing with a user: the signed per-user one-click URL.
  assert.match(templateMailHeaders('C11', 'user-1')['List-Unsubscribe'] ?? '', /\/api\/nl\/unsubscribe\?u=user-1&k=/)
  // Report kinds carry a one-click header through the hub too.
  assert.match(templateMailHeaders('P15')['List-Unsubscribe'] ?? '', /\/api\/promoter\/report\/unsubscribe/)
  assert.match(templateMailHeaders('P15', 'user-1')['List-Unsubscribe'] ?? '', /\/api\/promoter\/report\/unsubscribe\?u=user-1&k=/)
  assert.match(templateMailHeaders('P16')['List-Unsubscribe'] ?? '', /\/api\/venues\/report\/unsubscribe/)
})

test('sendTemplate routes every kind through templateMailHeaders', () => {
  const src = readFileSync(new URL('./customer-mail.ts', import.meta.url), 'utf8')
  assert.match(src, /headers: templateMailHeaders\(id, userId\)/)
  assert.equal(src.includes('unsubscribeApiUrl'), false)
})

test('marketing mail without a user still resolves a footer unsubscribe', () => {
  const mail = renderTemplate('C11', { href: 'https://example.com/' })
  assert.match(mail.html, /\/unsubscribe/)
  assert.match(mail.text, /Unsubscribe: /)
})

// ---------------------------------------------------------------------------
// P1-8 — time-only moves stop announcing a "new date"
// ---------------------------------------------------------------------------

const C7_BASE = { event: 'Gig', venue: 'The Imperial', href: 'https://example.com/events/1' }

test('C7: a same-day time-only move uses the new-time copy, never "new date"', () => {
  const mail = renderTemplate('C7', { ...C7_BASE, oldDate: 'Sat 7 Nov', oldTime: '8:00pm', newDate: 'Sat 7 Nov', newTime: '7:30pm' })
  assert.equal(mail.subject, 'Gig has a new time')
  assert.match(mail.text, /Gig has a new time\. It was 8:00pm\. It’s now 7:30pm\. We’ve updated it on your Saved list and any Itinerary it was on\. Double-check the new details before you go\./)
  assert.equal(mail.text.includes('new date'), false)
  assert.match(mail.html, /A saved event has a new time\. The details are inside\./)
})

test('C7: a date change keeps the existing moved copy', () => {
  const mail = renderTemplate('C7', { ...C7_BASE, oldDate: 'Fri 6 Nov', oldTime: '8:00pm', newDate: 'Sat 7 Nov', newTime: '7:30pm' })
  assert.equal(mail.subject, 'Gig has a new date')
  assert.match(mail.text, /Gig has moved\. It was Fri 6 Nov at 8:00pm\. It’s now Sat 7 Nov at 7:30pm/)
  assert.match(mail.html, /A saved event has a new date\. The details are inside\./)
})

test('C7: a postponed event with no new date keeps the existing copy', () => {
  const mail = renderTemplate('C7', { ...C7_BASE, oldDate: 'Fri 6 Nov', oldTime: '8:00pm' })
  assert.equal(mail.subject, 'Gig has been postponed')
  assert.match(mail.text, /Gig has been postponed\. It was listed for Fri 6 Nov at 8:00pm/)
})

// ---------------------------------------------------------------------------
// P1-9 — plain text guaranteed by the core
// ---------------------------------------------------------------------------

const MAIL_ENV = ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_FROM']

function saveEnv() {
  return new Map(MAIL_ENV.map((name) => [name, process.env[name]]))
}

function restoreEnv(saved: Map<string, string | undefined>) {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  resetEmailTransportForTests()
}

function clearMailEnv() {
  for (const name of MAIL_ENV) delete process.env[name]
  resetEmailTransportForTests()
}

describe('sendEmail plain-text guarantee', { concurrency: 1 }, () => {
  test('the SMTP transport receives a derived non-empty text part for an HTML-only caller', async () => {
    const saved = saveEnv()
    clearMailEnv()
    process.env.SMTP_HOST = 'smtp.mail.yahoo.com'
    process.env.SMTP_USER = 'outza.promoter@yahoo.com'
    process.env.SMTP_PASS = 'app-password'
    const sent: { text?: string }[] = []
    setEmailTestAdapters({
      gapMs: 0,
      sentToday: async () => 0,
      sender: { sendMail: async (message) => { sent.push(message) } },
    })
    try {
      const derived = await sendEmail({ to: 'person@example.com', subject: 'Hello', html: '<p>Hi there</p>' })
      assert.equal(derived.ok, true)
      assert.ok(sent[0].text && sent[0].text.trim().length > 0)
      assert.match(sent[0].text ?? '', /Hi there/)
      // An empty text is treated as no text: the core still derives one.
      const empty = await sendEmail({ to: 'person@example.com', subject: 'Hello', html: '<p>Still derived</p>', text: '   ' })
      assert.equal(empty.ok, true)
      assert.match(sent[1].text ?? '', /Still derived/)
      // A supplied text part passes through untouched.
      const given = await sendEmail({ to: 'person@example.com', subject: 'Hello', html: '<p>Hi</p>', text: 'Given text, kept exactly.' })
      assert.equal(given.ok, true)
      assert.equal(sent[2].text, 'Given text, kept exactly.')
    } finally {
      restoreEnv(saved)
    }
  })

  test('the Resend transport receives a derived non-empty text part for an HTML-only caller', async () => {
    const saved = saveEnv()
    const originalFetch = globalThis.fetch
    clearMailEnv()
    process.env.RESEND_API_KEY = 're_test_key'
    let body: { text?: string } = {}
    globalThis.fetch = async (_url, init) => {
      body = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ id: 'email_789' }), { status: 200 })
    }
    try {
      const result = await sendEmail({ to: 'person@example.com', subject: 'Hello', html: '<p>Hi from HTML only</p>' })
      assert.equal(result.ok, true)
      assert.ok(body.text && body.text.trim().length > 0)
      assert.match(body.text ?? '', /Hi from HTML only/)
    } finally {
      globalThis.fetch = originalFetch
      restoreEnv(saved)
    }
  })
})

// ---------------------------------------------------------------------------
// P1-11 — reminder classification rule
// ---------------------------------------------------------------------------

test('the registry records the reminder rule and a rationale on every spec', () => {
  assert.match(REMINDER_CLASSIFICATION_RULE, /Reminders are marketing/)
  const specs = catalogueSpecs()
  assert.equal(specs.length, 51)
  assert.equal(CATALOGUE_IDS.length, 51)
  for (const row of specs) {
    assert.ok(typeof row.classification === 'string' && row.classification.trim().length > 10, row.id)
  }
})

test('C8 is reclassified as marketing, with its pre-wiring gates recorded', () => {
  const entry = catalogueEntry('C8')
  assert.equal(entry?.kind, 'marketing')
  assert.match(entry?.classification ?? '', /reminderOptIn/)
  assert.match(entry?.classification ?? '', /birthYear: \{ not: null \}/)
  assert.match(entry?.classification ?? '', /sendDueReminders/)
})

test('no other spec changes kind in this batch', () => {
  const expected: Record<string, string> = {
    A1: 'transactional', A2: 'transactional', A3: 'transactional', A4: 'transactional',
    A5: 'transactional', A6: 'transactional', A7: 'transactional', A8: 'transactional',
    L1: 'transactional', L2: 'transactional', L3: 'transactional',
    C1: 'transactional', C2: 'marketing', C3: 'marketing', C4: 'marketing', C5: 'transactional',
    C6: 'transactional', C7: 'transactional', C8: 'marketing', C9: 'transactional',
    C10: 'transactional', C11: 'marketing',
    P1: 'transactional', P2: 'transactional', P3: 'transactional', P4: 'transactional',
    P5: 'transactional', P6: 'transactional', P7: 'transactional', P8: 'transactional',
    P9: 'transactional', P10: 'transactional', P11: 'transactional', P12: 'transactional',
    P13: 'transactional', P14: 'transactional', P15: 'report', P16: 'report',
    P17: 'transactional', P18: 'transactional', P19: 'transactional',
    S1: 'transactional', S2: 'transactional', S3: 'transactional', S4: 'transactional',
    B1: 'transactional', B2: 'transactional', B3: 'transactional', B4: 'transactional',
    B5: 'transactional', B6: 'transactional',
  }
  for (const row of catalogueSpecs()) {
    assert.equal(row.kind, expected[row.id], row.id)
  }
  // The template id type stays the full registry.
  const ids: TemplateId[] = [...CATALOGUE_IDS] as TemplateId[]
  assert.equal(ids.length, 51)
})
