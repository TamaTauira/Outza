import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { catalogueEntry, renderTemplate } from './email-catalogue'
import { removalNoticeDue } from './community-shared'

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// ---------------------------------------------------------------------------
// P2-4 — dormant account templates (A2, A6, A8, L3)
// ---------------------------------------------------------------------------

test('A2 states the 15-minute magic-link life in subject and body', () => {
  const mail = renderTemplate('A2', { href: 'https://example.com/login?token=x' })
  assert.equal(mail.subject, 'Your VibePeep sign-in link — good for 15 minutes')
  assert.match(mail.text, /next 15 minutes/)
  assert.match(mail.text, /nobody can sign in from it but you/)
})

test('A6 renders when/where/device, the account CTA as secondary, and the reset text link', () => {
  const mail = renderTemplate('A6', { when: 'Tue 9 Dec, 8:14am', where: 'Sydney, NSW', device: 'iPhone · Safari' })
  assert.match(mail.text, /on Tue 9 Dec, 8:14am from Sydney, NSW \(iPhone · Safari\)/)
  assert.match(mail.text, /sign out everywhere else/)
  assert.match(mail.html, /email-btn-sec/)
  assert.match(mail.html, /\/account/)
  assert.match(mail.text, /Reset your password: .*\/forgot-password/)
  const hidden = /mso-hide:all;">([^<]+)/.exec(mail.html)?.[1] ?? ''
  assert.match(hidden, /A new sign-in from Sydney, NSW/)
})

test('A6 fails closed without its sign-in context fields', () => {
  assert.throws(() => renderTemplate('A6', { when: 'Tue 9 Dec' }), /missing required field/)
})

test('A8 requires the download href and carries the paste link and 48-hour life', () => {
  assert.throws(() => renderTemplate('A8', {}), /missing required field\(s\): href/)
  const mail = renderTemplate('A8', { href: 'https://example.com/export/abc' })
  assert.match(mail.text, /link works for 48 hours/)
  assert.match(mail.html, /Or paste this link/)
  assert.match(mail.text, /\/contact/)
  const hidden = /mso-hide:all;">([^<]+)/.exec(mail.html)?.[1] ?? ''
  assert.match(hidden, /download link works for 48 hours/)
})

test('L3 keeps only the description-change clause and links the privacy page', () => {
  const mail = renderTemplate('L3', {})
  assert.match(mail.text, /described in our privacy policy\. You can review the detail and change your preferences any time\./)
  assert.match(mail.text, /Review cookie choices: .*\/privacy/)
})

// ---------------------------------------------------------------------------
// P2-5 — Together set (C9, C10)
// ---------------------------------------------------------------------------

test('C9 falls back to "A friend" and "a plan" and sets the account expectation', () => {
  const mail = renderTemplate('C9', {})
  assert.equal(mail.subject, 'A friend invited you to a plan on VibePeep')
  assert.match(mail.text, /A friend invited you to a plan\./)
  assert.match(mail.text, /you’ll need a free VibePeep account to join in/)
  assert.match(mail.text, /we won’t chase you/)
  const named = renderTemplate('C9', { who: 'Jo', plan: 'Friday in Newtown' })
  assert.equal(named.subject, 'Jo invited you to a plan on VibePeep')
  assert.match(named.text, /Jo invited you to Friday in Newtown\./)
})

test('C10 renders the change when present and the fallback line when absent', () => {
  const withChange = renderTemplate('C10', { plan: 'Saturday in Newtown', change: 'the second stop moved to 8pm' })
  assert.match(withChange.text, /Saturday in Newtown has a change waiting: the second stop moved to 8pm\./)
  const without = renderTemplate('C10', {})
  assert.equal(without.subject, 'Your group needs a vote on your plan')
  assert.match(without.text, /your plan has a change waiting\. Open the plan to vote or see what moved\./)
})

// ---------------------------------------------------------------------------
// P2-6 — C11 built, gated, dormant
// ---------------------------------------------------------------------------

test('C11 renders city personalisation, the city CTA and a single top-pick card', () => {
  const mail = renderTemplate('C11', {
    name: 'Jo',
    city: 'Melbourne',
    unsubscribeHref: 'https://example.com/unsubscribe/u1',
    pickTitle: 'Friday night at The Imperial',
    pickWhen: 'Sat 7 Nov · 7:30pm',
    pickPlace: 'The Imperial, Newtown',
    pickHref: 'https://example.com/events/1',
    pickCategory: 'Music',
  })
  assert.match(mail.text, /It’s been a while, Jo\. Melbourne hasn’t slowed down/)
  assert.match(mail.text, /See what’s on in Melbourne:/)
  assert.match(mail.html, /Friday night at The Imperial/)
  assert.match(mail.text, /Top pick: Friday night at The Imperial/)
})

test('C11 stays dormant and carries its wiring gate on the spec', () => {
  const entry = catalogueEntry('C11')
  assert.equal(entry?.wired, false)
  assert.match(entry?.gate ?? '', /sendTemplate/)
  assert.match(entry?.gate ?? '', /emailOptIn/)
  assert.match(entry?.gate ?? '', /sunset/)
})

