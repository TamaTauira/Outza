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
import { listUnsubscribeHeaders, plainTextFromHtml, resetEmailTransportForTests, sendEmail, setEmailTestAdapters } from './email'
import { emailBodyCell, emailButton, emailDocument } from './email-brand'
import { sendTemplate } from './customer-mail'
import { eventMove } from './event-move'
import { emailDay, movedMailData } from './listing-change-mail'
import { siteUrl } from './site-url'
import { LEGAL_DOCS } from './legal-docs'
import { PRIVACY_CHANGE_NOTES, TERMS_CHANGE_NOTES, changeNotesFor } from './legal-notice'
import { assemblePromoterReport, loadPromoterReportWeekRows, previewPromoterReport, weekFiguresByEvent } from './promoter-report'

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

test('blank bullets fail closed too — an empty short version never sends', () => {
  assert.throws(
    () => renderTemplate('L1', { href: 'https://example.com/terms', bullets: [''] }),
    /missing required field\(s\): bullets/,
  )
  assert.throws(
    () => renderTemplate('L2', { href: 'https://example.com/privacy', bullets: ['  ', ''] }),
    /missing required field\(s\): bullets/,
  )
  // A blank among real bullets is dropped, not rendered as an empty item.
  const mail = renderTemplate('L1', { href: 'https://example.com/terms', bullets: ['', 'A real change.'] })
  assert.match(mail.text, /- A real change\./)
  assert.equal(mail.html.split('<li ').length - 1, 1)
})

test('the seeded privacy notes are the changes genuinely new in 2026-12-14', () => {
  // Seeded from a sentence-level diff of app/privacy/page.tsx against the
  // 2026-11-01 archive (lib/legal-previous.ts): grouped-percentage sharing
  // with the under-10 suppression and the under-18 insights/profiling
  // exclusion already existed in the prior version and must NOT be claimed
  // as new. What is new: the 15+ minimum (was 13) with the birth year asked
  // on every signup path, the tracking-controls setting, and the
  // always-unticked newsletter box.
  assert.deepEqual(PRIVACY_CHANGE_NOTES['2026-12-14'], [
    'We now ask everyone for their year of birth when they join, whichever way they sign up, so we can confirm you are 15 or over — the minimum age has risen from 13 to 15, and under-18s get extra privacy protections.',
    'Your controls: the “Store my email opens and clicks, and use my clicks to rank my picks” setting in your account’s email settings now lets you switch off open and click tracking in our emails.',
    'Your controls: the newsletter box now starts unticked at signup and everywhere else we offer the newsletter, so you are only subscribed when you tick it yourself.',
  ])
})

test('L1 body order: short version, then the bullets, then the acceptance sentences', () => {
  const mail = renderTemplate('L1', {
    href: 'https://example.com/terms',
    bullets: ['Bullet one for the order check.', 'Bullet two for the order check.'],
  })
  for (const part of [mail.html, mail.text]) {
    const intro = part.indexOf('The short version:')
    const firstBullet = part.indexOf('Bullet one for the order check.')
    const acceptance = part.indexOf('They apply to your account when you accept the new version')
    assert.ok(intro >= 0 && firstBullet > intro && acceptance > firstBullet, 'L1 must read intro → bullets → acceptance in both parts')
    assert.ok(part.indexOf('The current terms stay in place until you accept.') > acceptance)
  }
})

