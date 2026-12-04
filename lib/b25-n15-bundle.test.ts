import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { eventEntryLine } from './event-entry'

const mapView = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
const browse = readFileSync(new URL('../app/local/local-browse.tsx', import.meta.url), 'utf8')
const turnstile = readFileSync(new URL('../components/featured-turnstile.tsx', import.meta.url), 'utf8')
const home = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
const detail = readFileSync(new URL('../app/events/[id]/_components/event-detail-client.tsx', import.meta.url), 'utf8')

// Audit v3 N15 (batch B25) — the minor bundle, one pin per item.

test('N15a: the map carries the one-time cluster hint chip, persisted the verify-banner way', () => {
  assert.ok(mapView.includes('Tap a number to zoom into that area'), 'the hint copy is the audit wording, verbatim')
  assert.ok(mapView.includes("const CLUSTER_HINT_KEY = 'vp-map-cluster-hint-seen'"), 'a vp- localStorage key, like vp-verify-banner-dismissed')
  assert.match(mapView, /localStorage\.getItem\(CLUSTER_HINT_KEY\) === '1'/)
  assert.match(mapView, /localStorage\.setItem\(CLUSTER_HINT_KEY, '1'\)/, 'written when shown, so it can only ever show once per device')
  assert.match(mapView, /setClusterHint\(false\)/, 'and it can be dismissed')
  // The settled map behaviour is untouched: count and zoom stay in-map.
  assert.ok(mapView.includes('vp-map-count'), 'the in-map count chip is untouched')
  assert.ok(mapView.includes('aria-label="Map zoom"'), 'the in-map zoom controls are untouched')
})

test('N15b: Local hero button reads "List something" with zero listings, "Your listings" with any', () => {
  assert.match(browse, /hasListings \? 'Your listings' : 'List something'/)
  assert.match(browse, /onClick=\{onMine\}/, 'same button, same destination — label only')
  assert.ok(!browse.includes('>Your listings</button>'), 'the unconditional old label is gone')
})

test('N15c: the Spotlight house tile is a plain signpost, not a card-styled scroll link', () => {
  assert.ok(!turnstile.includes('href="#line-up"'), 'no element links to #line-up anymore')
  assert.ok(!turnstile.includes('Browse the board'), 'the pseudo-CTA line is gone')
  assert.ok(turnstile.includes('Keep scrolling'), 'it reads as the scroll cue it is')
  assert.ok(turnstile.includes('HOUSE AD'), 'the owner-ratified house-ad label stays')
  assert.ok(home.includes('id="line-up"'), 'the anchor target itself is untouched')
})

