/**
 * Service listings: rows in the catalogue that are a desk, a lending
 * service or a governance meeting rather than something to go to —
 * Justice of the Peace desks, equipment hire, AGMs. They are real
 * listings and stay on the board, in search and in their category;
 * the quality floor for default surfaces (ruthless audit v2, C8) is
 * only that they never LEAD a default list. Ranking reads this as a
 * demotion key inside the availability buckets: within a bucket,
 * genuine events sort first and service listings follow, each class
 * keeping its usual start/title order.
 *
 * Title-only, deliberately narrow, in the idiom-guard style of
 * lib/tag-evidence.ts: every family carries the guards its false
 * positives taught. A concert by JP Saxe is not a JP desk; a board
 * game night called "The Board Meeting" is not a governance meeting;
 * a band advertising a live showcase is an event, not a hire desk.
 * The floor is a floor, not a census — service names outside these
 * families (citizenship ceremonies, one-off council desks) are a
 * known, accepted miss.
 */

const JP_SERVICE =
  /\bjustice of the peace\b|\(\s*jp\s*\)|\bjp\s+(?:service|desk|signing|witnessing)\b/i

/** Document signing/witnessing as the service itself. A book signing
 * has no document object after the verb, so it never matches. */
const DOCUMENT_SERVICE =
  /\b(?:witnessing|signing)\s+(?:of\s+)?(?:documents?|statutory declarations?|declarations?|forms?|passports?|signatures?)\b/i

const GOVERNANCE_STRONG = /\b(?:agm|a\.g\.m|annual general meeting)\b/i
const GOVERNANCE_WEAK =
  /\b(?:general meeting|committee meeting|board meeting|body corporate meeting|owners corporation meeting|council meeting|public meeting|strata meeting)\b/i
/** A play called "The Annual General Meeting" is a show, not a meeting. */
const THEATRE_GUARD = /\b(?:play|theatre|theater|one[- ]act|monologue)\b/i
/** A "general meeting" that is really a fan social wears it in the title. */
const SOCIAL_GUARD =
  /\b(?:listening party|game night|games night|board ?games?|trivia|quiz|social|party|meetup)\b/i

const HIRE = /\bhire\b/i
/** "Hire" beside a real event word is the venue line, not the listing:
 * the showcase, trivia night or guided ride is the thing to go to. */
const HIRE_EVENT_WORDS =
  /\b(?:showcase|concert|gig|live|festival|market|walk|ride|tour|class|workshop|trivia|quiz|bingo|movie|film|launch)\b/i

const BORROW = /\bborrow\s+(?:a|an|the)\b/i
/** Borrow-a-dog socials and puppy playdates are events, not lending desks. */
const BORROW_SOCIAL_GUARD = /\b(?:walk|social|meetup|party|picnic|playdate|puppy|dogs?)\b/i
const LOAN_SERVICE =
  /\b(?:thermal\s+camera|camera|equipment|tool|device|e-?reader)s?\s+(?:loan|loans|hire|borrowing)\b|\b(?:equipment|tool)\s+loans?\b|\b(?:tool|seed|toy)\s+library\b|\blibrary of things\b/i

const SERVICE_DESK =
  /\b(?:service|help|information|enquiries|advice)\s+desk\b|\btax help\b|\btech\s+(?:help|support)\b|\bone[- ]on[- ]one\s+tech\b/i

/** True when the title names a service desk, a lending service or a
 * governance meeting rather than an event to go to. */
export function isServiceListing(title?: string | null): boolean {
  const t = (title ?? '').trim()
  if (!t) return false
  if (JP_SERVICE.test(t) || DOCUMENT_SERVICE.test(t) || SERVICE_DESK.test(t)) return true
  if (LOAN_SERVICE.test(t)) return true
  if (GOVERNANCE_STRONG.test(t) && !THEATRE_GUARD.test(t)) return true
  if (GOVERNANCE_WEAK.test(t) && !THEATRE_GUARD.test(t) && !SOCIAL_GUARD.test(t)) return true
  if (HIRE.test(t) && !HIRE_EVENT_WORDS.test(t)) return true
  if (BORROW.test(t) && !BORROW_SOCIAL_GUARD.test(t)) return true
  return false
}

/** Sort key for the quality floor: genuine events 0, service listings 1. */
export function serviceRank(title?: string | null): number {
  return isServiceListing(title) ? 1 : 0
}
