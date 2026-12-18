import assert from 'node:assert/strict'
import test from 'node:test'
import { CATALOGUE_IDS, catalogueEntry, renderTemplate, templateMailHeaders, type TemplateId } from './email-catalogue'
import { EMAIL_HEADER_CITY_KINDS } from './email-brand'

function visible(value: string) {
  return value.replace(/https?:\/\/\S+/g, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
}

test('every catalogue template has html and text, a logo, and no brand slip', () => {
  assert.equal(CATALOGUE_IDS.length, 52)
  for (const id of CATALOGUE_IDS) {
    const mail = renderTemplate(id as TemplateId, undefined, { preview: true })
    const entry = catalogueEntry(id)
    assert.ok(entry)
    assert.match(mail.html, /alt="VibePeep:/)
    assert.equal(mail.html.includes('icon-512.png'), false, id)
    assert.equal((mail.html.match(/email-headers\/[a-z0-9-]+\.png/g) ?? []).length, 1, id)
    const hidden = /mso-hide:all;">([^<]+)/.exec(mail.html)?.[1] ?? ''
    assert.ok(hidden.length >= 20, `${id} preheader`)
    assert.equal(mail.text.includes('&middot;'), false, id)
    assert.equal(mail.html.includes('&middot;'), false, id)
    assert.equal(/outza/i.test(visible(mail.html)), false, id)
    assert.equal(/outza/i.test(visible(mail.text)), false, id)
    assert.equal(/outza/i.test(mail.subject), false, id)
    assert.ok(mail.text.includes('VibePeep, Australia'), id)
    assert.ok(mail.text.trim().length > 20, id)
    if (entry.kind === 'transactional') {
      const headers = templateMailHeaders(id as TemplateId, 'user-1')
      assert.equal(headers['List-Unsubscribe'], undefined, id)
      assert.equal(mail.html.includes('Unsubscribe'), false, id)
    } else if (id === 'C8') {
      // C8 is the one deliberate exception: it is marketing (the reminder
      // rule), but the newsletter unsubscribe withdraws emailOptIn, not
      // the reminderOptIn consent C8 is sent under, and no
      // reminder-specific signed target exists yet. It must therefore
      // carry no one-click claim and no footer unsubscribe; its opt-out
      // surface is the account email settings, named in the reason line
      // and reached via Manage preferences.
      const headers = templateMailHeaders(id as TemplateId, 'user-1')
      assert.equal(headers['List-Unsubscribe-Post'], undefined, id)
      assert.equal((headers['List-Unsubscribe'] ?? '').includes('/api/nl/unsubscribe'), false, id)
      assert.equal(mail.html.includes('/unsubscribe'), false, id)
      assert.equal(mail.text.includes('Unsubscribe:'), false, id)
      assert.match(mail.html, /turn them off in your account email settings/, id)
      assert.match(mail.text, /Manage preferences: .*\/account/, id)
    } else {
      // A signed one-click target exists only for a known recipient:
      // with a user, every other marketing/report template advertises
      // it; without one, no unsigned endpoint (which would 400) and no
      // one-click claim may be advertised. A mailto entry may remain.
      const headers = templateMailHeaders(id as TemplateId, 'user-1')
      assert.match(headers['List-Unsubscribe'] || '', /unsubscribe/, id)
      assert.equal(headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click', id)
      const anonymous = templateMailHeaders(id as TemplateId)
      assert.equal(anonymous['List-Unsubscribe-Post'], undefined, id)
      assert.equal((anonymous['List-Unsubscribe'] ?? '').includes('https://'), false, id)
      assert.match(mail.html, /Unsubscribe/, id)
    }
    if (entry.priority === 'launch-must' && id !== 'A4') assert.match(mail.html, /#FF7A35/)
    const citySuffix = EMAIL_HEADER_CITY_KINDS.includes(entry.banner) ? '(-[a-z-]+)?' : ''
    assert.match(mail.html, new RegExp(`/email-headers/${entry.banner}${citySuffix}\\.png`), id)
  }
})

test('the reason line renders in HTML under the CTA, not only in plain text', () => {
  const mail = renderTemplate('C6', { event: 'Friday night at The Imperial', date: 'Sat 7 Nov', time: '7:30pm', href: 'https://vibepeep.example/events/sample' })
  assert.match(mail.html, /You saved this event or added it to an Itinerary\. This is a service update, not a newsletter\./)
  assert.match(mail.text, /You saved this event or added it to an Itinerary/)
})

test('A4 demotes its contingency CTA to the secondary variant with the new label and body', () => {
  const mail = renderTemplate('A4', { href: 'https://vibepeep.example/forgot-password' })
  assert.match(mail.html, /email-btn-sec/)
  assert.match(mail.html, /It wasn’t me — reset my password/)
  assert.match(mail.html, /this note is just the receipt/)
  assert.doesNotMatch(mail.html, />Reset your password</)
  assert.match(mail.text, /It wasn’t me — reset my password: https:\/\/vibepeep\.example\/forgot-password/)
})

test('C6 leads with what else is on and demotes the cancelled listing to a text link', () => {
  const mail = renderTemplate('C6', { event: 'Friday night at The Imperial', date: 'Sat 7 Nov', time: '7:30pm', href: 'https://vibepeep.example/events/sample' })
  assert.match(mail.html, /See what else is on/)
  assert.match(mail.html, /The cancelled listing stays up with its details marked as cancelled\./)
  assert.match(mail.text, /See what else is on:/)
  assert.match(mail.html, /<a class="mu" href="https:\/\/vibepeep\.example\/events\/sample" style="color:#5c615c;[^"]*font-weight:400;text-decoration:underline;">The cancelled listing stays up/)
  assert.doesNotMatch(mail.text, /\.:/)
})

test('P4 without a manage link falls back to /local as Fix and resubmit; with one it uses it', () => {
  const bare = renderTemplate('P4', { event: 'Friday night at The Imperial', reason: 'the details don’t match' })
  assert.match(bare.html, /Fix and resubmit/)
  const managed = renderTemplate('P4', { event: 'Friday night at The Imperial', reason: 'the details don’t match', manageHref: 'https://vibepeep.example/local/manage/token' })
  assert.match(managed.html, /Review your listing/)
  assert.match(managed.html, /\/local\/manage\/token/)
  assert.doesNotMatch(managed.html, /Fix and resubmit/)
})

test('C2 catalogue copy describes the live composer and its sample text is the real render', () => {
  assert.equal(catalogueEntry('C2')?.paragraphs[0], 'Live issues are composed per subscriber (AI greeting, intro and subject, with a curated fallback pool) and rendered by lib/newsletter/render.ts. This catalogue entry is a structural sample, not sendable copy.')
  const mail = renderTemplate('C2', undefined, { preview: true })
  assert.match(mail.text, /Manage preferences:/)
  assert.match(mail.text, /Unsubscribe:/)
  assert.match(mail.text, /VibePeep, Australia/)
  assert.doesNotMatch(mail.text, /See you out there\./)
})

test('header facts are stated once: no verbatim repeats across art, band, preheader and first paragraph', () => {
  // C6: the cancelled-listing kicker repeated the banner art headline
  // ("Listing update") as a live-text eyebrow directly under the banner.
  const c6 = renderTemplate('C6', { event: 'Friday night at The Imperial', date: 'Sat 7 Nov', time: '7:30pm', href: 'https://vibepeep.example/events/sample' })
  assert.doesNotMatch(c6.html, />Listing update<\/p>/)
  // P3: the printable-poster sentence appeared twice in the first paragraph.
  const p3 = renderTemplate('P3', { event: 'Friday night at The Imperial', href: 'https://vibepeep.example/events/sample' })
  assert.doesNotMatch(p3.text, /A printable poster is on the listing tools/)
  assert.match(p3.text, /The printable poster is in your listing tools/)
  // P19: the trial end date belongs in the subject and once in the body —
  // the body's second mention is now "before then".
  const p19 = renderTemplate('P19', { when: '27 November 2026', amount: '$19' })
  assert.equal((p19.text.match(/27 November 2026/g) ?? []).length, 1)
  assert.match(p19.text, /cancel before then from Promoter billing/)
  // A7/A8: the preheader no longer restates the title verbatim (the plain
  // text part prints title and preheader on adjacent lines).
  const a7 = renderTemplate('A7', { email: 'sam@example.com' })
  assert.doesNotMatch(a7.text, /The account is closed\./)
  const a8 = renderTemplate('A8', { href: 'https://vibepeep.example/export' })
  assert.doesNotMatch(a8.text, /Your data export is ready —/)
  // B2/B3: the preheader no longer repeats a whole paragraph sentence.
  const b2 = renderTemplate('B2', { amount: '$19' })
  assert.equal((b2.text.match(/Nothing new was switched on/g) ?? []).length, 1)
  const b3 = renderTemplate('B3', { endDate: 'Sat 27 Dec' })
  assert.equal((b3.text.match(/The plan is cancelled/g) ?? []).length, 1)
  // C11: the preheader no longer opens with the first paragraph's greeting.
  const c11 = renderTemplate('C11', undefined, { preview: true })
  assert.equal((c11.text.match(/It’s been a while/g) ?? []).length, 1)
})
