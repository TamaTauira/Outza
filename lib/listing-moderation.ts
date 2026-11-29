/** Rules that keep junk, unfinished and unmoderated listings off public pages. */

const JUNK_TITLE = /^\s*\[?test\]?\b/i
const JUNK_REPEAT = /\btest test\b/i
const PRIVATE_EVENT = /private event/i
const MODEL_PENDING = /\[model (pending|unconfirmed)\]/i
const STATUS_WORD = /\b(cancell?ed|postponed|sold[- ]?out|rescheduled)\b/i
const RALLY = /\b(protests?|rall(?:y|ies)|demonstrations?)\b/i
/**
 * A class or product demonstration is not a rally. Protest and rally wording still hides the listing.
 * The harm list stays specific so ordinary classes and trivia are not held for review.
 */
const BENIGN_DEMONSTRATION = /\b(?:product|cooking|software|sales|dance|craft|art)\s+demonstrations?\b|\bdemonstrations?\s+(?:class|workshop|kitchen|video)\b/i
const REVIEW = /\b(nylon cable ties|restrain and arrest|incite violence|firearms?|self-harm|suicide bomb)\b/i
const FAKE_PAGE = /(^|\.)example\.(com|org|net)$|localhost|\.test$/i
const FAKE_IMAGE = /picsum\.photos|placehold\.co|via\.placeholder\.com|source\.unsplash\.com/i
const OFF_BOARD = /\b(bni|regus|\d-day training|one-day training)\b/i
const PROFANE_TITLE = /\b(?:fuck\w*|shit|cunt|bitch|whore|slut|nigger|faggot|fk)\b/i
const RESIDENTS_ONLY = /\bresidents?[ -]?only\b|\bresidents?\s+(?:&|and)\s+(?:their\s+)?guests?\s+only\b/i
const FORM_TITLE = /\b(?:vendor|stallholder|stall[ -]holder|exhibitor)\s+(?:registrations?|applications?|sign[ -]?ups?|bookings?)\b|\bprivate\s+(?:party|event|function)\s+bookings?\b/i

export function junkTitle(title: string): boolean {
  return JUNK_TITLE.test(title) || JUNK_REPEAT.test(title) || PRIVATE_EVENT.test(title) || MODEL_PENDING.test(title)
}

/** Short blurbs are hidden on new ingests. An empty description is not treated as junk. */
export function junkDescription(description: string | null | undefined): boolean {
  if (description == null) return false
  const text = description.trim()
  return text.length > 0 && text.length < 40
}

export function needsModeration(title: string, description?: string | null): boolean {
  return REVIEW.test(`${title}\n${description ?? ''}`)
}

/** Profanity in the title itself. A description quoting lyrics is not held for it. */
export function profaneTitle(title: string): boolean {
  return PROFANE_TITLE.test(title)
}

/**
 * Listings that were never public events: a residents-only gathering, a
 * vendor or exhibitor form, a private-party booking page. Sources list
 * them beside real events (E2E-12); the board is not the place for any
 * of them. The form patterns read the title only — a real market may
 * mention stallholder applications in its description.
 */
export function nonPublicListing(title: string, description?: string | null): boolean {
  if (FORM_TITLE.test(title)) return true
  return RESIDENTS_ONLY.test(`${title}\n${description ?? ''}`)
}

/**
 * Title-only non-public patterns. A vendor registration form or a
 * residents-only page names itself in the title; unlike a description
 * mention (a public fete noting residents-only parking), a title match
 * is not a public listing by construction, so the auto-resolver keeps
 * these hidden without spending a person or a model call on them.
 */
export function nonPublicTitle(title: string): boolean {
  return FORM_TITLE.test(title) || RESIDENTS_ONLY.test(title)
}



export function isRally(title: string, description?: string | null): boolean {
  const text = `${title}\n${description ?? ''}`
  if (!RALLY.test(text)) return false
  if (BENIGN_DEMONSTRATION.test(text) && !/\b(protests?|rall(?:y|ies))\b/i.test(text)) return false
  return true
}

export function statusFromTitle(title: string): 'CANCELLED' | 'POSTPONED' | 'SOLD_OUT' | 'RESCHEDULED' | null {
  const match = title.match(STATUS_WORD)
  if (!match) return null
  const word = match[1].toLowerCase()
  if (word.startsWith('cancel')) return 'CANCELLED'
  if (word.startsWith('postpon')) return 'POSTPONED'
  if (word.startsWith('sold')) return 'SOLD_OUT'
  return 'RESCHEDULED'
}

export function listingModeration(title: string, description?: string | null): { hidden: boolean; moderationStatus: 'review' | 'hidden' | 'approved' } {
  // The E2E-12 screens (profanity, non-public) hold for a human rather
  // than hiding outright: they are heuristics over organiser prose, and
  // a heuristic must not permanently bury a legitimate public listing
  // (a public fete whose description mentions residents-only parking is
  // the standing example). Held is still off the board until approved.
  if (needsModeration(title, description) || isRally(title, description) || profaneTitle(title) || nonPublicListing(title, description)) return { hidden: true, moderationStatus: 'review' }
  if (junkTitle(title) || junkDescription(description) || OFF_BOARD.test(title)) return { hidden: true, moderationStatus: 'hidden' }
  return { hidden: false, moderationStatus: 'approved' }
}

export function fakePublicUrl(url?: string | null): boolean {
  if (!url) return false
  try {
    const host = new URL(url).hostname.toLowerCase()
    return FAKE_PAGE.test(host) || FAKE_IMAGE.test(host)
  } catch {
    return false
  }
}
