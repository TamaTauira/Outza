/**
 * The event page's one structured entry line (audit v3 N15d):
 * "Free entry".
 *
 * HARD RULE — never infer, never fabricate. The line renders only
 * from the structured `isFree` flag on the Event record — the same
 * source-stated boolean the board's Free filter and the price line
 * already trust (lib/event-facts). Where the flag doesn't say, this
 * returns null and the page renders nothing.
 *
 * The wording-based claims this helper originally carried
 * ("Bookings essential" / "Walk-ins welcome" parsed out of the
 * event's captured description) were CUT before merge, on the
 * programme coordinator's pre-committed decision: five adversarial
 * review rounds each found the description parser rendering a
 * scoped claim as the unqualified general claim, every time in a
 * new syntactic position — suffix scope, subgroup nouns,
 * conditionals, allowlist prefix-matching, clause subjects, and
 * finally possessive subjects ("students' bookings are essential")
 * and vocative addressees ("students: you must book in advance")
 * (see the batch record, RED5.md). Free-text scope cannot be
 * fenced reliably, so NO description wording renders a line. The
 * `description` input stays in the signature (the page passes the
 * record's fields, and the wiring pin holds that call shape) and
 * is deliberately unused.
 *
 * There is likewise NO signal from ticketUrl (a ticket link does
 * not state an entry rule), price text, category, venue type or
 * status: none of those state an entry rule either.
 */

export type EventEntryLine = 'Free entry'

export function eventEntryLine(input: {
  isFree?: boolean | null
  description?: string | null
}): EventEntryLine | null {
  return input.isFree === true ? 'Free entry' : null
}