test('N15d: the entry line renders only from source data that states the claim', () => {
  // Explicit source wording in the captured description.
  assert.equal(eventEntryLine({ description: 'Bookings essential for this performance.' }), 'Bookings essential')
  assert.equal(eventEntryLine({ description: 'Please note: bookings required.' }), 'Bookings essential')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome on the night.' }), 'Walk-ins welcome')
  assert.equal(eventEntryLine({ description: 'No bookings required — just come along.' }), 'Walk-ins welcome')
  assert.equal(eventEntryLine({ description: 'Bookings not required.' }), 'Walk-ins welcome')
  // The structured free flag.
  assert.equal(eventEntryLine({ isFree: true }), 'Free entry')
  assert.equal(eventEntryLine({ isFree: true, description: 'Bookings essential.' }), 'Bookings essential', 'a free event that must be booked states the booking rule')
  // Nothing stated → nothing rendered. A ticket link, a price or a
  // bare mention of booking never become a claim.
  assert.equal(eventEntryLine({}), null)
  assert.equal(eventEntryLine({ isFree: false, description: 'A lovely evening of jazz.' }), null)
  assert.equal(eventEntryLine({ description: 'Book your team in for trivia night fun.' }), null)
  assert.equal(eventEntryLine({ description: 'Group bookings required for tables of eight.' }), null, 'a group-only qualification does not support the general claim')
  assert.equal(eventEntryLine({ description: 'Book online — bookings essential.' }), 'Bookings essential', 'the general form with an online-booking lead-in still renders')
  assert.equal(eventEntryLine({ description: 'You must book tickets in advance.' }), 'Bookings essential', '"must book" followed by its entry object still renders')
  assert.equal(eventEntryLine({ description: 'Tickets must be booked in advance.' }), 'Bookings essential', 'the general tickets-must-be-booked form still renders')
  assert.equal(eventEntryLine({ description: null, isFree: null }), null)
  // Fix round 1 (red review, defect 1): a negated walk-in statement
  // states the opposite of the walk-in claim — it must render
  // nothing, never "Walk-ins welcome".
  assert.equal(eventEntryLine({ description: 'Walk-ins are not welcome — this is a ticketed event only.' }), null, 'a negated walk-in statement renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins not welcome.' }), null, 'the short negated walk-in form renders nothing')
  // Fix round 1 (red review, defect 2): booking claims scoped by
  // what follows them do not support the unqualified general claim.
  assert.equal(eventEntryLine({ description: 'Bookings essential for groups of 10 or more. Everyone else can just turn up.' }), null, 'a group-scoped booking claim with a turn-up contrast renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for the VIP dinner.' }), null, 'a component-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Tickets must be booked in advance for the guided tour component; the exhibition itself is walk-in.' }), null, 'a tour-scoped claim over a walk-in exhibition renders nothing')
  assert.equal(eventEntryLine({ description: 'Attendees must book their own accommodation.' }), null, '"must book" an unrelated object is not an entry claim')
  assert.equal(eventEntryLine({ description: 'You must book by Friday to get the early-bird discount.' }), null, '"must book" by a deadline for a discount is not an entry claim')
  // The scoped forms whose general admission IS walk-in render the
  // walk-in line the source states — never the scoped booking claim.
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for small parties. Bookings essential for groups of eight or more.' }), 'Walk-ins welcome', 'the general walk-in statement wins over the group-scoped booking claim')
  assert.equal(eventEntryLine({ description: 'No bookings required for general admission; bookings essential for the VIP dinner.' }), 'Walk-ins welcome', 'general admission needs no booking; the dinner scope does not become the general claim')
  assert.equal(eventEntryLine({ description: 'You must book by Friday to get the discount. Walk-ins welcome on the night.' }), 'Walk-ins welcome', 'the early-bird deadline is not a booking requirement; the walk-in statement stands')
  // Fix round 2 (delta red review): the suffix guard must be a
  // general scope detector, not an adjective list — ANY group /
  // member / conditional scope in the claim's sentence renders
  // nothing, in whatever form the listing dresses it up.
  assert.equal(eventEntryLine({ description: 'Bookings essential for school groups.' }), null, 'a school-group-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for community groups.' }), null, 'a community-group-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for senior groups.' }), null, 'a senior-group-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for a group.' }), null, 'an article + group scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for your group.' }), null, 'a possessive + group scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential (groups only).' }), null, 'a parenthesised groups-only scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential, groups only.' }), null, 'a comma groups-only scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential — groups only.' }), null, 'a dash groups-only scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential (for groups).' }), null, 'a parenthesised for-groups scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential if you are a group of 10 or more.' }), null, 'a conditional group scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for non-members.' }), null, 'a non-member scope renders nothing — the negation of a listed word is still a scope')
  // Fix round 2 (delta red review): the walk-in claim carries the
  // same scoping hole in the dangerous direction — an "… only"
  // restriction after "welcome" must render nothing.
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for members only.' }), null, 'a members-only walk-in restriction renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for ticket holders only.' }), null, 'a ticket-holders-only walk-in restriction renders nothing')
  // Fix round 3 (delta red round 2): the guard must be STRUCTURAL,
  // not a noun list — (i) a generic "only" anywhere in the claim
  // sentence's remainder disqualifies on the booking side too.
  assert.equal(eventEntryLine({ description: 'Bookings essential (students only).' }), null, 'a students-only booking restriction renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential — concession holders only.' }), null, 'a concession-holders-only booking restriction renders nothing')
  // (ii) An unrecognised "for <noun phrase>" continuation is a scope
  // until shown to be the event itself — every noun variant delta
  // red cited renders nothing.
  assert.equal(eventEntryLine({ description: 'Bookings essential for students.' }), null, 'a students-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for pensioners.' }), null, 'a pensioners-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for families.' }), null, 'a families-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for children.' }), null, 'a children-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for schools.' }), null, 'a schools-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for locals.' }), null, 'a locals-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for residents.' }), null, 'a residents-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for couples.' }), null, 'a couples-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for teams.' }), null, 'a teams-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for clubs.' }), null, 'a clubs-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for classes.' }), null, 'a classes-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for wheelchair users.' }), null, 'a wheelchair-users-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for patrons with a disability.' }), null, 'a disability-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for concession-card holders.' }), null, 'a concession-card-holders-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for holders of a concession card.' }), null, 'a holders-of-a-concession-card-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for anyone under 18.' }), null, 'an anyone-under-18-scoped booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for under-18s.' }), null, 'an under-18s-scoped booking claim renders nothing')
  // (ii, head forms) A scope at the head of the claim's own sentence
  // disqualifies just as surely as one after it.
  assert.equal(eventEntryLine({ description: 'For students, bookings essential.' }), null, 'a fronted for-students scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Students: bookings essential.' }), null, 'a colon-label students scope renders nothing')
  // (iii) Conditional markers beyond "if" — when / whenever /
  // provided / once / "but only" — disqualify on both sides.
  assert.equal(eventEntryLine({ description: 'Bookings essential when booking for 10+ people.' }), null, 'a when-conditional booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential whenever 10 or more attend together.' }), null, 'a whenever-conditional booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential provided you are coming as a family.' }), null, 'a provided-conditional booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential once the group reaches 10.' }), null, 'a once-conditional booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential, but only for those booking as a couple.' }), null, 'a but-only booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome, provided you hold a ticket.' }), null, 'a provided-conditional walk-in claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome once you hold a ticket.' }), null, 'a once-conditional walk-in claim renders nothing')
  // (iv) Scoped walk-in / no-booking claims with unlisted nouns —
  // the dangerous direction — render nothing.
  assert.equal(eventEntryLine({ description: 'No bookings required for students.' }), null, 'a students-scoped no-booking statement does NOT become the general walk-in claim')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for locals.' }), null, 'a locals-scoped walk-in claim renders nothing')
  // The §4 carve-out boundary: the affirmative small-parties welcome
  // keeps rendering, but adding the exclusion flips it to nothing,
  // and the booking side has no such carve-out.
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for small parties.' }), 'Walk-ins welcome', 'the ruled-acceptable small-parties welcome still renders')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for small parties only.' }), null, 'small parties ONLY states an exclusion — renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for small parties.' }), null, 'no small-parties carve-out on the booking side')
  // Positive pins for the closed allowlist: event-scoped and
  // universal "for …" continuations still render.
  assert.equal(eventEntryLine({ description: 'Bookings essential for entry.' }), 'Bookings essential', '"for entry" scopes to the event itself and renders')
  assert.equal(eventEntryLine({ description: 'Bookings essential for admission.' }), 'Bookings essential', '"for admission" scopes to the event itself and renders')
  assert.equal(eventEntryLine({ description: 'Bookings essential for everyone.' }), 'Bookings essential', '"for everyone" is universal and renders')
  assert.equal(eventEntryLine({ description: 'Bookings essential for all attendees.' }), 'Bookings essential', '"for all attendees" is universal and renders')
  assert.equal(eventEntryLine({ description: "Bookings essential for Saturday's performance." }), 'Bookings essential', 'a possessive performance form scopes to the event itself and renders')
  assert.equal(eventEntryLine({ description: "Bookings essential for tonight's performance." }), 'Bookings essential', 'the tonight performance form scopes to the event itself and renders')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for everyone.' }), 'Walk-ins welcome', 'a universal walk-in continuation renders')
  assert.equal(eventEntryLine({ description: 'No bookings required for general admission.' }), 'Walk-ins welcome', 'the allowlisted general-admission no-booking form renders the walk-in line')
  // Fix round 4 (delta red round 3, §3(i)): the allowlist must match
  // the WHOLE extracted phrase — a universal phrase carrying a
  // trailing restriction is a scope, not a universal.
  assert.equal(eventEntryLine({ description: 'Bookings essential for all attendees under 18.' }), null, 'an all-attendees phrase with an under-18 trailing restriction renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for all patrons with a disability.' }), null, 'an all-patrons phrase with a disability trailing restriction renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for all visitors aged 65 and over.' }), null, 'an all-visitors phrase with an aged-65-and-over trailing restriction renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for all patrons under 18.' }), null, 'a walk-in all-patrons phrase with an under-18 trailing restriction renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for all visitors with mobility needs.' }), null, 'a walk-in all-visitors phrase with a mobility-needs trailing restriction renders nothing')
  assert.equal(eventEntryLine({ description: 'No bookings required for all attendees with a concession card.' }), null, 'a no-booking all-attendees phrase with a concession-card trailing restriction does NOT become the general walk-in claim')
  assert.equal(eventEntryLine({ description: "Bookings essential for Saturday's performance for students." }), null, 'a performance phrase with trailing restriction text renders nothing — the performance forms are whole-phrase too')
  assert.equal(eventEntryLine({ description: 'Bookings essential for the performance.' }), 'Bookings essential', 'the whole-phrase determiner performance form still renders')
  // Fix round 4 (delta red round 3, §3(ii)): the inverted "for …"
  // rule evaluates the FIRST "for <phrase>" anywhere in the claim
  // sentence's remainder — one intervening word no longer defeats it.
  assert.equal(eventEntryLine({ description: 'Bookings essential online for students.' }), null, 'an online-intervening students scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential especially for students.' }), null, 'an especially-intervening students scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential, especially for students.' }), null, 'the comma especially-intervening students scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential particularly for families.' }), null, 'a particularly-intervening families scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential through the venue for locals.' }), null, 'a through-the-venue-intervening locals scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome here for locals.' }), null, 'a here-intervening locals walk-in scope renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome on the day for locals.' }), null, 'an on-the-day-intervening locals walk-in scope renders nothing')
  assert.equal(eventEntryLine({ description: 'No bookings required online for students.' }), null, 'an online-intervening students no-booking scope does NOT become the general walk-in claim')
  // Fix round 4 (delta red round 3, §3(iii)): the conditional set is
  // completed — unless / inverted should / in case — on both sides.
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome unless it is a sell-out night.' }), null, 'an unless-conditional walk-in claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential unless you hold a season pass.' }), null, 'an unless-conditional booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential should you wish to guarantee a seat.' }), null, 'an inverted should-conditional booking claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential in case the venue reaches capacity.' }), null, 'an in-case-conditional booking claim renders nothing')
  // Fix round 5 (delta red round 4, §3): the scope can sit in the
  // SUBJECT of a "must book" claim — a position none of the earlier
  // guards inspected. The rule is inverted, not a noun list: an
  // explicit clause subject that is not in the small universal set
  // (everyone / everybody / all attendees|visitors|patrons|guests /
  // the bare generic plurals / you / no explicit subject) is a
  // subgroup scope and renders nothing.
  assert.equal(eventEntryLine({ description: 'Students must book in advance.' }), null, 'a students-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Students must book tickets in advance.' }), null, 'a students-subject must-book-tickets claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Families must book a table.' }), null, 'a families-subject must-book-a-table claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Pensioners must book in advance.' }), null, 'a pensioners-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Locals must book in advance.' }), null, 'a locals-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Children must book in advance.' }), null, 'a children-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Residents must book in advance.' }), null, 'a residents-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Couples must book in advance.' }), null, 'a couples-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Teams must book in advance.' }), null, 'a teams-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Concession holders must book in advance.' }), null, 'a concession-holders-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: 'Under-18s must book in advance.' }), null, 'an under-18s-subject must-book claim renders nothing')
  // The worst form: the scoped subject claim must NOT override an
  // explicit general walk-in statement via precedence — the mirror
  // image of the preserved VIP-dinner contrast.
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for general admission, students must book in advance.' }), 'Walk-ins welcome', 'the general walk-in statement stands; the students-only booking duty does not become the general claim')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome, students must book in advance.' }), 'Walk-ins welcome', 'the bare walk-in statement stands over the students-only booking duty')
  assert.equal(eventEntryLine({ description: 'No bookings required, students must book in advance.' }), 'Walk-ins welcome', 'the general no-booking statement stands over the students-only booking duty')
  // Positive pins: universal/generic subjects keep rendering.
  assert.equal(eventEntryLine({ description: 'Everyone must book in advance.' }), 'Bookings essential', 'a universal everyone subject still renders')
  assert.equal(eventEntryLine({ description: 'Everybody must book in advance.' }), 'Bookings essential', 'a universal everybody subject still renders')
  assert.equal(eventEntryLine({ description: 'Attendees must book in advance.' }), 'Bookings essential', 'a generic attendees subject still renders')
  assert.equal(eventEntryLine({ description: 'Attendees must book tickets in advance.' }), 'Bookings essential', 'a generic attendees subject with the tickets object still renders')
  assert.equal(eventEntryLine({ description: 'Visitors must book in advance.' }), 'Bookings essential', 'a generic visitors subject still renders')
  assert.equal(eventEntryLine({ description: 'Patrons must book in advance.' }), 'Bookings essential', 'a generic patrons subject still renders')
  assert.equal(eventEntryLine({ description: 'All attendees must book in advance.' }), 'Bookings essential', 'an all-attendees subject still renders')
  assert.equal(eventEntryLine({ description: 'All visitors must book in advance.' }), 'Bookings essential', 'an all-visitors subject still renders')
  assert.equal(eventEntryLine({ description: 'All patrons must book in advance.' }), 'Bookings essential', 'an all-patrons subject still renders')
  assert.equal(eventEntryLine({ description: 'You must book in advance.' }), 'Bookings essential', 'a you subject still renders')
  // The page wires it into the details card's structured facts only.
  assert.ok(detail.includes('eventEntryLine({ isFree: event?.isFree, description: event?.description })'))
  assert.match(detail, /entryLine \? <EventDetailRow icon=\{entryIcon\}>\{entryLine\}<\/EventDetailRow> : null/)
})
