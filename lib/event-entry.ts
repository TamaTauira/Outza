/**
 * The event page's one structured entry line (audit v3 N15d):
 * "Walk-ins welcome" / "Bookings essential" / "Free entry".
 *
 * HARD RULE — never infer, never fabricate. A line renders only when
 * the event's own source data states the claim:
 *
 * - "Bookings essential" / "Walk-ins welcome" come ONLY from explicit
 *   wording in the event's captured source description (the `description`
 *   text the ingest already stores on the Event record). The patterns
 *   below match the claim as stated, in the organiser's/source's own
 *   words — not near-synonyms we wish they had used. A booking claim
 *   qualified to groups only ("group bookings required") does NOT
 *   support the general claim and is skipped — whether the scoping
 *   sits before the claim ("group bookings required") or after it
 *   ("bookings essential for groups of 10 or more", "bookings
 *   essential for the VIP dinner", a claim scoped to one component
 *   of an otherwise walk-in event). A negated booking claim
 *   ("no bookings required", "bookings not required", "no need to
 *   book") is the source stating the walk-in claim, so it maps to
 *   "Walk-ins welcome". A negated walk-in statement ("walk-ins are
 *   not welcome", "walk-ins not welcome") states the OPPOSITE of the
 *   walk-in claim and renders nothing. Where a claim's scope or
 *   polarity is ambiguous, this returns null: silence beats a wrong
 *   claim.
 * - "Free entry" comes ONLY from the structured `isFree` flag on the
 *   Event record — the same source-stated boolean the board's Free
 *   filter and the price line already trust (lib/event-facts).
 *
 * There is deliberately NO signal from ticketUrl (a ticket link does
 * not mean the door won't sell), price text, category, venue type or
 * status: none of those state an entry rule. Where the data doesn't
 * say, this returns null and the page renders nothing.
 *
 * Precedence when the data supports more than one line: an explicit
 * booking requirement wins over an explicit walk-in statement (the
 * cost of acting on the wrong one is asymmetric — a visitor who books
 * needlessly loses little; a visitor who walks in to a bookings-only
 * event loses the trip), and both explicit statements win over the
 * free flag (a free event can still require booking; the booking rule
 * is the planning-critical fact).
 */

export type EventEntryLine = 'Walk-ins welcome' | 'Bookings essential' | 'Free entry'

const BOOKING_CLAIM =
  /\bbookings?\s+(?:are\s+)?(?:essential|required|only)\b|\bbooking\s+is\s+(?:essential|required)\b|\bmust\s+be\s+booked\b|\bmust\s+book\s+(?:tickets?|seats?|places?|a\s+table|a\s+spot|your\s+tickets?|online|in\s+advance)\b|\bpre[-\s]?book(?:ing|ed)?\s+(?:is\s+)?(?:essential|required)\b|\badvance\s+bookings?\s+(?:are\s+)?(?:essential|required)\b|\btickets?\s+must\s+be\s+booked\b/gi

const WALK_IN_WELCOME = /\bwalk[-\s]?ins?\b[^.!?]{0,24}\bwelcome\b/gi

const WALK_IN_CLAIM =
  /\bno\s+bookings?\s+(?:required|needed|necessary)\b|\bbookings?\s+not\s+(?:required|needed|essential)\b|\bno\s+need\s+to\s+book\b/gi

/** Scope words (fix round 2): a claim whose sentence carries ANY of
 * these is scoped to a subgroup of visitors, a class of entrant, or a
 * kind of gathering — never to the general visitor — so the
 * unqualified general claim would fabricate. This is a category
 * detector, NOT an adjective/noun enumeration: it fires on the scope
 * word itself in any form ("for school groups", "for a group",
 * "(groups only)", "for non-members", "for ticket holders only"),
 * however the sentence dresses it up. "for this performance" carries
 * no scope word — it scopes to the event itself — and still renders. */
const SCOPE_WORD =
  /\bgroups?\b|\bnon[-\s]?members?\b|\bmembers?\b|\bticket[-\s]?holders?\b|\bpart(?:y|ies)\b|\bfunctions?\b|\bcorporate\b|\bprivate\b|\bguests?\b/i

/** A conditional in the claim's sentence ("…if you are a group of
 * 10 or more", "…if booking for a large party") makes the claim hold
 * only under that condition — scoped, not general. */
const CONDITIONAL_SCOPE = /\bif\b/i

/** The part of `text` from just after position `from` to the end of
 * that sentence. */
function sentenceRemainder(text: string, from: number): string {
  const rest = text.slice(from)
  const end = rest.search(/[.!?]/)
  return end === -1 ? rest : rest.slice(0, end)
}

/** Negators that flip a claim's polarity: "walk-ins are NOT welcome"
 * states the opposite of the walk-in claim. Covers not / no / never /
 * cannot and every n't contraction (can't, don't, doesn't, …). */