// ---------------------------------------------------------------------------
// P2-7 — promoter journey gaps
// ---------------------------------------------------------------------------

test('P2 states the review timeframe and the manage-page CTA', () => {
  const mail = renderTemplate('P2', {
    event: 'Street fair',
    href: 'https://example.com/events/1',
    manageHref: 'https://example.com/local/manage/t',
    posterHref: 'https://example.com/local/poster/1',
  })
  assert.match(mail.text, /usually within a day/)
  assert.match(mail.text, /It’s the key to the listing: it edits, postpones or takes it down\./)
  assert.match(mail.text, /Open your manage page:/)
})

test('P3 carries the poster-as-growth line', () => {
  const mail = renderTemplate('P3', { event: 'Street fair', href: 'https://example.com/events/1' })
  assert.match(mail.text, /Want more eyes on it\? The printable poster is in your listing tools/)
})

test('P5 requires the reason, renders it, and never promises the manage link', () => {
  assert.throws(() => renderTemplate('P5', { event: 'Gig' }), /reason/)
  // No manageHref is needed — or wanted: the mail never renders it.
  const mail = renderTemplate('P5', { event: 'Gig', reason: 'the details were wrong', manageHref: 'https://example.com/local/manage/t' })
  assert.match(mail.text, /because the details were wrong\./)
  assert.match(mail.text, /post it again as a new listing/)
  assert.match(mail.text, /reply to this email and tell us why/)
  // The manage page rejects deleted listings, so the rendered mail must
  // not mention the manage link, claim it shows anything, or link to it —
  // even when a manageHref is supplied.
  assert.equal(mail.text.includes('manage link'), false)
  assert.equal(mail.html.includes('manage link'), false)
  assert.equal(mail.text.includes('what we have on file'), false)
  assert.equal(mail.text.includes('example.com/local/manage'), false)
  assert.equal(mail.html.includes('example.com/local/manage'), false)
  assert.equal(mail.text.includes('Review your listing'), false)
  assert.match(mail.text, /Post a new listing: \S+\/local/)
})