test('each legal doc preview shows its own sample bullets, not the other doc’s', () => {
  const l1 = renderTemplate('L1', undefined, { preview: true })
  assert.match(l1.text, /15 or older to hold a VibePeep account/)
  assert.equal(l1.text.includes('year of birth when they join'), false)
  const l2 = renderTemplate('L2', undefined, { preview: true })
  assert.match(l2.text, /year of birth when they join/)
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
  assert.match(mail.html, /Hi Sam, here's the read on your listings\. The table shows totals since each listing went live alongside this week's figures; the recap below is this week too\./)
  assert.match(mail.html, /Open promoter tools/)
  assert.equal(mail.html.includes('Open Promoter Dashboard'), false)
  assert.equal(mail.html.includes('Figures are totals since each one went live'), false)
  // The plain-text part carries the per-event table again, not just the recap.
  assert.match(mail.text, /Friday night \(7 Nov 2026\)/)
  assert.match(mail.text, /This week: 40 views, 6 ticket clicks, 8 saves/)
  assert.match(mail.text, /Hi Sam, here's the read on your listings\. The table shows totals since each listing went live alongside this week's figures/)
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
  // The 8-column table rides the shared responsive mechanism: wide table
  // for desktop, stacked stat cards at phone width.
  assert.match(mail.html, /class="statsWide"/)
  assert.match(mail.html, /class="statsStack"/)
  assert.match(mail.html, /class="statCard card"/)
  assert.match(mail.html, /Totals since it went live: <\/span>/)
  // Derived plain text keeps the table once — the phone cards are the
  // hidden duplicate and must not double the figures.
  const derived = plainTextFromHtml(mail.html)
  assert.equal(derived.split('Friday night').length - 1, 1)
})

test('the promoter report week load fails the send instead of mailing false zeroes', async () => {
  // Executed, not grepped: a rejecting week load returns the failure the
  // send path returns verbatim, so no false-zeroes mail can be assembled.
  const failed = await loadPromoterReportWeekRows(
    () => Promise.reject(new Error('engagementDay unavailable')),
    'user-1',
  )
  assert.deepEqual(failed, { ok: false, error: 'Week figures failed to load; report not sent' })
  const rows = [{ eventId: 'e1', day: '2026-12-18', kind: 'VIEW', count: 3 }]
  assert.deepEqual(await loadPromoterReportWeekRows(() => Promise.resolve(rows), 'user-1'), { ok: true, rows })
  // The send path is wired through that seam and returns its failure
  // before any mail is assembled or sent; the week window stays bounded
  // at both ends. (Scoped to the week-load block: an unrelated
  // `.catch(() => [])` later in the file, on the audience-insights
  // event lookup, is not this guarantee's business.)
  const src = readFileSync(new URL('./promoter-report.ts', import.meta.url), 'utf8')
  const loadAt = src.indexOf('const weekLoad = await loadPromoterReportWeekRows(')
  assert.ok(loadAt >= 0)
  const block = src.slice(loadAt, src.indexOf('const weekByEvent', loadAt))
  assert.match(block, /day: \{ gte: fromDay, lte: today \}/)
  assert.match(block, /if \(!weekLoad\.ok\) return weekLoad/)
  assert.equal(block.includes('.catch('), false)
  assert.ok(loadAt < src.indexOf('const letter = assemblePromoterReport('))
  assert.match(src, /rowsStackHtml: rowsStackCards\.join\(''\)/)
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
    /The free month ends on 27 November 2026\. After that, \$29 a month is charged to your card unless you cancel before then from Promoter billing\. Nothing is charged if you cancel in time\./,
  )
})

test('P19 without an amount fails closed in production — no blank-amount send', () => {
  assert.throws(
    () => renderTemplate('P19', { when: '27 November 2026', href: 'https://example.com/promoter?tab=billing' }),
    /missing required field\(s\): amount/,
  )
})

