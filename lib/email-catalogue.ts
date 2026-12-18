import { EMAIL_C, EMAIL_FONT, EMAIL_OPT_OUT_LINE, emailBodyCell, emailButton, emailCode, emailDocument, emailEscape, emailEventCard, emailLink, emailPasteLink, emailPlainFooter, emailSentence, emailVenueName, type EmailCardInput } from '@/lib/email-brand'
import { listUnsubscribeHeaders, type MailKind } from '@/lib/email'
import { CANONICAL_SITE_URL } from '@/lib/site-url'
import { sampleWatchEmail } from '@/lib/email-preview'
import { composeWatchEmail } from '@/lib/watch-shared'
import { previewPromoterReport, reportUnsubscribeApiUrl } from '@/lib/promoter-report'
import { unsubscribeApiUrl } from '@/lib/newsletter/links'
import { supportEmail } from '@/lib/site'
import { previewVenueMonthly, venueReportUnsubscribeApiUrl } from '@/lib/venue-monthly'
import { renderHtml, renderText, type RenderInput, type Slot } from '@/lib/newsletter/render'
import type { NlEvent } from '@/lib/newsletter/rank'

export type TemplateId =
  | 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6' | 'A7' | 'A8'
  | 'L1' | 'L2' | 'L3'
  | 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7' | 'C8' | 'C9' | 'C10' | 'C11'
  | 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'P8' | 'P9' | 'P10' | 'P11' | 'P12' | 'P13' | 'P14' | 'P15' | 'P16' | 'P17' | 'P18' | 'P19' | 'P20'
  | 'S1' | 'S2' | 'S3' | 'S4'
  | 'B1' | 'B2' | 'B3' | 'B4' | 'B5' | 'B6'

export type TemplatePriority = 'launch-must' | 'soon' | 'later'
export type CatalogueKind = MailKind

export type MailData = {
  name?: string
  email?: string
  event?: string
  venue?: string
  date?: string
  time?: string
  oldDate?: string
  oldTime?: string
  newDate?: string
  newTime?: string
  /**
   * Authoritative day-change signal from eventMove (real ISO dates), so the
   * C7 branch never keys on formatted day strings — emailDay drops the year,
   * and two different years can share a weekday/day/month string.
   */
  dayChanged?: boolean
  /**
   * C7 generic-update signal: the listing's status/details changed but no
   * actual date/time move is known (a RESCHEDULED flip with no previous
   * values, or the same date/time). The copy must not claim a move.
   */
  detailsUpdated?: boolean
  reason?: string
  href?: string
  manageHref?: string
  posterHref?: string
  /** Signed page link for the footer. The one-click header is separate. */
  unsubscribeHref?: string
  who?: string
  plan?: string
  /** What changed on a Together plan (C10). */
  change?: string
  /** Reader's city (C11). */
  city?: string
  /** Sign-in context (A6): where the sign-in came from, and the device. */
  where?: string
  device?: string
  /** Venue-report outcome (P20): 'up' | 'changed' | 'down'. */
  outcome?: string
  /** C11 top pick, rendered as a single event card under the body. */
  pickTitle?: string
  pickWhen?: string
  pickPlace?: string
  pickHref?: string
  pickCategory?: string
  code?: string
  when?: string
  amount?: string
  endDate?: string
  bullets?: string[]
}

/**
 * The classification rule for the registry: reminders are marketing — a
 * reminder is a nudge, not a change notice (the C4 precedent). Every spec
 * carries a one-line `classification` rationale stating why it sits on its
 * side of the transactional / marketing / report line, so the line is a
 * policy, not per-author habit.
 */
export const REMINDER_CLASSIFICATION_RULE = 'Reminders are marketing: a reminder is a nudge, not a change notice (the C4 precedent).'

export type CatalogueEntry = {
  id: TemplateId
  name: string
  group: string
  priority: TemplatePriority
  kind: CatalogueKind
  /** One line: why this template is marketing / transactional / report. */
  classification: string
  wired: boolean
  /** File stem under public/email-headers/. */
  banner: string
  needsNewBanner: boolean
  subject: string
  title: string
  kicker?: string
  paragraphs: string[]
  cta?: string
  reason?: string
  /**
   * Fields a production render must be given: the fields the copy actually
   * interpolates, plus the CTA href where the CTA needs a real link. A
   * production render missing any of these throws (fail closed) instead of
   * substituting sample fiction.
   */
  required: (keyof MailData)[]
  /**
   * Machine-readable do-not-wire marker: when set, this template must not
   * be rendered or sent in production mode until it is replaced to spec.
   * Preview/fixture rendering stays possible behind the preview flag.
   */
  blocked?: string
  /**
   * Wiring gate (not a block): the conditions that must all hold before a
   * caller may send this template. Recorded on the spec so the gate travels
   * with the template instead of living in a report nobody re-reads.
   */
  gate?: string
}

type Spec = CatalogueEntry & {
  subjectOf: (d: MailData) => string
  paragraphsOf: (d: MailData) => string[]
  ctaOf?: (d: MailData) => { href: string; label: string; variant?: 'primary' | 'secondary'; noteLink?: { href: string; label: string } }
  bulletsOf?: (d: MailData) => string[]
  /** Paragraphs rendered after the bullet list (L1's acceptance copy, so the short version sits between the two halves of the sentence flow). */
  paragraphsAfterBulletsOf?: (d: MailData) => string[]
  /** Overrides the static PREHEADER entry when the copy branches on the data (C7's time-only move). */
  preheaderOf?: (d: MailData) => string
  /** Overrides the static title when the copy branches on the data (C7). */
  titleOf?: (d: MailData) => string
  composer?: 'newsletter' | 'watch' | 'reminder'
  /** A plain text link rendered directly beneath the CTA button. */
  belowCtaOf?: (d: MailData) => { href: string; label: string } | null
  /** An event-card row rendered under the body cell (C11's top pick). */
  cardOf?: (d: MailData) => EmailCardInput | null
}

const HOME = CANONICAL_SITE_URL

export const SAMPLE_MAIL: MailData = {
  name: 'Sam',
  email: 'sam@example.com',
  event: 'Friday night at The Imperial',
  venue: 'The Imperial',
  date: 'Sat 7 Nov',
  time: '7:30pm',
  oldDate: 'Fri 6 Nov',
  oldTime: '8:00pm',
  newDate: 'Sat 7 Nov',
  newTime: '7:30pm',
  reason: 'the details don’t match the organiser’s site',
  who: 'Sam',
  plan: 'Saturday in Newtown',
  change: 'the second stop moved to 8pm',
  city: 'Sydney',
  where: 'Sydney, NSW',
  device: 'iPhone · Safari',
  outcome: 'up',
  pickTitle: 'Friday night at The Imperial',
  pickWhen: 'Sat 7 Nov · 7:30pm',
  pickPlace: 'The Imperial, Newtown',
  pickHref: `${CANONICAL_SITE_URL}/events/sample`,
  pickCategory: 'Music',
  code: '482913',
  when: '27 November 2026',
  amount: '$19',
  endDate: 'Sat 27 Dec',
  bullets: [
    'We now ask everyone for their year of birth when they join, whichever way they sign up, so we can confirm you are 15 or over — the minimum age has risen from 13 to 15, and under-18s get extra privacy protections.',
    'Your controls: the “Store my email opens and clicks, and use my clicks to rank my picks” setting in your account’s email settings now lets you switch off open and click tracking in our emails.',
  ],
}

/**
 * Is this C7 render a time-only move (same calendar day, new start time)?
 * The authoritative signal is eventMove's dayChanged when the caller
 * supplies it; formatted-string equality is the fallback only.
 */
function timeOnlyMove(d: MailData): boolean {
  if (d.dayChanged !== undefined) return !d.dayChanged
  return !!d.oldDate && d.oldDate === d.newDate
}

type C7Branch = 'moved' | 'time' | 'time-removed' | 'time-added' | 'postponed' | 'updated'

/** Which truthful C7 story the data supports — see the C7 spec comment. */
function c7Branch(d: MailData): C7Branch {
  if (d.detailsUpdated) return 'updated'
  if (!d.newDate) return 'postponed'
  if (!timeOnlyMove(d)) return 'moved'
  if (d.oldTime && d.newTime) return d.oldTime === d.newTime ? 'updated' : 'time'
  if (d.oldTime && !d.newTime) return 'time-removed'
  if (!d.oldTime && d.newTime) return 'time-added'
  return 'updated'
}

function c7Subject(d: MailData): string {
  switch (c7Branch(d)) {
    case 'moved': return fill('{event} has a new date', d)
    case 'time': return fill('{event} has a new time', d)
    case 'time-removed':
    case 'time-added': return fill('{event} has a time update', d)
    case 'postponed': return fill('{event} has been postponed', d)
    case 'updated': return fill('{event} has an update', d)
  }
}

function c7Title(d: MailData): string {
  switch (c7Branch(d)) {
    case 'moved': return 'This event has been rescheduled'
    case 'time': return 'This event has a new time'
    case 'time-removed':
    case 'time-added': return 'This event has a time update'
    case 'postponed': return 'This event has been postponed'
    case 'updated': return 'This listing has been updated'
  }
}

function c7Preheader(d: MailData): string {
  switch (c7Branch(d)) {
    case 'time': return 'A saved event has a new time. The details are inside.'
    case 'time-removed':
    case 'time-added': return 'A saved event has a time update. The details are inside.'
    case 'updated': return 'A saved event listing has an update. The details are inside.'
    case 'postponed': return 'A saved event has been postponed. The details are inside.'
    case 'moved': return PREHEADER.C7
  }
}