test('P5 is wired into the moderation remove path in community.ts', () => {
  const source = src('./community.ts')
  assert.match(source, /action === 'remove'/)
  assert.match(source, /renderTemplate\('P5'/)
})

test('removalNoticeDue: only the removal that takes a listing down is due the P5 notice', () => {
  assert.equal(removalNoticeDue({ approvalState: 'APPROVED', deletedAt: null }), true)
  assert.equal(removalNoticeDue({ approvalState: 'PENDING', deletedAt: null }), true)
  assert.equal(removalNoticeDue({ approvalState: 'REJECTED', deletedAt: null }), true)
  assert.equal(removalNoticeDue({ approvalState: null, deletedAt: null }), true)
  assert.equal(removalNoticeDue({ approvalState: 'REMOVED', deletedAt: new Date() }), false)
  assert.equal(removalNoticeDue({ approvalState: 'REMOVED', deletedAt: null }), false)
  assert.equal(removalNoticeDue({ approvalState: 'APPROVED', deletedAt: new Date() }), false)
})

test('the P5 guard reads state before the moderation write, and no token is minted for the notice', () => {
  const source = src('./community.ts')
  // Scope every anchor to moderateCommunity itself: the same write string
  // appears earlier in the file (the poster's own remove action), and a
  // file-wide indexOf would compare the read against that unrelated write.
  const fnStart = source.indexOf('export async function moderateCommunity')
  assert.ok(fnStart >= 0, 'moderateCommunity must exist in community.ts')
  const fn = source.slice(fnStart)
  const readAt = fn.indexOf('const noticeDue = removalNoticeDue(ev)')
  const writeAt = fn.indexOf('approvalState: next.approvalState')
  const gateAt = fn.indexOf("action === 'remove' && noticeDue")
  const sendAt = fn.indexOf("renderTemplate('P5'", gateAt)
  assert.ok(readAt >= 0, 'moderateCommunity must capture noticeDue from the pre-write state')
  assert.ok(writeAt > readAt, 'the state read must precede the moderation write')
  assert.ok(gateAt > writeAt, 'the P5 block must be gated on noticeDue')
  assert.ok(sendAt > gateAt, 'the render must sit inside the guard')
  // The notice mints no manage token and passes no manageHref: the mail
  // never links the manage page, so there is nothing to mint for.
  const block = fn.slice(gateAt)
  assert.equal(block.includes('mintManageToken'), false)
  assert.equal(block.includes('manageHref'), false)
})

test('P6 is sent to the claimant from the claim-submit path', () => {
  const source = src('./claims.ts')
  assert.match(source, /renderTemplate\('P6'/)
})

test('P7 carries the folded claimed-tick sentence and P14 is retired with its marker', () => {
  const mail = renderTemplate('P7', { event: 'Gig', href: 'https://example.com/promoter' })
  assert.match(mail.text, /The claimed tick now shows on the listing\. It means you manage it — it isn’t a verification of the event\./)
  const entry = catalogueEntry('P14')
  assert.match(entry?.blocked ?? '', /folded into P7/)
  assert.throws(() => renderTemplate('P14', { event: 'Gig' }), /blocked from production use/)
})

test('P20 renders its three outcome branches and fails closed without an outcome', () => {
  assert.throws(() => renderTemplate('P20', { event: 'Gig' }), /outcome/)
  const up = renderTemplate('P20', { event: 'Gig', outcome: 'up', href: 'https://example.com/events/1' })
  assert.match(up.text, /The listing stays up as it is/)
  const changed = renderTemplate('P20', { event: 'Gig', outcome: 'changed', href: 'https://example.com/events/1' })
  assert.match(changed.text, /we’ve changed the listing/)
  const down = renderTemplate('P20', { event: 'Gig', outcome: 'down', href: 'https://example.com/events/1' })
  assert.match(down.text, /we’ve taken the listing down/)
  // The down branch must not promise the manage link (it rejects deleted
  // listings) nor link to a listing that no longer exists.
  assert.equal(down.text.includes('manage link'), false)
  assert.equal(down.text.includes('what we have on file'), false)
  assert.equal(down.text.includes('example.com/events/1'), false)
  assert.equal(down.html.includes('example.com/events/1'), false)
  assert.equal(catalogueEntry('P20')?.wired, false)
})

test('P13 does not promise an outcome email while the outcome mail is unwired', () => {
  const mail = renderTemplate('P13', { event: 'Gig', href: 'https://example.com/events/1' })
  assert.equal(mail.text.includes('We’ll email you the outcome'), false)
  assert.equal(mail.text.includes('5 business days'), false)
})

test('S3 is chosen for suggestion-category contacts in the contact route', () => {
  const source = src('../app/api/contact/route.ts')
  assert.match(source, /'feature request' \? 'S3' : 'S1'/)
})

test('S4 fires from both report routes via the shared helper, signed-in address first, guest email as fallback', () => {
  for (const rel of ['../app/api/events/[id]/report/route.ts', '../app/api/local/[id]/report/route.ts']) {
    const route = src(rel)
    assert.match(route, /sendReportThanks\(reporterEmail\)/)
    // Parked-items batch 1 (31 Dec 2026) deliberately reversed the
    // red-M2 "never mail a typed address" stance for this one
    // template: a guest who supplied an email is thanked at it,
    // bounded by the report dedupe + rate limit and sent via
    // sendTemplate (suppression honoured). A signed-in reporter
    // still goes to the account address on file first.
    assert.match(route, /const reporterEmail = me\?\.email \?\? \(email \|\| null\)/)
    assert.equal(route.includes('sendReportThanks(email)'), false)
    // …while the report itself still stores the supplied address for
    // follow-up and dedupe.
    assert.match(route, /email: email \|\| me\?\.email/)
  }
  assert.match(src('./customer-mail.ts'), /sendTemplate\('S4'/)
})

test('S2 stays dormant: no systematised ticket closure exists to wire it to', () => {
  assert.equal(catalogueEntry('S2')?.wired, false)
})

// ---------------------------------------------------------------------------
// P2-8 + P2-3 — fix parts
// ---------------------------------------------------------------------------

test('the retired fallback line is gone from the digest subject pool', () => {
  assert.equal(src('./newsletter/copy.ts').includes('spontaneous plans'), false)
})

test('sendWatchDigest holds the birth-year invariant inside the function', () => {
  const source = src('./watch-mail.ts')
  assert.match(source, /birthYear: true/)
  assert.match(source, /reason: 'birth-year-unascertained'/)
  const fnStart = source.indexOf('export async function sendWatchDigest')
  const gateAt = source.indexOf('birth-year-unascertained')
  const sendAt = source.indexOf('await sendEmail', fnStart)
  assert.ok(fnStart >= 0 && gateAt > fnStart && gateAt < sendAt, 'the gate must sit inside sendWatchDigest, before its send')
})

test('N3/N4 plain-text parts end with the sender line', () => {
  const source = src('./promotion-email.ts')
  assert.match(source, /emailSenderLine/)
  assert.equal((source.match(/emailSenderLine\(\)/g) ?? []).length >= 2, true)
})

test('the dormant linkMail branch is deleted from account-flow', () => {
  const source = src('./account-flow.ts')
  assert.equal(source.includes('linkMail'), false)
  assert.match(source, /renderTemplate\(templateId/)
})

test('the deprecated brand helpers are deleted', () => {
  const source = src('./email-brand.ts')
  assert.equal(/export function emailLockup/.test(source), false)
  assert.equal(/export function emailBanner/.test(source), false)
  assert.equal(/export function emailSenderHtml/.test(source), false)
})

test('senderAlias is deleted from sendEmail', () => {
  assert.equal(src('./email.ts').includes('senderAlias'), false)
})