test('the trial-reminder caller states the amount the subscription will be charged', () => {
  const src = readFileSync(new URL('./account-flow.ts', import.meta.url), 'utf8')
  assert.match(src, /formatAud\(cents\)/)
  assert.match(src, /reminder skipped: no plan price for subscription/)
  assert.match(src, /amount,/)
  // Charge precedence: a pending plan effective on or before the charge
  // date wins; then the subscription's own recorded amount; the current
  // plan's catalogue price is only the fallback.
  assert.match(src, /row\.pendingPlanAt\.getTime\(\) <= row\.currentPeriodEnd\.getTime\(\)/)
  assert.match(src, /cents = row\.amountCents \?\? row\.plan\?\.monthlyCents \?\? null/)
  // The fallback path must not throw on a null plan.
  assert.match(src, /plan: row\.plan\?\.name/)
  // Already-cancelled trials are excluded in the query and in the loop:
  // no false coming-charge claim.
  assert.match(src, /cancelAtPeriodEnd: false/)
  assert.match(src, /if \(row\.cancelAtPeriodEnd\)/)
  // A pending-plan lookup error or missing plan fails closed — it never
  // falls back to the old amount.
  assert.match(src, /pending plan lookup failed for subscription/)
  assert.match(src, /pending plan not found for subscription/)
  assert.equal(src.includes('.catch(() => null)'), false)
  // A $0 pending plan is an explicit logged skip, not a silent vanish
  // and not a false charge claim.
  assert.match(src, /pending plan is \$0, no charge coming for subscription/)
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
  // Marketing with a user: the signed per-user one-click URL.
  assert.match(templateMailHeaders('C11', 'user-1')['List-Unsubscribe'] ?? '', /\/api\/nl\/unsubscribe\?u=user-1&iat=\d+&exp=\d+&k=/)
  assert.equal(templateMailHeaders('C11', 'user-1')['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
  // Report kinds with a user carry their signed one-click URLs.
  assert.match(templateMailHeaders('P15', 'user-1')['List-Unsubscribe'] ?? '', /\/api\/promoter\/report\/unsubscribe\?u=user-1&iat=\d+&exp=\d+&k=/)
  assert.match(templateMailHeaders('P16', 'user-1')['List-Unsubscribe'] ?? '', /\/api\/venues\/report\/unsubscribe\?u=user-1&iat=\d+&exp=\d+&k=/)
})

test('no signed target means no one-click claim — never an unsigned endpoint', () => {
  const saved = process.env.SUPPORT_EMAIL
  delete process.env.SUPPORT_EMAIL
  try {
    // Without a user there is no signed URL, and the generic unsigned
    // endpoints 400 on the missing u/k: no List-Unsubscribe-Post and no
    // https endpoint may be advertised, for any kind.
    for (const id of ['C11', 'C8', 'P15', 'P16'] as TemplateId[]) {
      const headers = templateMailHeaders(id)
      assert.equal(headers['List-Unsubscribe-Post'], undefined, id)
      assert.equal((headers['List-Unsubscribe'] ?? '').includes('https://'), false, id)
    }
    // C8 with a user still gets no newsletter one-click: that target
    // withdraws emailOptIn, not reminderOptIn.
    const c8 = templateMailHeaders('C8', 'user-1')
    assert.equal(c8['List-Unsubscribe-Post'], undefined)
    assert.equal((c8['List-Unsubscribe'] ?? '').includes('/api/nl/unsubscribe'), false)
  } finally {
    if (saved === undefined) delete process.env.SUPPORT_EMAIL
    else process.env.SUPPORT_EMAIL = saved
  }
})

test('a mailto entry may remain on its own, without a one-click claim', () => {
  const saved = process.env.SUPPORT_EMAIL
  process.env.SUPPORT_EMAIL = 'help@example.com'
  try {
    const headers = templateMailHeaders('C11')
    assert.equal(headers['List-Unsubscribe'], '<mailto:help@example.com?subject=unsubscribe>')
    assert.equal(headers['List-Unsubscribe-Post'], undefined)
    const c8 = templateMailHeaders('C8', 'user-1')
    assert.equal(c8['List-Unsubscribe'], '<mailto:help@example.com?subject=unsubscribe>')
    assert.equal(c8['List-Unsubscribe-Post'], undefined)
  } finally {
    if (saved === undefined) delete process.env.SUPPORT_EMAIL
    else process.env.SUPPORT_EMAIL = saved
  }
})

test('sendTemplate routes every kind through templateMailHeaders', () => {
  const src = readFileSync(new URL('./customer-mail.ts', import.meta.url), 'utf8')
  assert.match(src, /headers: templateMailHeaders\(id, userId\)/)
  assert.equal(src.includes('unsubscribeApiUrl'), false)
  // C8 never receives the newsletter footer unsubscribe via sendTemplate.
  assert.match(src, /kind === 'marketing' && id !== 'C8'/)
})

test('marketing mail without a user still resolves a footer unsubscribe', () => {
  const mail = renderTemplate('C11', { href: 'https://example.com/' })
  assert.match(mail.html, /\/unsubscribe/)
  assert.match(mail.text, /Unsubscribe: /)
})

test('template mail keeps its mailto List-Unsubscribe entry when a support address is set', () => {
  const saved = process.env.SUPPORT_EMAIL
  process.env.SUPPORT_EMAIL = 'help@example.com'
  try {
    const marketing = templateMailHeaders('C11', 'user-1')['List-Unsubscribe'] ?? ''
    assert.ok(marketing.startsWith('<mailto:help@example.com?subject=unsubscribe>, <https://'), marketing)
    const report = templateMailHeaders('P15', 'user-1')['List-Unsubscribe'] ?? ''
    assert.ok(report.startsWith('<mailto:help@example.com?subject=unsubscribe>, <https://'), report)
  } finally {
    if (saved === undefined) delete process.env.SUPPORT_EMAIL
    else process.env.SUPPORT_EMAIL = saved
  }
})

describe('sendTemplate end to end', { concurrency: 1 }, () => {
  test('a marketing send without a user carries the generic footer unsubscribe', async () => {
    const saved = saveEnv()
    clearMailEnv()
    process.env.SMTP_HOST = 'smtp.mail.yahoo.com'
    process.env.SMTP_USER = 'outza.promoter@yahoo.com'
    process.env.SMTP_PASS = 'app-password'
    const sent: { html?: string; headers?: Record<string, string> }[] = []
    setEmailTestAdapters({
      gapMs: 0,
      sentToday: async () => 0,
      sender: { sendMail: async (message) => { sent.push(message) } },
    })
    try {
      const result = await sendTemplate('C11', 'person@example.com', { href: 'https://example.com/' })
      assert.equal(result.ok, true)
      assert.equal(sent.length, 1)
      // The footer carries the generic unsubscribe page (not a per-user
      // signed link, and not an empty href).
      assert.ok(sent[0].html?.includes(`${siteUrl()}/unsubscribe`), 'generic footer unsubscribe present')
      assert.equal(sent[0].html?.includes('/unsubscribe?u='), false)
      // No user means no signed one-click target: the unsigned endpoint
      // (which would 400) is not advertised.
      assert.equal(sent[0].headers?.['List-Unsubscribe-Post'], undefined)
      assert.equal((sent[0].headers?.['List-Unsubscribe'] ?? '').includes('/api/nl/unsubscribe'), false)
    } finally {
      restoreEnv(saved)
    }
  })
})

// ---------------------------------------------------------------------------
// P1-8 — time-only moves stop announcing a "new date"
// ---------------------------------------------------------------------------

const C7_BASE = { event: 'Gig', venue: 'The Imperial', href: 'https://example.com/events/1' }

test('C7: a same-day time-only move uses the new-time copy, never "new date"', () => {
  const mail = renderTemplate('C7', { ...C7_BASE, oldDate: 'Sat 7 Nov', oldTime: '8:00pm', newDate: 'Sat 7 Nov', newTime: '7:30pm' })
  assert.equal(mail.subject, 'Gig has a new time')
  assert.match(mail.text, /Gig has a new time on Sat 7 Nov at The Imperial\. It was 8:00pm\. It’s now 7:30pm\. We’ve updated it on your Saved list and any Itinerary it was on\. Double-check the new details before you go\./)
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

test('C7 through the eventMove path: a different-year move with identical formatted days is a new date', () => {
  // 2 Nov 2024 and 2 Nov 2030 both format as "Sat 2 Nov" — the old
  // string-equality branch would have called this a time-only move.
  const previous = { date: new Date('2024-11-02T00:00:00.000Z'), time: '20:00' }
  const current = { date: new Date('2030-11-02T00:00:00.000Z'), time: '19:30' }
  const move = eventMove(previous, current)
  assert.ok(move)
  assert.equal(move.dayChanged, true)
  const data = movedMailData({ title: 'Gig', venueName: 'The Imperial' }, move, 'https://example.com/events/1')
  assert.equal(data.oldDate, emailDay(previous.date))
  assert.equal(data.oldDate, data.newDate) // identical strings — the trap
  const mail = renderTemplate('C7', data)
  assert.equal(mail.subject, 'Gig has a new date')
  assert.match(mail.text, /Gig has moved\./)
})

test('C7 through the eventMove path: a same-day time change is a new time', () => {
  const previous = { date: new Date('2026-11-07T00:00:00.000Z'), time: '20:00' }
  const current = { date: new Date('2026-11-07T00:00:00.000Z'), time: '19:30' }
  const move = eventMove(previous, current)
  assert.ok(move)
  assert.equal(move.dayChanged, false)
  const mail = renderTemplate('C7', movedMailData({ title: 'Gig', venueName: 'The Imperial' }, move, 'https://example.com/events/1'))
  assert.equal(mail.subject, 'Gig has a new time')
  assert.match(mail.text, /Gig has a new time on Sat 7 Nov at The Imperial\. It was 8:00pm\. It’s now 7:30pm\./)
})

test('C7: the same date and time never renders a false moved claim', () => {
  const mail = renderTemplate('C7', { ...C7_BASE, oldDate: 'Sat 7 Nov', oldTime: '8:00pm', newDate: 'Sat 7 Nov', newTime: '8:00pm' })
  assert.equal(mail.subject, 'Gig has an update')
  assert.equal(mail.text.includes('has moved'), false)
  assert.equal(mail.text.includes('new time'), false)
  assert.match(mail.text, /The listing for Gig has been updated\. It’s listed for Sat 7 Nov at 8:00pm at The Imperial\./)
})

test('C7: a generic update (status flip, no known previous values) claims no move', () => {
  const mail = renderTemplate('C7', { ...C7_BASE, oldDate: 'Sat 7 Nov', newDate: 'Sat 7 Nov', newTime: '8:00pm', detailsUpdated: true })
  assert.equal(mail.subject, 'Gig has an update')
  assert.equal(mail.text.includes('has moved'), false)
  assert.match(mail.text, /It’s listed for Sat 7 Nov at 8:00pm at The Imperial\./)
})

test('C7: a removed start time is stated as removed, never "now the listed time"', () => {
  const move = eventMove(
    { date: new Date('2026-11-07T00:00:00.000Z'), time: '20:00' },
    { date: new Date('2026-11-07T00:00:00.000Z'), time: null },
  )
  assert.ok(move)
  const data = movedMailData({ title: 'Gig', venueName: 'The Imperial' }, move, 'https://example.com/events/1')
  assert.equal(data.newTime, undefined)
  const mail = renderTemplate('C7', data)
  assert.equal(mail.subject, 'Gig has a time update')
  assert.match(mail.text, /Gig no longer shows a start time on Sat 7 Nov at The Imperial\. It was listed at 8:00pm\./)
  assert.equal(mail.text.includes('the listed time'), false)
})

test('C7: an added start time and a day move with the time removed stay truthful', () => {
  const added = renderTemplate('C7', { ...C7_BASE, oldDate: 'Sat 7 Nov', newDate: 'Sat 7 Nov', newTime: '8:00pm', dayChanged: false })
  assert.equal(added.subject, 'Gig has a time update')
  assert.match(added.text, /Gig now shows a start time on Sat 7 Nov at The Imperial: 8:00pm\./)
  const movedNoTime = renderTemplate('C7', { ...C7_BASE, oldDate: 'Fri 6 Nov', oldTime: '8:00pm', newDate: 'Sat 7 Nov', dayChanged: true })
  assert.equal(movedNoTime.subject, 'Gig has a new date')
  assert.match(movedNoTime.text, /It’s now Sat 7 Nov, with no start time shown at The Imperial\./)
  assert.equal(movedNoTime.text.includes('the listed time'), false)
})

test('the status path only claims a move on an actual date/time change', () => {
  const src = readFileSync(new URL('./listing-change-mail.ts', import.meta.url), 'utf8')
  assert.match(src, /const moved = nextStatus !== 'CANCELLED' && \(dayChanged \|\| timeChanged\)/)
  assert.match(src, /const genericUpdate = nextStatus === 'RESCHEDULED' && !moved/)
  assert.equal(src.includes("nextStatus === 'RESCHEDULED'\n    ||"), false)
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

  test('a real emailDocument derives readable text — no CSS, no title junk', async () => {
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
      const html = emailDocument({
        title: 'ZZZ Unique Document Title',
        preheader: 'A preheader line',
        rows: emailBodyCell('<h1>Your night, sorted</h1><p>The body copy sentence readers should see.</p>' + emailButton('https://example.com/go', 'Open the guide')),
        homeHref: 'https://example.com',
        banner: 'account',
      })
      const result = await sendEmail({ to: 'person@example.com', subject: 'Your night, sorted', html })
      assert.equal(result.ok, true)
      const text = sent[0].text ?? ''
      assert.match(text, /The body copy sentence readers should see\./)
      // The CTA survives derivation: label and URL, from the real
      // non-MSO button table.
      assert.match(text, /Open the guide \(https:\/\/example\.com\/go\)/)
      // The hidden preheader does not leak into the text part.
      assert.equal(text.includes('A preheader line'), false)
      assert.equal(text.includes('ZZZ Unique Document Title'), false)
      assert.equal(/color-scheme|@media|mso-|font-family\s*:/.test(text), false)
      assert.equal(text.trimStart().startsWith('{'), false)
      // The pure derivation agrees.
      assert.equal(plainTextFromHtml(html).includes('ZZZ Unique Document Title'), false)
      assert.match(plainTextFromHtml(html), /The body copy sentence readers should see\./)
      assert.match(plainTextFromHtml(html), /Open the guide \(https:\/\/example\.com\/go\)/)
      assert.equal(plainTextFromHtml(html).includes('A preheader line'), false)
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
  assert.equal(specs.length, 52)
  assert.equal(CATALOGUE_IDS.length, 52)
  for (const row of specs) {
    assert.ok(typeof row.classification === 'string' && row.classification.trim().length > 10, row.id)
  }
  const p20 = catalogueEntry('P20')
  assert.equal(p20?.kind, 'transactional')
  assert.match(p20?.classification ?? '', /outcome of a venue report/)
})

test('C8 is reclassified as marketing, with its pre-wiring gates recorded', () => {
  const entry = catalogueEntry('C8')
  assert.equal(entry?.kind, 'marketing')
  assert.match(entry?.classification ?? '', /reminderOptIn/)
  assert.match(entry?.classification ?? '', /birthYear: \{ not: null \}/)
  assert.match(entry?.classification ?? '', /sendDueReminders/)
  // The opt-out gate is recorded with the classification.
  assert.match(entry?.classification ?? '', /no one-click header and no footer unsubscribe/)
})

test('C8 render carries no newsletter unsubscribe — its opt-out is account settings', () => {
  const mail = renderTemplate('C8', { event: 'Gig', time: '8:00pm', href: 'https://example.com/itinerary', unsubscribeHref: 'https://example.com/unsubscribe?u=1&k=x' })
  assert.equal(mail.html.includes('/unsubscribe'), false)
  assert.equal(mail.text.includes('Unsubscribe:'), false)
  assert.match(mail.html, /\/account/)
  assert.match(mail.text, /Manage preferences: .*\/account/)
  assert.match(mail.text, /turn them off in your account email settings/)
})

test('P16 rationale states the opt-out model accurately', () => {
  const entry = catalogueEntry('P16')
  assert.match(entry?.classification ?? '', /sent unless the manager has opted out \(venueMonthlyOptOut\)/)
  assert.equal((entry?.classification ?? '').includes('opted-in'), false)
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
    P17: 'transactional', P18: 'transactional', P19: 'transactional', P20: 'transactional',
    S1: 'transactional', S2: 'transactional', S3: 'transactional', S4: 'transactional',
    B1: 'transactional', B2: 'transactional', B3: 'transactional', B4: 'transactional',
    B5: 'transactional', B6: 'transactional',
  }
  for (const row of catalogueSpecs()) {
    assert.equal(row.kind, expected[row.id], row.id)
  }
  // The template id type stays the full registry.
  const ids: TemplateId[] = [...CATALOGUE_IDS] as TemplateId[]
  assert.equal(ids.length, 52)
})