function c7Paragraph(d: MailData): string {
  const event = d.event || 'This event'
  const tail = 'We’ve updated it on your Saved list and any Itinerary it was on. Double-check the new details before you go.'
  switch (c7Branch(d)) {
    case 'moved': {
      const was = d.oldTime ? `${d.oldDate || 'the old day'} at ${d.oldTime}` : (d.oldDate || 'the old day')
      const now = d.newTime ? `${d.newDate} at ${d.newTime}` : `${d.newDate}, with no start time shown`
      return `${event} has moved. It was ${was}. It’s now ${now}${placeClause(d)}. ${tail}`
    }
    case 'time':
      // Day/date and venue ride along so the recipient knows which day
      // the new time belongs to.
      return `${event} has a new time on ${d.newDate}${placeClause(d)}. It was ${d.oldTime}. It’s now ${d.newTime}. ${tail}`
    case 'time-removed':
      return `${event} no longer shows a start time on ${d.newDate}${placeClause(d)}. It was listed at ${d.oldTime}. ${tail}`
    case 'time-added':
      return `${event} now shows a start time on ${d.newDate}${placeClause(d)}: ${d.newTime}. It didn’t show one before. ${tail}`
    case 'postponed': {
      const listed = d.oldTime ? `${d.oldDate || 'the old day'} at ${d.oldTime}` : (d.oldDate || 'the old day')
      return `${event} has been postponed. It was listed for ${listed}${placeClause(d)}. The listing will show the new date when it’s set.`
    }
    case 'updated': {
      const listed = d.newDate
        ? (d.newTime ? `${d.newDate} at ${d.newTime}` : d.newDate)
        : (d.oldDate || 'the listed day')
      return `The listing for ${event} has been updated. It’s listed for ${listed}${placeClause(d)}. ${tail}`
    }
  }
}

/**
 * Preview/sample bullets for the terms notice (L1) — each legal doc's
 * preview shows its OWN change notes, never the other doc's. Mirrors the
 * seeded TERMS_CHANGE_NOTES for the live terms version; production renders
 * require real bullets and never reach this fallback.
 */
const SAMPLE_TERMS_BULLETS = [
  'You now need to be 15 or older to hold a VibePeep account — the minimum age was 13 before.',
  'The terms now apply from the moment an account is created and the acceptance is recorded; browsing the site on its own does not make you a party to them.',
  'If a change affects promoters, we now email the account address at least 14 days before it takes effect, and a promoter who rejects it can cancel for a pro-rata refund of prepaid fees.',
]

/** Drop a second "at {venue}" when the title already names that venue. */
function placeClause(data: MailData): string {
  const venue = (data.venue || '').trim()
  const event = (data.event || '').trim()
  if (!venue || event.toLowerCase().includes(venue.toLowerCase())) return ''
  return ` at ${venue}`
}

function fill(template: string, data: MailData): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = data[key as keyof MailData]
    return typeof value === 'string' ? value : ''
  })
}

/**
 * Do-not-wire guards (board email audit P0-6): these templates must not be
 * wired to a sender until replaced to spec. The production render path
 * throws on them; the admin catalogue marks them and its test-send refuses
 * them. Preview/fixture rendering stays possible behind the preview flag.
 */
const BLOCKED_TEMPLATES: Partial<Record<TemplateId, string>> = {
  P14: 'Retired (board email audit P2-7): folded into P7 — the claimed-tick sentence ships inside the claim-approved mail. Never wire P14 standalone.',
  A5: 'Do not wire: the email-changed alarm is not to spec — it needs oldEmail/newEmail fields, a send to the old address, and a signed secure-account CTA (today its CTA links to the homepage).',
  C5: 'Do not wire: the price-or-time changed template cannot express a price change at all, and the live C7 path already covers time/date changes.',
}

/**
 * Production required fields per template, calibrated against what every
 * live caller actually supplies (board email audit P0-7): the fields the
 * copy interpolates, plus the CTA href where the CTA needs a real link
 * (a token or manage link, not a generic page). Templates whose CTA falls
 * back to a real generic page do not list href.
 */
const REQUIRED_FIELDS: Partial<Record<TemplateId, (keyof MailData)[]>> = {
  A1: ['href'],
  A2: ['href'],
  A3: ['href'],
  A4: ['href'],
  A7: ['email'],
  L1: ['bullets'],
  L2: ['bullets'],
  C1: ['name'],
  C5: ['event', 'oldTime', 'time'],
  C6: ['event', 'date', 'time'],
  // oldTime is not required: a move can add or remove the start time,
  // and the C7 copy branches truthfully on its absence.
  C7: ['event', 'oldDate'],
  C8: ['event', 'time'],
  A6: ['when', 'where', 'device'],
  A8: ['href'],
  P1: ['event', 'code', 'href'],
  P2: ['event', 'href', 'manageHref', 'posterHref'],
  P3: ['event', 'href'],
  P4: ['event', 'reason'],
  P5: ['event', 'reason'],
  P6: ['event'],
  P7: ['event'],
  P8: ['event', 'reason'],
  P9: ['venue', 'code', 'href'],
  P10: ['venue'],
  P11: ['venue', 'reason'],
  P12: ['venue'],
  P13: ['event'],
  P14: ['event'],
  P17: ['event', 'endDate'],
  P18: ['endDate', 'amount'],
  P19: ['when', 'amount'],
  P20: ['event', 'outcome'],
  S2: ['reason'],
  B1: ['amount'],
  B2: ['amount'],
  B3: ['endDate'],
  B4: ['amount'],
  B6: ['amount'],
}

function spec(row: Omit<Spec, 'subject' | 'paragraphs' | 'subjectOf' | 'paragraphsOf' | 'required' | 'blocked'> & { subject: string; paragraphs: string[]; subjectOf?: Spec['subjectOf']; paragraphsOf?: Spec['paragraphsOf'] }): Spec {
  return {
    ...row,
    required: REQUIRED_FIELDS[row.id] ?? [],
    ...(BLOCKED_TEMPLATES[row.id] ? { blocked: BLOCKED_TEMPLATES[row.id] } : {}),
    subjectOf: row.subjectOf ?? ((d) => fill(row.subject, d)),
    paragraphsOf: row.paragraphsOf ?? ((d) => row.paragraphs.map((line) => fill(line, d))),
  }
}

const account = (id: TemplateId, extra: Partial<Spec> & Pick<Spec, 'name' | 'priority' | 'wired' | 'subject' | 'title' | 'paragraphs' | 'needsNewBanner' | 'classification'>): Spec => spec({
  id,
  group: 'Account',
  kind: 'transactional',
  banner: 'account',
  reason: 'This message is about your VibePeep account.',
  cta: 'Visit VibePeep',
  ctaOf: (d) => ({ href: d.href || HOME, label: extra.cta || 'Visit VibePeep' }),
  ...extra,
})

