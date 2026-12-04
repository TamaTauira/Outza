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
 *   of an otherwise walk-in event). A booking claim can also carry
 *   its scope in its clause subject ("students must book in
 *   advance") — a non-universal subject disqualifies it too. A negated booking claim
 *   ("no bookings required", "bookings not required", "no need to
 *   book") is the source stating the walk-in claim, so it maps to
 *   "Walk-ins welcome". A negated walk-in statement ("walk-ins are
 *   not welcome", "walk-ins not welcome") states the OPPOSITE of the
 *   walk-in claim and renders nothing. Where a claim's scope or
 *   polarity is ambiguous, this returns null: silence beats a wrong
 *   claim. Scope detection is SENTENCE-scoped by design: a scope
 *   stated in a separate following sentence ("Bookings essential.
 *   This applies to groups of 10 or more.") is outside the claim's
 *   own sentence and is not chased — delta red round 2 noted this
 *   and explicitly did not require it.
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

/** Scope words (fix round 2, retained as a backstop): a claim whose
 * sentence carries ANY of these is scoped to a subgroup of visitors,
 * a class of entrant, or a kind of gathering — never to the general
 * visitor — so the unqualified general claim would fabricate. The
 * round-3 structural rules below (generic "only", inverted "for …",
 * broader conditionals) are the primary guard; this detector remains
 * for scope forms that carry neither signal ("(groups only)" is
 * caught by "only" too, ", groups only." likewise). */
const SCOPE_WORD =
  /\bgroups?\b|\bnon[-\s]?members?\b|\bmembers?\b|\bticket[-\s]?holders?\b|\bpart(?:y|ies)\b|\bfunctions?\b|\bcorporate\b|\bprivate\b|\bguests?\b/i

/** Conditional markers (fix round 3; completed in fix round 4): a
 * conditional anywhere in the claim's sentence ("…if you are a
 * group of 10 or more", "…when booking for 10+ people", "…whenever
 * 10 or more attend together", "…provided you are coming as a
 * family", "…once the group reaches 10", "…, but only for those
 * booking as a couple", "…unless you hold a season pass", "…unless
 * it is a sell-out night", the inverted "…should you wish to
 * guarantee a seat", "…in case the venue reaches capacity") makes
 * the claim hold only under that condition — scoped, not general.
 * This is a closed list of conditional CONSTRUCTIONS, not of scope
 * nouns. */
const CONDITIONAL_SCOPE =
  /\bif\b|\bwhen(?:ever)?\b|\bprovided\b|\bonce\b|\bbut\s+only\b|\bunless\b|\bshould\b|\bin\s+case\b/i

/** Fix round 3 — the inverted "for …" rule (completed in fix
 * round 4). A claim whose sentence remainder contains a
 * "for <noun phrase>" — the FIRST such occurrence, wherever it
 * sits in the remainder — is a SCOPE (→ disqualified) UNLESS the
 * phrase, taken as a WHOLE, is event-scoped or universal. The
 * allowlist is small and closed:
 * performance forms scoping to the event itself (determiner or
 * possessive + "performance": "for this performance", "for
 * Saturday's performance", "for tonight's performance"), "for
 * entry", "for admission", "for general admission", "for everyone",
 * and "for all attendees/visitors/patrons". Any OTHER "for …"
 * continuation — students, pensioners, families, locals, holders of
 * a concession card, anyone under 18, the VIP dinner, … — is a
 * subgroup scope until shown to be the event itself, which is
 * exactly this file's "ambiguity → null" rule. */
function isAllowlistedForPhrase(phrase: string): boolean {
  const p = phrase.toLowerCase().replace(/\s+/g, ' ').trim()
  if (p === 'entry' || p === 'admission' || p === 'general admission' || p === 'everyone') return true
  // Fix round 4: EVERY allowlist form is anchored to the WHOLE
  // phrase ($, not a prefix) — "all attendees under 18", "all
  // patrons with a disability" and "the performance …" with any
  // trailing restriction are scopes, not universals. ("everyone"
  // was already exact-matched; now every entry behaves that way.)
  if (/^all\s+(?:attendees|visitors|patrons)$/.test(p)) return true
  // Determiner ("this/that/the/a/an performance") or possessive
  // ("Saturday's / tonight's performance") + "performance" — the
  // whole phrase, nothing after "performance".
  if (/^(?:this|that|the|a|an)\s+performance$/.test(p)) return true
  if (/^[\w'’-]+['’]s\s+performance$/.test(p)) return true
  return false
}

/** The noun phrase of the FIRST "for …" occurrence anywhere in a
 * claim's sentence remainder (fix round 4 — the round-3 version
 * required "for" to immediately follow the claim, so one ordinary
 * intervening word — "online", "especially", "particularly",
 * "through the venue", "here", "on the day" — defeated the rule
 * entirely), or null when the remainder contains no "for …". The
 * phrase runs to the first clause delimiter, so in "No bookings
 * required for general admission; bookings essential for the VIP
 * dinner" the FIRST "for …" belonging to the no-booking claim is
 * "general admission" (allowlisted) — the dinner's "for …" is not
 * the first occurrence and belongs to the dinner's own claim, which
 * is disqualified when that claim is itself evaluated. */
function firstForPhrase(sentenceRemainderText: string): string | null {
  const forMatch = sentenceRemainderText.match(/\bfor\b/i)
  if (!forMatch || typeof forMatch.index !== 'number') return null
  const rest = sentenceRemainderText.slice(forMatch.index + forMatch[0].length).trimStart()
  const phrase = rest.split(/[.;,;:!?()—–]/)[0].trim()
  return phrase === '' ? null : phrase
}

/** True when a claim's sentence remainder contains a "for …" scope
 * (its FIRST "for …" occurrence, wherever it sits in the remainder)
 * whose phrase is not allowlisted. `allowSmallParties` is the ONE
 * documented carve-out (delta red round-2 §4 ruling): on the
 * walk-in side only, "Walk-ins welcome for small parties" is an
 * affirmative welcome stating no exclusion, so that party-size
 * form keeps rendering. It does NOT generalise — "for locals" still
 * disqualifies, and "for small parties only" is disqualified by the
 * generic "only" rule, which is checked before this one. There is
 * no such carve-out on the booking side. */
function forScopeDisqualified(sentenceRemainderText: string, allowSmallParties: boolean): boolean {
  const phrase = firstForPhrase(sentenceRemainderText)
  if (phrase === null) return false
  if (allowSmallParties && /^small\s+part(?:y|ies)$/i.test(phrase)) return false
  return !isAllowlistedForPhrase(phrase)
}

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
 * the general visitor: an "… only" restriction anywhere in the
 * remainder of the sentence ("welcome for members only", "welcome
 * for ticket holders only" — a non-member/non-holder is told the
 * exact opposite of their situation, the dangerous direction), a
 * non-allowlisted "for …" continuation (fix round 3: "welcome for
 * locals", "no bookings required for students"), a conditional
 * marker ("welcome, provided you hold a ticket"), or a subgroup
 * scope word in that remainder. The one exception is the §4-ruled
 * "welcome for small parties" carve-out, which applies only to the
 * affirmative-welcome pattern (`isWelcome`), never to the
 * no-booking inference, and never when "only" is present (checked
 * first). */
function walkInSuffixDisqualified(text: string, endIndex: number, isWelcome: boolean): boolean {
  const sentence = sentenceRemainder(text, endIndex)
  if (/\bonly\b/i.test(sentence)) return true
  if (forScopeDisqualified(sentence, isWelcome)) return true
  if (/\bgroups?\b|\bnon[-\s]?members?\b|\bmembers?\b|\bticket[-\s]?holders?\b|\bfunctions?\b|\bcorporate\b|\bprivate\b|\bguests?\b/i.test(sentence))
    return true
  if (CONDITIONAL_SCOPE.test(sentence)) return true
  return false
}

function hasWalkInClaim(text: string): boolean {
  for (const match of text.matchAll(WALK_IN_WELCOME)) {
    if (walkInWelcomeNegated(text, match)) continue
    if (typeof match.index !== 'number') continue
    if (headDisqualified(text, match.index)) continue
    if (walkInSuffixDisqualified(text, match.index + match[0].length, true)) continue
    return true
  }
  for (const match of text.matchAll(WALK_IN_CLAIM)) {
    if (typeof match.index !== 'number') continue
    if (headDisqualified(text, match.index)) continue
    if (walkInSuffixDisqualified(text, match.index + match[0].length, false)) continue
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
  // Fix round 3 structural signals — no scope-noun vocabulary:
  // (1) a generic "only" ANYWHERE in the remainder of the claim's
  // sentence disqualifies ("(students only)", "— concession holders
  // only" — round 2 only caught this via the listed noun "groups");
  // (2) a non-allowlisted "for …" continuation disqualifies (the
  // inverted rule: an unrecognised "for …" is a scope until shown
  // to be the event itself — "for students", "for families", "for
  // holders of a concession card", "for anyone under 18", …);
  // (3) any conditional marker (if / when / whenever / provided /
  // once / "but only") in the remainder disqualifies.
  if (/\bonly\b/i.test(sentence)) return true
  if (forScopeDisqualified(sentence, false)) return true
  if (CONDITIONAL_SCOPE.test(sentence)) return true
  // Backstop (fix round 2): ANY group/member/holder/party/function/
  // corporate/private/guest scope word ANYWHERE in the remainder
  // also disqualifies ("for school groups", "(for groups)", …).
  if (SCOPE_WORD.test(sentence)) return true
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
 * a scope there ("For students, bookings essential…", "Students:
 * bookings essential…") scopes the claim just as surely as one
 * after it. */
function sentenceHead(text: string, index: number): string {
  const before = text.slice(0, index)
  const start = Math.max(before.lastIndexOf('.'), before.lastIndexOf('!'), before.lastIndexOf('?')) + 1
  return before.slice(start)
}

/** True when the head of the claim's own sentence scopes the claim
 * (fix round 3, structural — no noun list):
 * - a fronted "for …" phrase whose phrase is not allowlisted
 *   ("For students, bookings essential…");
 * - a colon-terminated topic label ("Students: bookings
 *   essential…") — a label sets the claim's scope; the discourse
 *   labels "please note" / "note" state no scope and are exempt;
 * - an "only" or a conditional marker in the head;
 * - (backstop) a round-2 scope word in the head ("For school
 *   groups, bookings essential…"). */
function headDisqualified(text: string, index: number): boolean {
  const head = sentenceHead(text, index)
  if (SCOPE_WORD.test(head)) return true
  if (/\bonly\b/i.test(head)) return true
  if (CONDITIONAL_SCOPE.test(head)) return true
  const forMatch = head.match(/\bfor\s+([^,;:]+)/i)
  if (forMatch && !isAllowlistedForPhrase(forMatch[1])) return true
  const trimmed = head.trimEnd()
  if (trimmed.endsWith(':')) {
    const label = trimmed.slice(0, -1).trim().toLowerCase()
    if (label !== 'please note' && label !== 'note') return true
  }
  return false
}

/** Fix round 5 — subject-position scope on "must …" claims (the
 * inverted logic applied to clause subjects). The guards above
 * inspect a claim's suffix, its sentence head and its "for …"
 * continuations, but a "must book / must be booked" claim can carry
 * its scope in the clause SUBJECT: "Students must book in
 * advance", "Families must book a table". The subject noun phrase
 * is the words before the claim verb within its own clause (the
 * text since the last clause boundary — sentence end, comma,
 * semicolon, colon, dash or open bracket). The rule is inverted,
 * NOT another noun list: an explicit subject disqualifies the
 * claim UNLESS it is in the small closed universal set below —
 * everyone / everybody, the bare generic visitor plurals
 * (attendees / visitors / patrons / guests) with or without
 * "all", and "you". NO explicit subject at all keeps rendering:
 * imperative and passive forms state the general rule ("Bookings
 * essential", "Tickets must be booked in advance" — there
 * "tickets" is the object being booked, not a visitor class, so
 * it is in the set as the passive subject of "must be booked").
 * Any other concrete subject — students, pensioners, locals,
 * concession holders, under-18s, or a noun nobody has thought of
 * yet — is a subgroup scope until shown to be the general
 * visitor, which is this file's "ambiguity → null" rule. (The
 * round-2 SCOPE_WORD head backstop above still independently
 * suppresses a bare "Guests …" head; that pre-existing
 * safe-direction behaviour is unchanged.) */
const UNIVERSAL_SUBJECT = new Set([
  'you',
  'everyone',
  'everybody',
  'attendees',
  'visitors',
  'patrons',
  'guests',
  'all attendees',
  'all visitors',
  'all patrons',
  'all guests',
  'ticket',
  'tickets',
])

/** True when a "must book / must be booked" match's clause subject
 * is an explicit NON-universal subject. Only the "must …" verb
 * forms have a visitor-class subject to inspect; the other claim
 * forms' subjects are the booking nouns themselves ("bookings
 * essential", "pre-booking required"), so they are untouched. */
function mustClaimSubjectDisqualified(text: string, match: RegExpMatchArray): boolean {
  if (!/\bmust\b/i.test(match[0])) return false
  if (typeof match.index !== 'number') return false
  const before = text.slice(0, match.index)
  const boundary = Math.max(
    before.lastIndexOf('.'),
    before.lastIndexOf('!'),
    before.lastIndexOf('?'),
    before.lastIndexOf(';'),
    before.lastIndexOf(','),
    before.lastIndexOf(':'),
    before.lastIndexOf('('),
    before.lastIndexOf('—'),
    before.lastIndexOf('–'),
  )
  const subject = before
    .slice(boundary + 1)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
  if (subject === '') return false
  return !UNIVERSAL_SUBJECT.has(subject)
}

function hasBookingClaim(text: string): boolean {
  for (const match of text.matchAll(BOOKING_CLAIM)) {
    if (typeof match.index !== 'number') continue
    if (claimPrefixDisqualified(text, match.index)) continue
    if (headDisqualified(text, match.index)) continue
    if (mustClaimSubjectDisqualified(text, match)) continue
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
