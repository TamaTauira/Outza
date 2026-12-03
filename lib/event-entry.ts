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
 *   support the general claim and is skipped. A negated booking claim
 *   ("no bookings required", "bookings not required", "no need to
 *   book") is the source stating the walk-in claim, so it maps to
 *   "Walk-ins welcome".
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
  /\bbookings?\s+(?:are\s+)?(?:essential|required|only)\b|\bbooking\s+is\s+(?:essential|required)\b|\bmust\s+book\b|\bpre[-\s]?book(?:ing|ed)?\s+(?:is\s+)?(?:essential|required)\b|\badvance\s+bookings?\s+(?:are\s+)?(?:essential|required)\b|\btickets?\s+must\s+be\s+booked\b/gi

const WALK_IN_CLAIM =
  /\bwalk[-\s]?ins?\b[^.!?]{0,24}\bwelcome\b|\bno\s+bookings?\s+(?:required|needed|necessary)\b|\bbookings?\s+not\s+(?:required|needed|essential)\b|\bno\s+need\s+to\s+book\b/i

/** True when a booking-claim match does not state the general claim:
 * it is negated ("No bookings required…") or scoped to groups only
 * ("Group bookings required…") — the words immediately before the
 * match say so. The negated form is picked up as a walk-in claim by
 * WALK_IN_CLAIM instead. */
function claimDisqualified(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 16), index).trimEnd()
  return /\bno$/i.test(before) || /\bgroups?$/i.test(before)
}

function hasBookingClaim(text: string): boolean {
  for (const match of text.matchAll(BOOKING_CLAIM)) {
    if (typeof match.index === 'number' && claimDisqualified(text, match.index)) continue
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
    if (WALK_IN_CLAIM.test(text)) return 'Walk-ins welcome'
  }
  if (input.isFree === true) return 'Free entry'
  return null
}