const SPECS: Spec[] = [
  account('A1', {
    classification: 'Transactional — the confirmation link the user just asked for; it is the request itself, not a nudge.',
    name: 'Verify email', priority: 'launch-must', wired: true, needsNewBanner: false,
    subject: 'Confirm it’s you, then come peep', title: 'Confirm your email', cta: 'Confirm email',
    paragraphs: ['Open the link in the next day so we know this inbox is yours. Saving events and your account work once it’s confirmed.'],
    ctaOf: (d) => ({ href: d.href || `${HOME}/verify-email?token=${'a'.repeat(43)}`, label: 'Confirm email' }),
  }),
  account('A2', {
    classification: 'Transactional — the one-time sign-in link the user just asked for.',
    name: 'Magic link', priority: 'later', wired: false, needsNewBanner: false, banner: 'account-security',
    // 15 minutes is the lifetime a magic-link issuer must use: no MAGIC_LINK
    // token purpose exists in lib/account-trust.ts yet (AuthPurpose is
    // PASSWORD_RESET | EMAIL_VERIFY only), so there is no live expiresAt()
    // value to read. Whoever wires A2 must issue the token with a 15-minute
    // life so this copy stays true (board email audit A2).
    subject: 'Your VibePeep sign-in link — good for 15 minutes', title: 'Your sign-in link', cta: 'Sign in',
    paragraphs: ['Use this link once in the next 15 minutes to sign in — it stops working after that, or as soon as you use it. If you didn’t ask for it, you can ignore this email; nobody can sign in from it but you.'],
    ctaOf: (d) => ({ href: d.href || `${HOME}/login?token=${'c'.repeat(43)}`, label: 'Sign in' }),
  }),
  account('A3', {
    classification: 'Transactional — the password reset the user just asked for.',
    name: 'Password reset', priority: 'launch-must', wired: true, needsNewBanner: false, banner: 'account-security',
    subject: 'Reset your VibePeep password', title: 'Reset your password', cta: 'Choose a new password',
    paragraphs: ['Use this link once in the next hour to choose a new password. If you didn’t ask for this, you can ignore it — your password stays as it is.'],
    ctaOf: (d) => ({ href: d.href || `${HOME}/reset-password?token=${'b'.repeat(43)}`, label: 'Choose a new password' }),
  }),
  account('A4', {
    classification: 'Transactional — a security notice about a change on the user’s own account.',
    name: 'Password changed', priority: 'launch-must', wired: true, needsNewBanner: false, banner: 'account-security',
    subject: 'Your VibePeep password was changed', title: 'Your password was changed', cta: 'It wasn’t me — reset my password',
    paragraphs: ['The password on your VibePeep account was just changed. If this was you, you don’t need to do anything — this note is just the receipt. If it wasn’t you, reset it now and we’ll help you lock things down.'],
    ctaOf: (d) => ({ href: d.href || `${HOME}/forgot-password`, label: 'It wasn’t me — reset my password', variant: 'secondary' }),
  }),
  account('A5', {
    classification: 'Transactional — a security notice about a change on the user’s own account.',
    name: 'Email changed', priority: 'soon', wired: false, needsNewBanner: false, banner: 'account-security',
    subject: 'Your VibePeep email was changed', title: 'Your email was changed', cta: 'Contact VibePeep',
    paragraphs: ['The email on a VibePeep account was changed. If this was you, you’re set. If it wasn’t, contact us straight away so we can lock the account.'],
  }),
  account('A6', {
    classification: 'Transactional — a security notice about activity on the user’s own account.',
    name: 'New sign-in', priority: 'soon', wired: false, needsNewBanner: false, banner: 'account-security',
    subject: 'New sign-in on your VibePeep account', title: 'New sign-in', cta: 'Review your account',
    paragraphs: ['There was a new sign-in on your VibePeep account on {when} from {where} ({device}). If this was you, no need to do anything. If it wasn’t, reset your password now and we’ll sign out everywhere else.'],
    paragraphsOf: (d) => [fill('There was a new sign-in on your VibePeep account on {when} from {where} ({device}). If this was you, no need to do anything. If it wasn’t, reset your password now and we’ll sign out everywhere else.', d)],
    ctaOf: () => ({ href: `${HOME}/account`, label: 'Review your account', variant: 'secondary' }),
    belowCtaOf: () => ({ href: `${HOME}/forgot-password`, label: 'Reset your password' }),
  }),
  account('A7', {
    classification: 'Transactional — confirms a change to the user’s own account status.',
    name: 'Account closed', priority: 'launch-must', wired: true, needsNewBanner: false, banner: 'account-closed',
    subject: 'Your VibePeep account is closed', title: 'Your account is closed', cta: 'Visit VibePeep',
    paragraphs: ['We’ve closed the VibePeep account for {email}. This doesn’t by itself refund a purchase — the refunds page covers those rights, including under the Australian Consumer Law. If this wasn’t you, contact us straight away.'],
  }),
  account('A8', {
    classification: 'Transactional — delivers the data export the user asked for.',
    name: 'Data export ready', priority: 'later', wired: false, needsNewBanner: false, banner: 'account-security',
    subject: 'Your VibePeep data is ready', title: 'Your data export is ready', cta: 'Download your data',
    // 48 hours is the audit-specified link life: no signed export link exists
    // in the code today (the export is a signed-in download), so whoever
    // wires A8 must issue the download link with a 48-hour life to match.
    // The audit's "let us know at {support email}" clause names the contact
    // page instead: no support email address exists in the product (that is
    // P2-9, gated on the excluded sender-identification item), and /contact
    // is the real route.
    paragraphs: ['A copy of your VibePeep data is ready to download. The link works for 48 hours and only from this email — don’t forward it. If you didn’t ask for an export, ignore this email and let us know on the contact page; nobody has downloaded anything yet.'],
    paragraphsOf: () => [`A copy of your VibePeep data is ready to download. The link works for 48 hours and only from this email — don’t forward it. If you didn’t ask for an export, ignore this email and let us know on the contact page (${HOME}/contact); nobody has downloaded anything yet.`],
    ctaOf: (d) => ({ href: d.href || HOME, label: 'Download your data' }),
  }),
  spec({
    id: 'L1', name: 'Updated terms', group: 'Legal', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a legal notice of a service change, sent to every account holder; not marketing.',
    banner: 'legal-update', needsNewBanner: false, cta: 'Read the updated terms',
    subject: 'We’ve updated our terms — please take a look', title: 'We’ve updated our terms',
    reason: 'This is a notice about the VibePeep terms of use.',
    paragraphs: ['A few things in the VibePeep terms of use have changed. The short version:', 'They apply to your account when you accept the new version — we won’t treat you just keeping the tab open as a yes. The current terms stay in place until you accept.'],
    subjectOf: (d) => fill('We’ve updated our terms — please take a look', d),
    paragraphsOf: (d) => ['A few things in the VibePeep terms of use have changed. The short version:'].map((line) => fill(line, d)),
    bulletsOf: (d) => d.bullets?.length ? d.bullets : SAMPLE_TERMS_BULLETS,
    paragraphsAfterBulletsOf: (d) => ['They apply to your account when you accept the new version — we won’t treat you just keeping the tab open as a yes. The current terms stay in place until you accept.'].map((line) => fill(line, d)),
    ctaOf: (d) => ({ href: d.href || `${HOME}/terms`, label: 'Read the updated terms' }),
  }),
  spec({
    id: 'L2', name: 'Updated privacy', group: 'Legal', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a legal notice of a service change, sent to every account holder; not marketing.',
    banner: 'legal-update', needsNewBanner: false, cta: 'Read the privacy policy',
    subject: 'A privacy update on VibePeep', title: 'We’ve updated our privacy policy',
    reason: 'This is a notice about the VibePeep privacy policy.',
    paragraphs: ['We’ve made a material change to how we explain what we collect and why. It applies to your account when you accept the new version.'],
    subjectOf: () => 'A privacy update on VibePeep',
    paragraphsOf: (d) => ['We’ve made a material change to how we explain what we collect and why. It applies to your account when you accept the new version.'],
    bulletsOf: (d) => d.bullets?.length ? d.bullets : SAMPLE_MAIL.bullets || [],
    ctaOf: (d) => ({ href: d.href || `${HOME}/privacy`, label: 'Read the privacy policy' }),
  }),
  spec({
    id: 'L3', name: 'Cookie changes', group: 'Legal', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — a legal notice about how cookies are used on the service.',
    banner: 'legal-update', needsNewBanner: false, cta: 'Review cookie choices',
    subject: 'A quick update on cookies at VibePeep', title: 'A cookie update',
    reason: 'This is a notice about cookies on VibePeep.',
    // No cookie-preferences surface or privacy-page cookie anchor exists
    // today (the privacy page's only section anchor is #audience), so the
    // CTA links the privacy page itself until one exists.
    paragraphs: ['We’ve changed how cookies and similar tools are described in our privacy policy. You can review the detail and change your preferences any time.'],
    subjectOf: () => 'A quick update on cookies at VibePeep',
    paragraphsOf: () => ['We’ve changed how cookies and similar tools are described in our privacy policy. You can review the detail and change your preferences any time.'],
    ctaOf: (d) => ({ href: d.href || `${HOME}/privacy`, label: 'Review cookie choices' }),
  }),
  account('C1', {
    classification: 'Transactional — the welcome confirming the account the user just created.',
    name: 'Welcome', priority: 'launch-must', wired: true, needsNewBanner: false, banner: 'welcome',
    subject: 'You’re in. Let’s go find something good.', title: 'Welcome to VibePeep', cta: 'Take a peep',
    paragraphs: ['Hey {name}, your account is ready. Browse what’s on, save the keepers, and we’ll nudge you before they slip by.'],
    ctaOf: (d) => ({ href: d.href || HOME, label: 'Take a peep' }),
  }),
  spec({
    id: 'C2', name: 'Newsletter', group: 'Consumer', priority: 'launch-must', kind: 'marketing', wired: true,
    classification: 'Marketing — the opted-in newsletter.',
    banner: 'daily-drop', needsNewBanner: false, composer: 'newsletter',
    subject: 'Your couch can wait. Sydney can’t.', title: 'The Daily Drop',
    paragraphs: ['Live issues are composed per subscriber (AI greeting, intro and subject, with a curated fallback pool) and rendered by lib/newsletter/render.ts. This catalogue entry is a structural sample, not sendable copy.'],
    subjectOf: () => 'Your couch can wait. Sydney can’t.',
    paragraphsOf: () => [],
  }),
  spec({
    id: 'C3', name: 'Watch digest', group: 'Consumer', priority: 'launch-must', kind: 'marketing', wired: true,
    classification: 'Marketing — the opted-in digest of saved events and new matches.',
    banner: 'matches', needsNewBanner: false, composer: 'watch',
    subject: 'Your keepers are calling', title: 'Your keepers are calling',
    paragraphs: [],
    subjectOf: () => 'Your keepers are calling',
    paragraphsOf: () => [],
  }),
  spec({
    id: 'C4', name: 'Saved-event reminder', group: 'Consumer', priority: 'launch-must', kind: 'marketing', wired: true,
    classification: 'Marketing — a reminder nudge about a saved event, not a change notice (the reminder rule).',
    banner: 'reminder', needsNewBanner: false, composer: 'reminder',
    subject: 'A keeper is coming up', title: 'A keeper is coming up',
    paragraphs: [],
    subjectOf: () => 'A keeper is coming up',
    paragraphsOf: () => [],
  }),
  spec({
    id: 'C5', name: 'Price or time changed', group: 'Consumer', priority: 'soon', kind: 'transactional', wired: false,
    classification: 'Transactional — a service update about a saved event the user tracks.',
    banner: 'event-update', needsNewBanner: false, cta: 'View the listing',
    subject: 'A time change on {event}', title: 'A detail changed',
    reason: 'You saved this event or added it to an Itinerary. This is a service update, not a newsletter.',
    paragraphs: ['{event} has a new time. It was {oldTime}. It’s now {time}. Have another look before you go.'],
    subjectOf: (d) => fill('A time change on {event}', d),
    paragraphsOf: (d) => [`${d.event || 'This event'} has a new time. It was ${d.oldTime || 'the old time'}. It’s now ${d.time || 'a new time'}${placeClause(d)}. Have another look before you go.`],
    ctaOf: (d) => ({ href: d.href || HOME, label: 'View the listing' }),
  }),
  spec({
    id: 'C6', name: 'Event cancelled', group: 'Consumer', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a service update: a saved or Itinerary event was cancelled.',
    banner: 'event-update', needsNewBanner: false, cta: 'See what else is on', kicker: 'Listing update',
    subject: 'A keeper has been cancelled: {event}', title: 'This event has been cancelled',
    reason: 'You saved this event or added it to an Itinerary. This is a service update, not a newsletter.',
    paragraphs: ['{event}, listed for {date} at {time}, has been cancelled. It’s off your Saved list and any Itinerary it was on. If you already bought tickets, contact the organiser or ticket site about a refund — VibePeep doesn’t sell tickets.'],
    subjectOf: (d) => fill('A keeper has been cancelled: {event}', d),
    paragraphsOf: (d) => [`${d.event || 'This event'}, listed for ${d.date || 'the listed day'} at ${d.time || 'the listed time'}${placeClause(d)}, has been cancelled. It’s off your Saved list and any Itinerary it was on. If you already bought tickets, contact the organiser or ticket site about a refund — VibePeep doesn’t sell tickets.`],
    ctaOf: (d) => ({ href: HOME, label: 'See what else is on', ...(d.href ? { noteLink: { href: d.href, label: 'The cancelled listing stays up with its details marked as cancelled.' } } : {}) }),
  }),
  spec({
    id: 'C7', name: 'Event postponed', group: 'Consumer', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a service update: a saved or Itinerary event moved or was postponed.',
    banner: 'event-update', needsNewBanner: false, cta: 'View the new details',
    subject: '{event} has a new date', title: 'This event has been rescheduled',
    reason: 'You saved this event or added it to an Itinerary. This is a service update, not a newsletter.',
    paragraphs: ['{event} has moved. It was {oldDate} at {oldTime}. It’s now {newDate} at {newTime}. We’ve updated it on your Saved list and any Itinerary it was on. Double-check the new details before you go.'],
    // A move is only claimed when the date/time actually changed. The
    // day comparison comes from eventMove's dayChanged (real ISO dates)
    // whenever the caller supplies it — the formatted day strings drop
    // the year, so string equality would misfire on a same-weekday/day/
    // month move in a different year; the string comparison remains only
    // as the fallback for callers that cannot supply the signal
    // (previews). Same date/time, a removed or added start time, and a
    // status flip with no known previous values each get copy that says
    // only what is known — never "new time… was 8, now 8", never a
    // removed time dressed up as "now the listed time".
    subjectOf: (d) => c7Subject(d),
    titleOf: (d) => c7Title(d),
    paragraphsOf: (d) => [c7Paragraph(d)],
    preheaderOf: (d) => c7Preheader(d),
    ctaOf: (d) => ({ href: d.href || HOME, label: c7Branch(d) === 'updated' ? 'View the listing' : 'View the new details' }),
  }),
  spec({
    id: 'C8', name: 'Itinerary reminder', group: 'Consumer', priority: 'soon', kind: 'marketing', wired: false,
    classification: 'Marketing — a reminder nudge about the user’s own Itinerary, not a change notice (the reminder rule: reminders are marketing, per C4). Pre-wiring gates: must be gated on reminderOptIn + birthYear: { not: null } exactly as sendDueReminders does, before any wiring. Opt-out gate: the newsletter unsubscribe targets emailOptIn, not reminderOptIn, so C8 carries no one-click header and no footer unsubscribe until a reminder-specific signed target exists — the footer points at the account email settings instead.',
    banner: 'reminder', needsNewBanner: false, cta: 'Open your Itinerary',
    subject: 'Tonight’s on your Itinerary', title: 'Tonight’s on your Itinerary',
    reason: 'You asked for itinerary reminders. You can turn them off in your account email settings — that does not change your newsletter.',
    paragraphs: ['You’ve got stops lined up for tonight, starting with {event} at {time}. They’re in order on your Itinerary.'],
    subjectOf: () => 'Tonight’s on your Itinerary',
    paragraphsOf: (d) => [fill('You’ve got stops lined up for tonight, starting with {event} at {time}. They’re in order on your Itinerary.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/itinerary`, label: 'Open your Itinerary' }),
  }),
  spec({
    id: 'C9', name: 'Together invite', group: 'Consumer', priority: 'soon', kind: 'transactional', wired: false,
    classification: 'Transactional — an invite another person sent to this user.',
    banner: 'together', needsNewBanner: false, cta: 'Open the plan',
    subject: '{who} invited you to a plan on VibePeep', title: 'You’re invited',
    reason: 'Someone sent you a Together plan.',
    paragraphs: ['{who} invited you to {plan}. Open it to see the stops and add your own — you’ll need a free VibePeep account to join in. Not for you? You can ignore this email; we won’t chase you.'],
    subjectOf: (d) => `${d.who?.trim() || 'A friend'} invited you to a plan on VibePeep`,
    paragraphsOf: (d) => [`${d.who?.trim() || 'A friend'} invited you to ${d.plan?.trim() || 'a plan'}. Open it to see the stops and add your own — you’ll need a free VibePeep account to join in. Not for you? You can ignore this email; we won’t chase you.`],
    ctaOf: (d) => ({ href: d.href || `${HOME}/together`, label: 'Open the plan' }),
  }),
  spec({
    id: 'C10', name: 'Together vote', group: 'Consumer', priority: 'soon', kind: 'transactional', wired: false,
    classification: 'Transactional — a change on a plan the user belongs to, waiting on their vote.',
    banner: 'together', needsNewBanner: false, cta: 'Vote on the plan',
    subject: 'Your group needs a vote on {plan}', title: 'Your group needs a vote',
    reason: 'You’re on this Together plan.',
    paragraphs: ['{plan} has a change waiting: {change}. Open the plan to vote, or just see what moved.'],
    subjectOf: (d) => `Your group needs a vote on ${d.plan?.trim() || 'your plan'}`,
    paragraphsOf: (d) => {
      const plan = d.plan?.trim() || 'your plan'
      const change = d.change?.trim()
      return [change
        ? `${plan} has a change waiting: ${change}. Open the plan to vote, or just see what moved.`
        : `${plan} has a change waiting. Open the plan to vote or see what moved.`]
    },
    ctaOf: (d) => ({ href: d.href || `${HOME}/together`, label: 'Vote on the plan' }),
  }),
  spec({
    id: 'C11', name: 'Re-engagement', group: 'Consumer', priority: 'later', kind: 'marketing', wired: false,
    classification: 'Marketing — a win-back nudge to people who have drifted away.',
    banner: 'newsletter', needsNewBanner: false, cta: 'See what’s on',
    subject: 'Your city has been busy. Take a peep?', title: 'Your city has been busy',
    reason: 'You asked for VibePeep emails. You can unsubscribe any time.',
    // Wiring gate (board email audit C11 / P2-6): send only via
    // sendTemplate('C11', …, userId) so the per-user unsubscribe is injected;
    // only to accounts with a recorded emailOptIn; and only under a sunset
    // rule — no C11 to anyone who has not opened or clicked within the
    // board-set window (the window is a board parameter, not set here).
    gate: 'sendTemplate-only (per-user unsubscribe via userId); emailOptIn accounts only; sunset rule — no send to anyone who has not opened or clicked within the board-set window.',
    paragraphs: ['It’s been a while, {name}. {city} hasn’t slowed down — there’s a fresh shortlist of what’s on whenever you want it. And if you’d rather stop hearing from us, the unsubscribe link is right there in the footer; no hard feelings.'],
    subjectOf: () => 'Your city has been busy. Take a peep?',
    paragraphsOf: (d) => {
      const name = d.name?.trim() || 'there'
      const city = d.city?.trim() || 'Your city'
      return [`It’s been a while, ${name}. ${city} hasn’t slowed down — there’s a fresh shortlist of what’s on whenever you want it. And if you’d rather stop hearing from us, the unsubscribe link is right there in the footer; no hard feelings.`]
    },
    ctaOf: (d) => ({ href: d.href || HOME, label: `See what’s on in ${d.city?.trim() || 'your city'}` }),
    cardOf: (d) => (d.pickTitle?.trim() && d.pickHref?.trim()
      ? { href: d.pickHref, title: d.pickTitle, when: d.pickWhen || '', place: d.pickPlace || '', category: d.pickCategory }
      : null),
  }),
  spec({
    id: 'P1', name: 'Listing verification code', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — the verification code for a listing the user just submitted.',
    banner: 'community', needsNewBanner: false, cta: 'Confirm the listing',
    subject: 'Your VibePeep code is in', title: 'Your code is in',
    reason: 'The code is only for you. VibePeep won’t show your email on the listing.',
    paragraphs: ['Your listing “{event}” is one code away from the neighbourhood. Enter the code, or use the button. It expires in 30 minutes.'],
    subjectOf: () => 'Your VibePeep code is in',
    paragraphsOf: (d) => [fill('Your listing “{event}” is one code away from the neighbourhood. Enter the code, or use the button. It expires in 30 minutes.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/local/verify`, label: 'Confirm the listing' }),
  }),
  spec({
    id: 'P2', name: 'Listing in review', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — the receipt for a listing the user submitted.',
    banner: 'community-listing', needsNewBanner: false, cta: 'Open your manage page',
    subject: 'VibePeep has your listing', title: 'VibePeep has your listing',
    reason: 'You submitted this listing.',
    paragraphs: ['Got it. A person will check “{event}” before it goes public — usually within a day. Keep the manage link in this email. It’s the key to the listing: it edits, postpones or takes it down.'],
    subjectOf: () => 'VibePeep has your listing',
    paragraphsOf: (d) => [fill('Got it. A person will check “{event}” before it goes public — usually within a day. Keep the manage link in this email. It’s the key to the listing: it edits, postpones or takes it down.', d)],
    ctaOf: (d) => ({ href: d.manageHref || d.href || HOME, label: 'Open your manage page' }),
  }),
  spec({
    id: 'P3', name: 'Listing live', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a status update on the user’s own listing.',
    banner: 'community-listing', needsNewBanner: false, cta: 'View the listing',
    subject: 'Your VibePeep listing is live', title: 'It’s up',
    reason: 'You submitted this listing.',
    paragraphs: ['It’s up. Neighbours can peep “{event}” now. The manage link from your earlier email still edits, postpones or takes it down. A printable poster is on the listing tools. Want more eyes on it? The printable poster is in your listing tools — it carries a code neighbours can scan straight to this listing.'],
    subjectOf: () => 'Your VibePeep listing is live',
    paragraphsOf: (d) => [fill('It’s up. Neighbours can peep “{event}” now. The manage link from your earlier email still edits, postpones or takes it down. A printable poster is on the listing tools. Want more eyes on it? The printable poster is in your listing tools — it carries a code neighbours can scan straight to this listing.', d)],
    ctaOf: (d) => ({ href: d.href || HOME, label: 'View the listing' }),
  }),
  spec({
    id: 'P4', name: 'Listing rejected', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a decision on the user’s own listing.',
    banner: 'needs-changes', needsNewBanner: false, cta: 'Review your listing',
    subject: 'We couldn’t publish {event} just yet', title: 'We couldn’t publish this listing just yet',
    reason: 'You submitted this listing.',
    paragraphs: ['Thanks for sending {event}. We can’t put it on VibePeep as it stands, because {reason}. If you can fix that, you’re welcome to submit it again.'],
    subjectOf: (d) => fill('We couldn’t publish {event} just yet', d),
    paragraphsOf: (d) => [fill('Thanks for sending {event}. We can’t put it on VibePeep as it stands, because {reason}. If you can fix that, you’re welcome to submit it again.', d)],
    ctaOf: (d) => (d.manageHref ? { href: d.manageHref, label: 'Review your listing' } : { href: `${HOME}/local`, label: 'Fix and resubmit' }),
  }),
  spec({
    id: 'P5', name: 'Listing removed', group: 'Promoter', priority: 'soon', kind: 'transactional', wired: true,
    classification: 'Transactional — a decision on the user’s own listing.',
    banner: 'needs-changes', needsNewBanner: false, cta: 'Post a new listing',
    subject: 'We took {event} off VibePeep', title: 'This listing was removed',
    reason: 'You submitted this listing.',
    // Notification + reason only (Tama's call, 18 Dec 2026): the mail must
    // not promise the manage link — the manage page rejects deleted
    // listings, so every recipient's link would be dead. manageHref is
    // not a required input and the copy never renders it. The working
    // next step is a fresh listing.
    paragraphs: ['{event} is no longer on VibePeep, because {reason}. If you can fix that, you’re welcome to post it again as a new listing. If you think we’ve got it wrong, reply to this email and tell us why.'],
    subjectOf: (d) => fill('We took {event} off VibePeep', d),
    paragraphsOf: (d) => [fill('{event} is no longer on VibePeep, because {reason}. If you can fix that, you’re welcome to post it again as a new listing. If you think we’ve got it wrong, reply to this email and tell us why.', d)],
    ctaOf: () => ({ href: `${HOME}/local`, label: 'Post a new listing' }),
  }),
  spec({
    id: 'P6', name: 'Event claim received', group: 'Promoter', priority: 'soon', kind: 'transactional', wired: true,
    classification: 'Transactional — the receipt for an organiser claim the user submitted.',
    banner: 'claim-approved', needsNewBanner: false, cta: 'Learn how claims work',
    subject: 'We’ve got your claim for {event}', title: 'We’ve got your claim',
    reason: 'You submitted an organiser claim.',
    paragraphs: ['We’ve got your claim for {event}. You’ll hear when it’s decided. You don’t need to send another one in the meantime.'],
    subjectOf: (d) => fill('We’ve got your claim for {event}', d),
    paragraphsOf: (d) => [fill('We’ve got your claim for {event}. You’ll hear when it’s decided. You don’t need to send another one in the meantime.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'Learn how claims work' }),
  }),
  spec({
    id: 'P7', name: 'Event claim approved', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a decision on the user’s own organiser claim.',
    banner: 'claim-approved', needsNewBanner: false, cta: 'Open promoter tools',
    subject: 'You’re down as the organiser for {event}', title: 'You can manage this listing',
    reason: 'Your organiser claim was approved.',
    paragraphs: ['Your claim for {event} is in. You can update the listing and see how it’s tracking from your promoter tools. The claimed tick now shows on the listing. It means you manage it — it isn’t a verification of the event.'],
    subjectOf: (d) => fill('You’re down as the organiser for {event}', d),
    paragraphsOf: (d) => [fill('Your claim for {event} is in. You can update the listing and see how it’s tracking from your promoter tools. The claimed tick now shows on the listing. It means you manage it — it isn’t a verification of the event.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'Open promoter tools' }),
  }),
  spec({
    id: 'P8', name: 'Event claim rejected', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a decision on the user’s own organiser claim.',
    banner: 'needs-changes', needsNewBanner: false, cta: 'Learn how claims work',
    subject: 'We couldn’t approve the claim for {event}', title: 'We couldn’t approve this claim',
    reason: 'Your organiser claim was reviewed.',
    paragraphs: ['We couldn’t match this claim for {event} to the organiser. Reason: {reason}. If you have a work email or a bit more evidence, you can try again.'],
    subjectOf: (d) => fill('We couldn’t approve the claim for {event}', d),
    paragraphsOf: (d) => [`We couldn’t match this claim for ${d.event || 'this event'} to the organiser. Reason: ${emailSentence(d.reason)}. If you have a work email or a bit more evidence, you can try again.`],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'Learn how claims work' }),
  }),
  spec({
    id: 'P9', name: 'Venue claim code', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — the verification code for a venue claim the user started.',
    banner: 'venue-code', needsNewBanner: false, cta: 'Confirm this inbox',
    subject: 'Your VibePeep code for {venue}', title: 'Your venue code',
    reason: 'Proving the inbox is not always enough to approve a venue claim.',
    paragraphs: ['Use the code below to show you can read mail for {venue}. The link works once. Opening it does not by itself decide ownership.'],
    subjectOf: (d) => fill('Your VibePeep code for {venue}', d),
    paragraphsOf: (d) => [fill('Use the code below to show you can read mail for {venue}. The link works once. Opening it does not by itself decide ownership.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/venues/verify`, label: 'Confirm this inbox' }),
  }),
  spec({
    id: 'P10', name: 'Venue claim approved', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a decision on the user’s own venue claim.',
    banner: 'claim-approved', needsNewBanner: false, cta: 'Open the venue dashboard',
    subject: '{venue} is yours to manage on VibePeep', title: 'You can manage {venue}',
    reason: 'Your venue claim was approved.',
    paragraphs: ['Your claim is in. You can edit the venue page, check listings tied to it, and add staff.'],
    subjectOf: (d) => fill('{venue} is yours to manage on VibePeep', d),
    paragraphsOf: (d) => [`Your claim is in. You can edit ${emailVenueName(d.venue)} page, check listings tied to it, and add staff.`],
    ctaOf: (d) => ({ href: d.href || `${HOME}/venue`, label: 'Open the venue dashboard' }),
  }),
  spec({
    id: 'P11', name: 'Venue claim rejected', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — a decision on the user’s own venue claim.',
    banner: 'needs-changes', needsNewBanner: false, cta: 'Learn how venue claims work',
    subject: 'We couldn’t approve the claim for {venue}', title: 'We couldn’t approve this claim',
    reason: 'Your venue claim was reviewed.',
    paragraphs: ['We couldn’t approve the claim for {venue}. Reason: {reason}. If you can prove you manage this venue, you’re welcome to try again.'],
    subjectOf: (d) => fill('We couldn’t approve the claim for {venue}', d),
    paragraphsOf: (d) => [`We couldn’t approve the claim for ${emailVenueName(d.venue)}. Reason: ${emailSentence(d.reason)}. If you can prove you manage this venue, you’re welcome to try again.`],
    ctaOf: (d) => ({ href: d.href || `${HOME}/venue`, label: 'Learn how venue claims work' }),
  }),
  spec({
    id: 'P12', name: 'Venue manager invite', group: 'Promoter', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — the user was added as staff on a venue.',
    banner: 'venue-code', needsNewBanner: false, cta: 'Open the venue dashboard',
    subject: 'You’re invited to manage {venue} on VibePeep', title: 'You’re invited',
    reason: 'A venue administrator added you on VibePeep. This note does not change your newsletter.',
    paragraphs: ['You’ve been added as staff at {venue}. The dashboard is where hours, photos and the team live.'],
    subjectOf: (d) => fill('You’re invited to manage {venue} on VibePeep', d),
    paragraphsOf: (d) => [fill('You’ve been added as staff at {venue}. The dashboard is where hours, photos and the team live.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/venue`, label: 'Open the venue dashboard' }),
  }),
  spec({
    id: 'P13', name: 'Venue reported your listing', group: 'Promoter', priority: 'soon', kind: 'transactional', wired: true,
    classification: 'Transactional — a service notice about the user’s own listing.',
    banner: 'venue-check', needsNewBanner: false, cta: 'View the listing',
    subject: 'A venue asked us to check {event}', title: 'A venue asked us to check this listing',
    reason: 'You promote this listing.',
    paragraphs: ['A venue asked us to check {event}. The listing stays up meanwhile. We’ll look, and we won’t argue it out in this inbox.'],
    subjectOf: (d) => fill('A venue asked us to check {event}', d),
    paragraphsOf: (d) => [fill('A venue asked us to check {event}. The listing stays up meanwhile. We’ll look, and we won’t argue it out in this inbox.', d)],
    ctaOf: (d) => ({ href: d.href || HOME, label: 'View the listing' }),
  }),
  spec({
    id: 'P14', name: 'Claimed tick', group: 'Promoter', priority: 'soon', kind: 'transactional', wired: false,
    classification: 'Transactional — confirms a claim outcome on the user’s own listing.',
    banner: 'claim-approved', needsNewBanner: false, cta: 'View the listing',
    subject: 'Your VibePeep tick is on {event}', title: 'Your tick is on',
    reason: 'Your claim was approved.',
    paragraphs: ['The tick is now on {event}. It means you manage the listing. It does not say the event is verified.'],
    subjectOf: (d) => fill('Your VibePeep tick is on {event}', d),
    paragraphsOf: (d) => [fill('The tick is now on {event}. It means you manage the listing. It does not say the event is verified.', d)],
    ctaOf: (d) => ({ href: d.href || HOME, label: 'View the listing' }),
  }),
  spec({
    id: 'P15', name: 'Weekly promoter report', group: 'Promoter', priority: 'soon', kind: 'report', wired: true,
    classification: 'Report — the opted-in weekly performance report on the promoter’s own listings.',
    banner: 'promoter-report', needsNewBanner: false, cta: 'Open promoter tools',
    subject: 'Your VibePeep week, in one note', title: 'Your week, in one note',
    reason: 'You manage listings. Turning this note off does not change your newsletter.',
    paragraphs: ['Here’s how your listings tracked: totals since each listing went live, with this week’s figures alongside. Counts are the ones we actually recorded. Nothing here is an estimate.'],
    subjectOf: () => 'Your VibePeep week, in one note',
    paragraphsOf: () => ['Here’s how your listings tracked: totals since each listing went live, with this week’s figures alongside. Counts are the ones we actually recorded. Nothing here is an estimate.'],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'Open promoter tools' }),
  }),
  spec({
    id: 'P16', name: 'Venue monthly stats', group: 'Promoter', priority: 'soon', kind: 'report', wired: true,
    classification: 'Report — the monthly performance report on the manager’s own venue, sent unless the manager has opted out (venueMonthlyOptOut); turning it off does not change the newsletter.',
    banner: 'venue-monthly', needsNewBanner: false, cta: 'Open the venue dashboard',
    subject: 'Your month at {venue}: views, saves and clicks', title: 'Your venue month',
    reason: 'You manage a venue. Turning this note off does not change your newsletter.',
    paragraphs: ['Here’s the last 30 days for {venue}. Figures are the ones on record. We don’t fill gaps with estimates.'],
    subjectOf: (d) => fill('Your month at {venue}: views, saves and clicks', d),
    paragraphsOf: (d) => [fill('Here’s the last 30 days for {venue}. Figures are the ones on record. We don’t fill gaps with estimates.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/venue`, label: 'Open the venue dashboard' }),
  }),
  spec({
    id: 'P17', name: 'Spotlight confirmation', group: 'Promoter', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — the purchase record for a promotion the promoter bought.',
    banner: 'promotion', needsNewBanner: false, cta: 'View the promotion',
    subject: 'Your Spotlight is on: {event}', title: 'Your Spotlight is on',
    reason: 'This is a receipt for a promotion. Billing from a verified domain comes later.',
    paragraphs: ['Spotlight is on for {event}. It runs through {endDate}. This is a record of the purchase, not a tax invoice.'],
    subjectOf: (d) => fill('Your Spotlight is on: {event}', d),
    paragraphsOf: (d) => [fill('Spotlight is on for {event}. It runs through {endDate}. This is a record of the purchase, not a tax invoice.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'View the promotion' }),
  }),
  spec({
    id: 'P18', name: 'Pro membership confirmation', group: 'Promoter', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — the purchase record for a membership the promoter bought.',
    banner: 'pro', needsNewBanner: false, cta: 'Open billing',
    subject: 'You’re on VibePeep Pro', title: 'You’re on VibePeep Pro',
    reason: 'This is a receipt. A formal invoice waits for the proper domain.',
    paragraphs: ['VibePeep Pro is active through {endDate}. The amount recorded is {amount}.'],
    subjectOf: () => 'You’re on VibePeep Pro',
    paragraphsOf: (d) => [fill('VibePeep Pro is active through {endDate}. The amount recorded is {amount}.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'Open billing' }),
  }),
  spec({
    id: 'P19', name: 'Trial ending', group: 'Promoter', priority: 'later', kind: 'transactional', wired: true,
    classification: 'Transactional — a notice about a charge about to start on the user’s own subscription.',
    banner: 'pro', needsNewBanner: false, cta: 'Open billing',
    subject: 'Your VibePeep free month ends on {when}', title: 'Your free month is ending',
    reason: 'This message is about a VibePeep trial on your account.',
    paragraphs: ['The free month ends on {when}. After that, {amount} a month is charged to your card unless you cancel before {when} from Promoter billing. Nothing is charged if you cancel in time.'],
    subjectOf: (d) => fill('Your VibePeep free month ends on {when}', d),
    paragraphsOf: (d) => [fill('The free month ends on {when}. After that, {amount} a month is charged to your card unless you cancel before {when} from Promoter billing. Nothing is charged if you cancel in time.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'Open billing' }),
  }),
  spec({
    id: 'P20', name: 'Venue report outcome', group: 'Promoter', priority: 'soon', kind: 'transactional', wired: false,
    classification: 'Transactional — the outcome of a venue report about the user’s own listing.',
    banner: 'venue-check', needsNewBanner: false, cta: 'View the listing',
    subject: 'We’ve checked {event}', title: 'We’ve checked this listing',
    reason: 'A venue reported this listing and we said we would email the outcome.',
    paragraphs: ['We checked {event} after the venue report.'],
    subjectOf: (d) => fill('We’ve checked {event}', d),
    paragraphsOf: (d) => {
      const event = d.event?.trim() || 'your listing'
      if (d.outcome === 'changed') return [`We checked ${event} after the venue report, and we’ve changed the listing. Open it to see what’s different now. If you think we’ve got it wrong, reply to this email and tell us why.`]
      if (d.outcome === 'down') return [`We checked ${event} after the venue report, and we’ve taken the listing down. If you think we’ve got it wrong, reply to this email and tell us why.`]
      return [`We checked ${event} after the venue report. The listing stays up as it is — we didn’t find a reason to change it. Thanks for keeping its details accurate.`]
    },
    // The 'down' outcome has no listing left to view and the manage page
    // rejects deleted listings, so its CTA falls back to the homepage
    // rather than promising a page that cannot open.
    ctaOf: (d) => (d.outcome === 'down' ? { href: HOME, label: 'Visit VibePeep' } : { href: d.href || HOME, label: 'View the listing' }),
  }),
  spec({
    id: 'S1', name: 'Query received', group: 'Support', priority: 'launch-must', kind: 'transactional', wired: true,
    classification: 'Transactional — the receipt for a message the user sent us.',
    banner: 'support', needsNewBanner: false, cta: 'Visit VibePeep',
    subject: 'We’ve got your note', title: 'We’ve got your note',
    reason: 'You wrote to us from this email. This isn’t a newsletter.',
    paragraphs: ['Thanks for writing to VibePeep. This is just to say it arrived. If we can sort it with a straight answer, we’ll reply in this thread. If it needs a closer look, we’ll be in touch within 5 business days.'],
    subjectOf: () => 'We’ve got your note',
    paragraphsOf: () => ['Thanks for writing to VibePeep. This is just to say it arrived. If we can sort it with a straight answer, we’ll reply in this thread. If it needs a closer look, we’ll be in touch within 5 business days.'],
    ctaOf: () => ({ href: HOME, label: 'Visit VibePeep' }),
  }),
  spec({
    id: 'S2', name: 'Query resolved', group: 'Support', priority: 'soon', kind: 'transactional', wired: false,
    classification: 'Transactional — the outcome of a support query the user raised.',
    banner: 'support', needsNewBanner: false, cta: 'Visit VibePeep',
    subject: 'That’s sorted on our side', title: 'That’s sorted',
    reason: 'You wrote to us from this email.',
    paragraphs: ['We’ve closed your note. Reason: {reason}. If something’s still stuck, reply to the thread.'],
    subjectOf: () => 'That’s sorted on our side',
    paragraphsOf: (d) => [`We’ve closed your note. Reason: ${emailSentence(d.reason)}. If something’s still stuck, reply to the thread.`],
    ctaOf: () => ({ href: HOME, label: 'Visit VibePeep' }),
  }),
  spec({
    id: 'S3', name: 'Suggestion thanks', group: 'Support', priority: 'soon', kind: 'transactional', wired: true,
    classification: 'Transactional — the receipt for an idea the user sent us.',
    banner: 'support', needsNewBanner: false, cta: 'Take a peep',
    subject: 'Thanks — we read every idea', title: 'Thanks for the idea',
    reason: 'You sent VibePeep an idea. This isn’t a newsletter.',
    paragraphs: ['Thanks for writing. We read ideas in a monthly bundle. That’s not a promise to build this one.'],
    subjectOf: () => 'Thanks — we read every idea',
    paragraphsOf: () => ['Thanks for writing. We read ideas in a monthly bundle. That’s not a promise to build this one.'],
    ctaOf: () => ({ href: HOME, label: 'Take a peep' }),
  }),
  spec({
    id: 'S4', name: 'Report thank-you', group: 'Support', priority: 'soon', kind: 'transactional', wired: true,
    classification: 'Transactional — the receipt for a listing report the user sent us.',
    banner: 'support', needsNewBanner: false, cta: 'Back to VibePeep',
    subject: 'Thanks for the heads-up', title: 'Thanks for the heads-up',
    reason: 'You reported a listing. This isn’t a newsletter.',
    paragraphs: ['Thanks for the report. We’ll check the listing. This email doesn’t promise a particular outcome.'],
    subjectOf: () => 'Thanks for the heads-up',
    paragraphsOf: () => ['Thanks for the report. We’ll check the listing. This email doesn’t promise a particular outcome.'],
    ctaOf: () => ({ href: HOME, label: 'Back to VibePeep' }),
  }),
  spec({
    id: 'B1', name: 'Payment receipt', group: 'Billing', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — the receipt for a payment the user made.',
    banner: 'billing', needsNewBanner: false, cta: 'View billing',
    subject: 'Your VibePeep receipt', title: 'Your receipt',
    reason: 'This is a receipt for a VibePeep payment. A tax invoice waits for the proper domain.',
    paragraphs: ['We recorded a payment of {amount}. This email is the receipt. It is not yet a tax invoice.'],
    subjectOf: () => 'Your VibePeep receipt',
    paragraphsOf: (d) => [fill('We recorded a payment of {amount}. This email is the receipt. It is not yet a tax invoice.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'View billing' }),
  }),
  spec({
    id: 'B2', name: 'Payment failed', group: 'Billing', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — a billing notice about the user’s own payment.',
    banner: 'billing', needsNewBanner: false, cta: 'Update billing',
    subject: 'We couldn’t take that payment', title: 'That payment didn’t go through',
    reason: 'This is about a VibePeep payment.',
    paragraphs: ['The card for {amount} didn’t go through. Nothing new was switched on. You can update the card from billing.'],
    subjectOf: () => 'We couldn’t take that payment',
    paragraphsOf: (d) => [fill('The card for {amount} didn’t go through. Nothing new was switched on. You can update the card from billing.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'Update billing' }),
  }),
  spec({
    id: 'B3', name: 'Subscription cancelled', group: 'Billing', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — confirms a cancellation on the user’s own plan.',
    banner: 'billing', needsNewBanner: false, cta: 'View billing',
    subject: 'Your VibePeep plan is cancelled', title: 'Your plan is cancelled',
    reason: 'This confirms a cancellation on your VibePeep account.',
    paragraphs: ['The plan is cancelled. Access continues through {endDate} where a paid period was already in progress.'],
    subjectOf: () => 'Your VibePeep plan is cancelled',
    paragraphsOf: (d) => [fill('The plan is cancelled. Access continues through {endDate} where a paid period was already in progress.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'View billing' }),
  }),
  spec({
    id: 'B4', name: 'Refund issued', group: 'Billing', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — confirms a refund on the user’s own payment.',
    banner: 'billing', needsNewBanner: false, cta: 'Read about refunds',
    subject: 'Your VibePeep refund is on the way', title: 'Your refund is on the way',
    reason: 'This confirms a refund.',
    paragraphs: ['A refund of {amount} is on the way to the original payment method. Banks take a few days to show it.'],
    subjectOf: () => 'Your VibePeep refund is on the way',
    paragraphsOf: (d) => [fill('A refund of {amount} is on the way to the original payment method. Banks take a few days to show it.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/refunds`, label: 'Read about refunds' }),
  }),
  spec({
    id: 'B5', name: 'Card expiring', group: 'Billing', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — a billing notice about the user’s own stored card.',
    banner: 'billing', needsNewBanner: false, cta: 'Update the card',
    subject: 'Your card is about to expire', title: 'Your card is about to expire',
    reason: 'This is about the card stored for VibePeep billing.',
    paragraphs: ['The card we have on file expires soon. Update it before the next renewal so the plan doesn’t stop.'],
    subjectOf: () => 'Your card is about to expire',
    paragraphsOf: () => ['The card we have on file expires soon. Update it before the next renewal so the plan doesn’t stop.'],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'Update the card' }),
  }),
  spec({
    id: 'B6', name: 'Invoice', group: 'Billing', priority: 'later', kind: 'transactional', wired: false,
    classification: 'Transactional — the invoice record for a payment the user made.',
    banner: 'billing', needsNewBanner: false, cta: 'View the invoice',
    subject: 'Invoice from VibePeep', title: 'Your invoice',
    reason: 'Formal tax invoices wait until the legal entity is in place. This copy is the record we can send today.',
    paragraphs: ['This is the invoice record for {amount}. A formal tax invoice, with the legal entity, comes once that entity is registered.'],
    subjectOf: () => 'Invoice from VibePeep',
    paragraphsOf: (d) => [fill('This is the invoice record for {amount}. A formal tax invoice, with the legal entity, comes once that entity is registered.', d)],
    ctaOf: (d) => ({ href: d.href || `${HOME}/promoter`, label: 'View the invoice' }),
  }),
]

function merged(data?: MailData): MailData {
  const name = data?.name?.trim() || SAMPLE_MAIL.name
  return { ...SAMPLE_MAIL, ...data, name: name || 'there' }
}

const PREHEADER: Record<TemplateId, string | ((d: MailData) => string)> = {
  A1: 'One link, good for a day, confirms this inbox is yours.',
  A2: 'One link, one sign-in, then it stops working. Ignore it if you didn’t ask.',
  A3: 'One link, good for an hour, to choose a new password.',
  A4: 'If you didn’t change it, reset the password from here.',
  A5: 'If you didn’t change the email, contact us straight away.',
  A6: (d) => `A new sign-in from ${d.where?.trim() || 'a new place'}. If it wasn’t you, reset your password.`,
  A7: 'The account is closed. Saved events on this inbox are gone.',
  A8: 'Your data export is ready — the download link works for 48 hours.',
  L1: 'The terms changed — the short version and the full text are inside.',
  L2: 'The privacy policy changed — what’s different is in this note.',
  L3: 'A small change to how cookies work on VibePeep.',
  C1: 'Your account is ready. Go find something good tonight.',
  C2: 'A short list of what’s on, picked for your city.',
  C3: 'Saved events, plus new listings in the cities you follow.',
  C4: 'A saved event is close. The time and place are inside.',
  C5: 'The time on a saved event moved. The new one is inside.',
  C6: 'A saved event was cancelled. The details are inside.',
  C7: 'A saved event has a new date. The details are inside.',
  C8: 'A stop on your Itinerary is happening tonight.',
  C9: (d) => `${d.who?.trim() || 'A friend'} wants you in on ${d.plan?.trim() || 'a plan'}. Open it when you’re free.`,
  C10: 'Your group is waiting on a vote for this plan.',
  C11: 'It’s been a while. There’s a fresh shortlist when you want it.',
  P1: 'The six-digit code for your listing is inside this note.',
  P2: 'A person will check it before it goes public — usually within a day.',
  P3: 'Neighbours can peep the listing now.',
  P4: 'It needs a change before it can go on VibePeep.',
  P5: 'The listing is no longer on VibePeep.',
  P6: 'We’ve got the claim. You’ll hear when it’s decided.',
  P7: 'You can update the listing from your promoter tools.',
  P8: 'The claim didn’t go through. The reason is inside.',
  P9: 'The six-digit code for this venue is inside this note.',
  P10: 'You can edit the page, check listings and add staff.',
  P11: 'The venue claim didn’t go through. The reason is inside.',
  P12: 'You’ve been added as staff. The dashboard link is inside.',
  P13: 'The listing stays up while we check the venue report.',
  P14: 'The tick means you manage the listing. It isn’t a check of the event.',
  P15: 'Views, clicks and saves from the week, as we recorded them.',
  P16: 'The last 30 days, as recorded. We don’t fill a blank count.',
  P17: 'Spotlight is on. This note is the purchase record.',
  P18: 'Pro is active. This note is the purchase record.',
  P19: 'The free month ends soon. Cancel from billing if you want to.',
  P20: 'The venue report has been checked. The outcome is inside.',
  S1: 'It arrived. We’ll reply in this thread if a straight answer will do.',
  S2: 'We’ve closed the note. Reply if something’s still stuck.',
  S3: 'We read ideas monthly. This isn’t a promise to build it.',
  S4: 'We’ll check the listing. This isn’t a promised outcome.',
  B1: 'The payment is recorded. This is a receipt, not a tax invoice.',
  B2: 'The card didn’t go through. Nothing new was switched on.',
  B3: 'The plan is cancelled. Access runs to the end of the paid period.',
  B4: 'The refund is on its way back to the original payment method.',
  B5: 'Update the card before the next renewal so the plan continues.',
  B6: 'The amount on record. A tax invoice waits for the legal entity.',
}

function listingExtras(row: Spec, data: MailData): string {
  if (row.id !== 'P2' && row.id !== 'P3') return ''
  // A link whose href was not supplied is omitted — never a /sample
  // fallback. Preview renders pass explicit sample hrefs (see
  // renderTemplate), so only they can produce those links.
  const parts: string[] = []
  if (data.manageHref) {
    parts.push(`<p style="margin:12px 0 0;">${emailLink(data.manageHref, 'Edit, postpone or take it down')}</p>`)
  }
  if (data.posterHref) {
    parts.push(`<p style="margin:8px 0;">${emailLink(data.posterHref, 'Printable poster')}</p>`)
  }
  const listing = data.href || HOME
  parts.push(`<p class="mu" style="margin:0;font-size:14px;color:${EMAIL_C.muted};">Listing: ${emailLink(listing, 'Open the listing page')}</p>`)
  return parts.join('\n')
}

function shell(row: Spec, data: MailData): { subject: string; html: string; text: string } {
  const subject = row.subjectOf(data)
  const title = row.titleOf ? row.titleOf(data) : fill(row.title, data)
  const paragraphs = row.paragraphsOf(data).filter(Boolean)
  const bullets = row.bulletsOf?.(data) ?? []
  const afterBullets = row.paragraphsAfterBulletsOf?.(data).filter(Boolean) ?? []
  const cta = row.ctaOf?.(data)
  // C8 (itinerary reminder) never carries the newsletter unsubscribe:
  // that target withdraws emailOptIn, not reminderOptIn. Its opt-out
  // surface is the account email settings, until a reminder-specific
  // signed unsubscribe target exists.
  const unsub = row.kind === 'transactional' || row.id === 'C8' ? undefined : (data.unsubscribeHref || `${HOME}/unsubscribe`)
  const manage = row.kind === 'transactional' || row.id === 'C8' ? `${HOME}/account` : (data.manageHref || `${HOME}/account`)
  const preheaderRaw = PREHEADER[row.id]
  const preheader = row.preheaderOf?.(data) ?? (typeof preheaderRaw === 'function' ? preheaderRaw(data) : preheaderRaw)
  const code = (row.id === 'P1' || row.id === 'P9') && data.code ? emailCode(data.code, 30) : ''
  const paste = cta && (row.id === 'A1' || row.id === 'A2' || row.id === 'A3' || row.id === 'A8') ? emailPasteLink(cta.href) : ''
  const belowCta = row.belowCtaOf?.(data) ?? null
  const belowCtaHtml = belowCta ? `<p style="margin:12px 0 0;">${emailLink(belowCta.href, belowCta.label)}</p>` : ''
  const card = row.cardOf?.(data) ?? null
  const body = [
    row.kicker ? `<p class="accent" style="margin:0 0 8px;font-size:12px;letter-spacing:0.8px;font-weight:800;text-transform:uppercase;color:${EMAIL_C.accentText};">${emailEscape(row.kicker)}</p>` : '',
    `<h1 class="tx" style="margin:0 0 16px;font-size:26px;line-height:1.2;font-weight:800;color:${EMAIL_C.ink};">${emailEscape(title)}</h1>`,
    ...paragraphs.map((line) => `<p class="tx" style="margin:0 0 16px;color:${EMAIL_C.ink};">${emailEscape(line)}</p>`),
    code,
    bullets.length ? `<ul style="margin:0 0 16px;padding-left:18px;">${bullets.map((item) => `<li class="tx" style="margin:0 0 8px;color:${EMAIL_C.ink};">${emailEscape(item)}</li>`).join('')}</ul>` : '',
    ...afterBullets.map((line) => `<p class="tx" style="margin:0 0 16px;color:${EMAIL_C.ink};">${emailEscape(line)}</p>`),
    cta ? emailButton(cta.href, cta.label, cta.variant ?? 'primary') : '',
    belowCtaHtml,
    row.reason ? `<p class="mu" style="margin:12px 0 0;font-family:${EMAIL_FONT};font-size:13px;line-height:1.45;color:${EMAIL_C.muted};">${emailEscape(row.reason)}</p>` : '',
    cta?.noteLink ? `<p class="mu" style="margin:12px 0 0;font-size:14px;line-height:1.45;color:${EMAIL_C.muted};"><a class="mu" href="${emailEscape(cta.noteLink.href)}" style="color:${EMAIL_C.muted};font-family:${EMAIL_FONT};font-weight:400;text-decoration:underline;">${emailEscape(cta.noteLink.label)}</a></p>` : '',
    paste,
    listingExtras(row, data),
  ].join('')
  const html = emailDocument({
    title,
    preheader,
    rows: emailBodyCell(body) + (card ? emailEventCard(card) : ''),
    homeHref: HOME,
    manageHref: manage,
    unsubscribeHref: unsub,
    banner: row.banner,
  })
  const text = [
    title,
    '',
    preheader,
    '',
    ...paragraphs,
    code ? `Code: ${data.code}` : '',
    ...bullets.map((item) => `- ${item}`),
    ...afterBullets,
    cta ? `${cta.label}: ${cta.href}` : '',
    belowCta ? `${belowCta.label}: ${belowCta.href}` : '',
    card ? `Top pick: ${card.title}${card.when ? ` — ${card.when}` : ''}${card.place ? ` — ${card.place}` : ''}` : '',
    row.reason || '',
    cta?.noteLink ? `${cta.noteLink.label.replace(/\.$/, '')}: ${cta.noteLink.href}` : '',
    `Privacy: ${HOME}/privacy`,
    unsub ? `Unsubscribe: ${unsub}` : '',
    manage ? `Manage preferences: ${manage}` : '',
    unsub ? EMAIL_OPT_OUT_LINE : '',
    emailPlainFooter(HOME),
  ].filter((line) => line !== undefined && line !== '').join('\n')
  return { subject, html, text }
}

function sampleEvent(over: Partial<NlEvent> & { id: string; title: string }): NlEvent {
  return {
    description: 'A night out.',
    date: new Date('2026-11-07T00:00:00.000Z'),
    endDate: null,
    time: '19:30',
    endTime: null,
    venueName: 'The Imperial',
    venueAddress: '1 King St',
    suburb: 'Newtown',
    city: 'Sydney',
    category: 'Music',
    subTags: [],
    isFree: false,
    isLGBTI: false,
    price: null,
    priceMin: null,
    priceMax: null,
    feesIncluded: false,
    imageUrl: null,
    ticketUrl: `${HOME}/events/sample`,
    source: 'ticketmaster',
    sources: ['ticketmaster'],
    status: 'SCHEDULED',
    statusSource: null,
    lastVerifiedAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    latitude: -33.9,
    longitude: 151.18,
    ageRestriction: null,
    recurrence: null,
    duplicateOfId: null,
    views: 3,
    ticketClicks: 1,
    imageAsset: null,
    _count: { savedBy: 2, attendees: 1 },
    score: 20,
    why: ['interest'],
    whyLine: 'Because you follow Music',
    travel: null,
    hasImage: false,
    popularity: 4,
    ...over,
  } as NlEvent
}

function sampleNewsletter(): { subject: string; html: string; text: string } {
  const hero = sampleEvent({ id: 'hero1', title: 'Friday night at The Imperial', price: '$28', priceMin: 28, priceMax: 28 })
  const slot = (ev: NlEvent, img: string | null = null): Slot => ({ ev, img, blurb: `${ev.category} at ${ev.venueName}.` })
  const input: RenderInput = {
    ctx: { sendId: 'preview', edition: 'daily', issueDate: '2026-11-07', city: 'Sydney' },
    userId: 'preview',
    email: 'sam@example.com',
    editionKey: 'daily',
    city: 'Sydney',
    from: new Date('2026-11-07T00:00:00.000Z'),
    to: new Date('2026-11-08T00:00:00.000Z'),
    greeting: 'Hey Sam,',
    intro: 'A short list for tonight. Times are as listed, like 7:30pm.',
    preview: 'Hey Sam — a short list for tonight.',
    subject: "Your couch can wait. Sydney can't.",
    cta: 'A',
    nearTitle: 'On tonight',
    becauseTitle: null,
    reminderOptIn: true,
    hero: slot(hero, `${HOME}/placeholders/music/hero.webp`),
    weekend: [],
    because: [],
    saved: [],
    free: [slot(sampleEvent({ id: 'free1', title: 'Late market', category: 'Community', isFree: true, price: 'Free', priceMin: 0 }), `${HOME}/placeholders/community/card.webp`)],
    popular: [],
    sponsored: [],
    sponsoredPos: 'end',
    trackOpens: false,
    trackClicks: false,
  }
  return { subject: input.subject, html: renderHtml(input), text: renderText(input) }
}

function sampleReminder(): { subject: string; html: string; text: string } {
  const mail = composeWatchEmail({
    saved: [{
      id: 'keeper',
      title: 'Friday night at The Imperial',
      when: 'Sat 7 Nov · 7:30pm',
      venue: 'The Imperial, Newtown',
      href: `${HOME}/events/sample`,
      category: 'Music',
    }],
    matches: [],
    reminders: true,
    homeHref: HOME,
    manageHref: `${HOME}/account`,
    unsubscribeHref: `${HOME}/unsubscribe`,
  })
  if (!mail) return shell(SPECS.find((row) => row.id === 'C4')!, merged())
  return mail
}

export function catalogueSpecs(): Spec[] {
  return SPECS
}

export function catalogueEntry(id: string): CatalogueEntry | null {
  const row = SPECS.find((item) => item.id === id)
  if (!row) return null
  const { subjectOf: _s, paragraphsOf: _p, ctaOf: _c, bulletsOf: _b, composer: _o, preheaderOf: _h, titleOf: _t, paragraphsAfterBulletsOf: _a, ...entry } = row
  return entry
}

export type RenderOptions = {
  /**
   * Preview/fixture rendering only: the SAMPLE_MAIL underlay applies and
   * blocked templates may render. Every production caller — sendTemplate
   * and the direct renderTemplate+sendEmail paths — renders WITHOUT this
   * flag, so missing required fields and blocked templates throw instead
   * of mailing sample fiction.
   */
  preview?: boolean
}

export function renderTemplate(id: TemplateId, data?: MailData, opts?: RenderOptions): { subject: string; html: string; text: string } {
  const row = SPECS.find((item) => item.id === id)
  if (!row) throw new Error(`Unknown email template ${id}`)
  const preview = opts?.preview === true
  if (row.blocked && !preview) {
    console.error(`[email] blocked template ${id} refused in production render: ${row.blocked}`)
    throw new Error(`Email template ${id} is blocked from production use: ${row.blocked}`)
  }
  if (row.composer || id === 'P15' || id === 'P16') {
    // These ids have no shell composition: via this renderer they only ever
    // produced sample fixtures. Their live sends use dedicated composers
    // (newsletter, watch/reminder, promoter report, venue monthly), so a
    // production render here would be sample fiction — fail closed.
    if (!preview) {
      console.error(`[email] template ${id} refused in production render: preview-only via renderTemplate`)
      throw new Error(`Email template ${id} is preview-only via renderTemplate; live sends use its dedicated composer`)
    }
    if (row.composer === 'newsletter') return sampleNewsletter()
    if (row.composer === 'watch') return sampleWatchEmail()
    if (row.composer === 'reminder') return sampleReminder()
    if (id === 'P15') return previewPromoterReport()
    return previewVenueMonthly()
  }
  if (preview) {
    const filled = merged(data)
    if ((id === 'L1' || id === 'L2') && !data?.bullets?.length) {
      // Each legal doc's preview shows its OWN sample change notes — the
      // shared SAMPLE_MAIL bullets are the privacy ones.
      filled.bullets = id === 'L1' ? SAMPLE_TERMS_BULLETS : SAMPLE_MAIL.bullets
    }
    if (id === 'C1' && !data?.name) filled.name = 'there'
    if (id === 'P2' || id === 'P3') {
      // The sample composition keeps its manage/poster links; production
      // renders below omit any link whose href was not supplied.
      filled.manageHref = filled.manageHref || `${HOME}/local/manage/sample`
      filled.posterHref = filled.posterHref || `${HOME}/local/poster/sample`
    }
    return shell(row, filled)
  }
  const filled: MailData = { ...(data ?? {}) }
  const missing = row.required.filter((key) => {
    const value = filled[key]
    // An array of blanks (['']) is as missing as an empty array: a legal
    // notice whose change bullets are blank must fail closed, not send
    // an empty short version.
    return Array.isArray(value)
      ? value.every((item) => typeof item !== 'string' || item.trim() === '')
      : typeof value !== 'string' || value.trim() === ''
  })
  if (missing.length) {
    console.error(`[email] template ${id} missing required field(s) in production render: ${missing.join(', ')}`)
    throw new Error(`Email template ${id} is missing required field(s): ${missing.join(', ')}`)
  }
  if (filled.bullets) filled.bullets = filled.bullets.map((item) => item.trim()).filter(Boolean)
  return shell(row, filled)
}

/**
 * The one header policy for catalogue mail, called by sendTemplate for
 * every kind. Transactional templates get no List-Unsubscribe headers
 * (listUnsubscribeHeaders refuses that kind without an explicit force
 * flag, which no caller here passes). A one-click URL is advertised
 * only when a signed, valid target exists for this recipient: marketing
 * with a known user gets the signed newsletter endpoint, P15/P16 with a
 * known user get their signed report endpoints. Without a user there is
 * no signed target — the generic unsigned endpoints 400 on the missing
 * u/k, so they are never minted; a mailto entry may remain on its own.
 * C8 never gets the newsletter one-click even with a user: that target
 * withdraws emailOptIn, not the reminderOptIn consent C8 is sent under,
 * and no reminder-specific signed target exists yet (see the C8
 * classification gate).
 */
export function templateMailHeaders(id: TemplateId, userId?: string | null): Record<string, string> {
  const row = SPECS.find((item) => item.id === id)
  // The mailto: entry sendEmail used to compute for these sends rides
  // along whenever a support address is configured, exactly as it did
  // before the header policy moved here.
  const mailto = supportEmail()
  if (!row || row.kind === 'transactional') return listUnsubscribeHeaders({ kind: 'transactional' })
  let unsubscribeUrl: string | null = null
  if (userId && row.kind === 'report') {
    unsubscribeUrl = row.id === 'P16' ? venueReportUnsubscribeApiUrl(userId) : reportUnsubscribeApiUrl(userId)
  } else if (userId && row.kind === 'marketing' && row.id !== 'C8') {
    unsubscribeUrl = unsubscribeApiUrl(userId)
  }
  return listUnsubscribeHeaders({ kind: row.kind, unsubscribeUrl, mailto })
}

export const CATALOGUE_IDS = SPECS.map((row) => row.id)