const NEGATOR = /\b(?:not|no|never|cannot)\b|n['’]t\b/i

/** True when a "walk-ins … welcome" match is negated — a negator in
 * the gap between "walk-ins" and "welcome" ("Walk-ins are not
 * welcome", "Walk-ins not welcome"), or a negator standing directly
 * before the match ("No walk-ins welcome"). The match is skipped;
 * nothing renders in its place. */
function walkInWelcomeNegated(text: string, match: RegExpMatchArray): boolean {
  if (NEGATOR.test(match[0])) return true
  if (typeof match.index !== 'number') return false
  const before = text.slice(Math.max(0, match.index - 16), match.index).trimEnd()
  return /\b(?:not|no|never|cannot)$/i.test(before) || /n['’]t$/i.test(before)
}

/** True when the text AFTER a walk-in match scopes it to less than
 * the general visitor (fix round 2): an "… only" restriction in the
 * remainder of the sentence ("welcome for members only", "welcome
 * for ticket holders only" — a non-member/non-holder is told the
 * exact opposite of their situation, the dangerous direction), or a
 * subgroup scope word / conditional in that remainder. Party wording
 * alone does NOT disqualify here: "walk-ins welcome for small
 * parties" states those visitors may walk in and carries no
 * exclusion, and that accepted form stays. */
function walkInSuffixDisqualified(text: string, endIndex: number): boolean {
  const sentence = sentenceRemainder(text, endIndex)
  if (/\bonly\b/i.test(sentence)) return true
  if (/\bgroups?\b|\bnon[-\s]?members?\b|\bmembers?\b|\bticket[-\s]?holders?\b|\bfunctions?\b|\bcorporate\b|\bprivate\b|\bguests?\b/i.test(sentence))
    return true
  if (CONDITIONAL_SCOPE.test(sentence)) return true
  return false
}

function hasWalkInClaim(text: string): boolean {
  for (const match of text.matchAll(WALK_IN_WELCOME)) {
    if (walkInWelcomeNegated(text, match)) continue
    if (typeof match.index !== 'number') continue
    if (walkInSuffixDisqualified(text, match.index + match[0].length)) continue
    return true
  }
  for (const match of text.matchAll(WALK_IN_CLAIM)) {
    if (typeof match.index !== 'number') continue
    if (walkInSuffixDisqualified(text, match.index + match[0].length)) continue
    return true
  }
  return false
}

/** True when a booking-claim match does not state the general claim:
 * it is negated ("No bookings required…") or scoped to groups only
 * ("Group bookings required…") — the words immediately before the
 * match say so. The negated form is picked up as a walk-in claim by
 * WALK_IN_CLAIM instead. */
function claimPrefixDisqualified(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 16), index).trimEnd()
  return /\bno$/i.test(before) || /\bgroups?$/i.test(before)
}

/** True when the text AFTER a booking-claim match scopes it to less
 * than the general visitor, so the unqualified general claim would
 * fabricate: a scoping continuation up to the end of the sentence
 * ("…for groups of 10 or more", "…for parties/functions/members",
 * "…for the VIP dinner", "…for the guided tour component"), a
 * contrasting walk-in clause in the same sentence ("…; the
 * exhibition itself is walk-in"), or a contrasting next sentence
 * ("Everyone else can just turn up."). */
function claimSuffixDisqualified(text: string, endIndex: number): boolean {
  const rest = text.slice(endIndex)
  const end = rest.search(/[.!?]/)
  const sentence = end === -1 ? rest : rest.slice(0, end)
  // General scope detector (fix round 2): ANY group/member/holder/
  // party/function/corporate/private/guest scope word, or any
  // conditional, ANYWHERE in the remainder of the claim's sentence
  // disqualifies — not just the forms a list happens to start with.
  // This catches "for school/community/senior groups", "for a/your
  // group", "(groups only)", ", groups only.", "(for groups)",
  // "if you are a group of 10 or more" and "for non-members" alike.
  if (SCOPE_WORD.test(sentence) || CONDITIONAL_SCOPE.test(sentence)) return true
  // Scoped to one named component of the event, not the event itself.
  if (
    /^[\s,;:—–-]*?(?:in\s+advance\s+)?for\s+(?:the\s+|a\s+|an\s+|our\s+)?(?:[\w'&-]+\s+){0,3}?(?:dinner|lunch|brunch|breakfast|tour|component|session|class|workshop|masterclass|tasting|lecture|seminar)\b/i.test(
      sentence,
    )
  )
    return true
  // A contrasting walk-in clause inside the same sentence means the
  // booking claim covers only part of the event.
  if (/;\s*[^;]*\bwalk[-\s]?ins?\b/i.test(sentence)) return true
  if (/\beveryone\s+else\b[^;]*\bturn\s+up\b/i.test(sentence)) return true
  // The contrasting clause as the immediately following sentence.
  if (end !== -1) {
    const next = rest.slice(end + 1)
    if (/^\s*everyone\s+else\b[^.!?]*\bturn\s+up\b/i.test(next)) return true
  }
  return false
}

/** The part of the claim's own sentence that precedes the match:
 * a scope word there ("For school groups, bookings essential…")
 * scopes the claim just as surely as one after it. */
function sentenceHead(text: string, index: number): string {
  const before = text.slice(0, index)
  const start = Math.max(before.lastIndexOf('.'), before.lastIndexOf('!'), before.lastIndexOf('?')) + 1
  return before.slice(start)
}

function hasBookingClaim(text: string): boolean {
  for (const match of text.matchAll(BOOKING_CLAIM)) {
    if (typeof match.index !== 'number') continue
    if (claimPrefixDisqualified(text, match.index)) continue
    if (SCOPE_WORD.test(sentenceHead(text, match.index))) continue
    if (claimSuffixDisqualified(text, match.index + match[0].length)) continue
    return true
  }
  return false
}

export function eventEntryLine(input: {
  isFree?: boolean | null
  description?: string | null
}): EventEntryLine | null {
  const text = (input.description ?? '').replace(/\s+/g, ' ').trim()
  if (text) {
    if (hasBookingClaim(text)) return 'Bookings essential'
    if (hasWalkInClaim(text)) return 'Walk-ins welcome'
  }
  if (input.isFree === true) return 'Free entry'
  return null
}
