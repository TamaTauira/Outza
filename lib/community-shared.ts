/**
 * Community hub rules. Client-safe: no database, no email, no secrets.
 * Ingested events leave communityKey null and are not affected by these rules.
 */
import { CITIES, type CityDef } from '@/lib/cities'
import { occurrences, isDateStr, isTimeStr, addDaysStr, diffDays, todayIn } from '@/lib/local-shared'
import { INDEX_FRESH_DAYS, assessIndexability } from '@/lib/indexability'
import { placeholderPath } from '@/lib/placeholders'
import { whenRange } from '@/lib/local-seo'
import { stripTrackingParams } from '@/lib/listing-link'
import { addDaysKey, citySlug, cityToday, eventPath, isTonightSlot, slugify, WHEN_KEYS, type WhenKey } from '@/lib/seo'
import { safeHttpUrl, safeWebsiteUrl } from '@/lib/safe-url'
import { isCancelledStatus, NOT_CANCELLED_STATUS_WHERE, escapeLikePattern } from '@/lib/status-judgement'
import { bracketMarkerArms, bracketMarkerHeldBack, INVISIBLE_CHARS, qaFixtureArms, qaFixtureHeldBack, qaFixtureRescueArms } from '@/lib/title-judgement'

export { isCancelledStatus, isStatusSqlHidden, NOT_CANCELLED_STATUS_WHERE, NOT_CANCELLED_STATUS_WHERE_ARMS, CANCELLED_STATUS_WHERE, CHEAP_NOT_CANCELLED_PREFILTER, escapeLikePattern } from '@/lib/status-judgement'

export const COMMUNITY_SECTIONS = [
  { key: 'garage-sales', label: 'Garage sales', short: 'Garage sale', blurb: 'Driveway treasures, moving sales and the good kind of clutter.', boardCategory: 'Community', subTags: [] as string[] },
  { key: 'warehouse-sales', label: 'Warehouse sales', short: 'Warehouse sale', blurb: 'Temporary sales from labels, retailers and wholesalers.', boardCategory: 'Community', subTags: [] as string[] },
  { key: 'school-fundraisers', label: 'School fetes', short: 'School fete', blurb: 'Fetes, sausage sizzles and trivia nights. Suburb only, and no photos of children.', boardCategory: 'Community', subTags: ['Fundraiser'] },
  { key: 'farmers-markets', label: 'Markets', short: 'Market', blurb: 'Produce, flowers, coffee and the Saturday that is worth setting an alarm for.', boardCategory: 'Food & Drink', subTags: ['Market'] },
  { key: 'neighbourhood-popups', label: 'Pop-ups', short: 'Pop-up', blurb: 'Here this weekend, gone next week. Stalls, shops and one-off hangs.', boardCategory: 'Community', subTags: [] as string[] },
  { key: 'community-sport', label: 'Run clubs & sport', short: 'Run clubs & sport', blurb: 'Run clubs, park footy, social comps and the local side’s home game.', boardCategory: 'Sports', subTags: [] as string[] },
  { key: 'community-events', label: 'Community events', short: 'Community', blurb: 'Birding groups, meet-ups and the neighbourhood thing that is not a stall.', boardCategory: 'Community', subTags: [] as string[] },
  { key: 'charity-events', label: 'Charity events', short: 'Charity event', blurb: 'Fundraisers and community drives with a cause on the poster.', boardCategory: 'Community', subTags: ['Fundraiser'] },
  { key: 'dog-friendly', label: 'Dog-friendly meetups', short: 'Dog-friendly', blurb: 'Walks, pup picnics and parks that welcome the goodest plus-one.', boardCategory: 'Community', subTags: [] as string[] },
  { key: 'local-art', label: 'Art & exhibitions', short: 'Art & exhibitions', blurb: 'Studio trails, community galleries and the show in a converted shed.', boardCategory: 'Arts & Culture', subTags: ['Exhibition'] },
  { key: 'workshops-classes', label: 'Workshops & classes', short: 'Workshop', blurb: 'Pottery, painting, sewing and the class you keep meaning to take.', boardCategory: 'Community', subTags: [] as string[] },
  { key: 'fairs-festivals', label: 'Fairs & festivals', short: 'Fair', blurb: 'Street fairs, twilight fairs and the festival weekend in the park.', boardCategory: 'Community', subTags: [] as string[] },
  { key: 'trivia-games', label: 'Trivia & games nights', short: 'Trivia night', blurb: 'Pub trivia, quiz nights, board games and bingo, with your name on the sheet.', boardCategory: 'Community', subTags: [] as string[] },
  { key: 'kids-family', label: 'Kids & family', short: 'Kids & family', blurb: 'Playgroups, play dates and school-holiday fun for the small ones.', boardCategory: 'Community', subTags: [] as string[] },
] as const

export type CommunityKey = (typeof COMMUNITY_SECTIONS)[number]['key']

export const COMMUNITY_RECURRENCE = [
  { key: 'NONE', label: 'Just once' },
  { key: 'WEEKLY', label: 'Every week' },
  { key: 'FORTNIGHTLY', label: 'Every fortnight' },
  { key: 'MONTHLY', label: 'Monthly (same weekday)' },
] as const

export type CommunityRecurrence = (typeof COMMUNITY_RECURRENCE)[number]['key']

/** Submissions per email and per network, rolling 24 hours. */
export const COMMUNITY_RATE_LIMIT = 5
/** Kept for callers. The live threshold is `assessIndexability` in lib/indexability.ts. */
export const COMMUNITY_MIN_SECTION = 5
export const COMMUNITY_MIN_PLACE = 5
export const COMMUNITY_MAX_AHEAD_DAYS = 365
export const COMMUNITY_MAX_RECUR_DAYS = 182
export const COMMUNITY_MAX_SPAN_DAYS = 14
export const COMMUNITY_HOLD_REPORTS = 3

/** AND-clauses for public event queries. Ingested rows have a null approval state and stay visible. Hidden and unmoderated rows stay out. */
/** Hidden, in review, or marked moderation-hidden. The same rule as public listings. */
/** Cancelled judgement lives in lib/status-judgement (RED 797
 * M-a): one definition for JS, SQL and every label consumer. */

export function isHiddenFromPublic(event: { hidden?: boolean | null; moderationStatus?: string | null }): boolean {
  if (event.hidden) return true
  return event.moderationStatus === 'review' || event.moderationStatus === 'hidden'
}

/**
 * Titles held back from every public surface: test and QA rows — including
 * the QA programme's own "QA Test — …" naming (E2E-51) — private events, and
 * unconfirmed model rows. One arm list, shared by the event queries
 * (PUBLIC_EVENT_AND) and the Local queries (HELD_BACK_TITLE_NOT) so the two
 * can never drift apart.
 *
 * The QA arms are boundary-aware on purpose: "QA Test" must be the leading
 * marker, set off by a space, a dash or a colon (or be the whole title), and
 * the bracket markers are the shared grammar in
 * lib/title-judgement (RED 805 M1): [qa]/[test]/[model pending]
 * held wherever positioned and however separated, generated
 * into JS and SQL from one list. A plain contains or a bare
 * "[qa" would also hold back real listings — "QA Testing Workshop",
 * "SQA Test Prep Night", "[QAGOMA] After Dark" — and a bare "qa " prefix
 * would catch a Q&A night billed "QA: …" (the ampersand spelling "Q&A"
 * never matches any arm here). The one accepted cost mirrors the 'test '
 * arm's existing trade with "Test Kitchen": a real listing literally
 * billed "QA Test — …" would be held back too.
 */
// SQL arm budget (RED 791 M7): the separator cross-product was
// 616 OR arms in every public query. The SQL layer now carries
// the separators a substring can cheaply express (space runs,
// tab, underscore, hyphen, colon, dot, pipe, slash, NBSP,
// zero-width) plus leading-space spellings; the JS shaping
// predicate (titleHeldBack, applied on every surface) carries
// the full normalisation — quotes, fullwidth, accents and the
// remaining unicode spaces — so no surface depends on SQL alone.
const TITLE_SEPARATORS = [' ', '\t', '_', '-', ':', '.', '|', '/', '(', ')', '\u00a0', '\u2014', '\u2013', '  ', ' - ']
// RED 798 M5, counts corrected RED 805 M1: the phrase
// contains arms are 13 phrases x 12 PHRASE_SEPARATORS = 156
// contains arms, plus 8 fullwidth phrase arms; the bracket
// grammar (lib/title-judgement) adds 108 contains/endsWith
// arms replacing the old bracket startsWith arms and the
// bare "[test" arm that held [Testing]/[Testament] in SQL
// while JS showed them. RED 809: QA-fixture vocabulary
// widened in an economical space-separated SQL shape (98
// arms) and U+034F bracket specimens added; the whole
// HELD_BACK_TITLE_ARMS list is 499 arms. RED 811 M1 took
// it off the featured loader (FEATURED_PUBLIC_EVENT_AND
// below carries a cheap title prefilter + JS judgement +
// refill); saturation leg A then materialised it into
// heldBackByTitle for every other surface, so no public
// query evaluates the list per row any more. RED 811's
// removal of 9 subsumed arms is NOT carried here: it was
// zero-behaviour economy, and the trigger/generated SQL
// are pinned to the 499-arm list (drift fails CI). The
// 26 genuine-industry rescue arms (RED 811 L3) ride the
// filter shape below, not the flag. Unicode-dash
// runs, double spaces and ' - ' left the PHRASE separator
// list only — TITLE_SEPARATORS (the startsWith arms) still
// carries '  ', ' - ', '\u2014' and '\u2013', because a
// startsWith arm is cheap and 'qa  test' / 'test - gig' have
// no shorter arm. titleHeldBack normalises every separator
// in JS shaping on every surface, so a private title spelled
// with a separator SQL lacks is still held; SQL is only the
// pre-filter, and the gather's totalExact flag covers a chunk
// that fills with JS-held rows.
// LIKE escaping (RED 804 M1): Prisma compiles startsWith/
// contains to LIKE/ILIKE with the value as a PATTERN, so
// every generated arm value escapes \\, % and _ through
// escapeLikePattern — the '_' separator arm must match a
// literal underscore ('test_gig' held, 'Testing Workshop'
// and '[QAGOMA] After Dark' live), and the '\\' phrase
// separator must match a literal backslash
// ('private\\event' held, 'privateevent' not SQL-held).
// equals arms are equality, not LIKE, and ride literal.
const PHRASE_SEPARATORS = [' ', '\t', '-', '_', '.', '|', '/', '\\', ':', ';', '\u00a0', '\u200b']
const toFullwidth = (value: string) => value.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).replace(/ /g, '\u3000')
/**
 * The arm list is no longer evaluated per row in public queries: it is
 * the definition the heldBackByTitle trigger is generated from
 * (lib/held-back-flag-sql.ts -> prisma/sql/20270101_held_back_title_flag.sql).
 * Changing any arm REQUIRES regenerating that SQL, re-running it
 * (snapshot first) and re-running its backfill BEFORE deploying code
 * that relies on the new judgement — lib/held-back-flag.test.ts pins
 * the generated file to this list so drift fails CI.
 */

/**
 * Post-trigger held-back arms (RED 811 L1/L3, merged after the
 * saturation trigger was generated): 38 arms main added via
 * lib/title-judgement (QA fixture synonyms mock/fake/canary/
 * synthetic/lorem/dry-run, bounded 'seed', invisible-char
 * specimens) that the live heldBackByTitle trigger does NOT
 * evaluate yet. They ride the filter explicitly below so the
 * SQL judgement equals main's exactly; HELD_BACK_TITLE_ARMS
 * stays the 499-arm trigger list (generated SQL pinned to
 * it). Remove this block only after regenerating the trigger
 * SQL from the full 537-arm list, re-running it snapshot-first
 * and re-verifying mismatch counts = 0.
 */
export const POST_TRIGGER_HELD_ARMS = (() => {
  const startsWith = (value: string) =>
    ({ title: { startsWith: escapeLikePattern(value), mode: 'insensitive' as const } })
  const contains = (value: string) =>
    ({ title: { contains: escapeLikePattern(value), mode: 'insensitive' as const } })
  const arms = []
  for (const word of ['mock', 'fake', 'canary', 'synthetic', 'lorem', 'dry-run']) {
    arms.push(startsWith(`qa ${word}`), contains(` qa ${word}`),
      startsWith(`q a ${word}`), startsWith(`qa\u200b${word}`))
  }
  arms.push(startsWith('qa dry run'), contains(' qa dry run'),
    startsWith('q a dry run'), startsWith('qa\u200bdry run'))
  arms.push(startsWith('qa\u2063rerun'))
  arms.push(startsWith('qa seed '), startsWith('qa seed-'),
    startsWith('qa seeds '), contains(' qa seed '),
    startsWith('q a seed '), startsWith('qa\u200bseed '))
  arms.push(contains('[te\u2063st'), contains('[te\ufe00st'),
    contains('[model pen\u2063ding'))
  return arms
})()
const POST_TRIGGER_KEYS = new Set(
  POST_TRIGGER_HELD_ARMS.map((arm) => JSON.stringify(arm.title)))
const withoutPostTrigger = <T extends { title: unknown }>(arms: T[]): T[] =>
  arms.filter((arm) => !POST_TRIGGER_KEYS.has(JSON.stringify(arm.title)))

export const HELD_BACK_TITLE_ARMS = [
  ...TITLE_SEPARATORS.flatMap((sep) => [
    { title: { startsWith: escapeLikePattern(`test${sep}`), mode: 'insensitive' as const } },
    { title: { startsWith: escapeLikePattern(`qa${sep}test${sep}`), mode: 'insensitive' as const } },
  ]),
  ...TITLE_SEPARATORS.map((sep) => ({ title: { startsWith: escapeLikePattern(`qa test${sep}`), mode: 'insensitive' as const } })),
  { title: { startsWith: escapeLikePattern('qa test \u2014'), mode: 'insensitive' as const } },
  { title: { startsWith: escapeLikePattern('qa test \u2013'), mode: 'insensitive' as const } },
  { title: { startsWith: escapeLikePattern('test \u2014'), mode: 'insensitive' as const } },
  { title: { startsWith: escapeLikePattern('test \u2013'), mode: 'insensitive' as const } },
  // Leading-space spellings (RED 791 M7): a stored " Private
  // Event" / " Test Gig" must not walk past the startsWith arms.
  ...[' ', '  ', '\t', '\u00a0'].flatMap((lead) => [
    { title: { startsWith: escapeLikePattern(`${lead}test `), mode: 'insensitive' as const } },
    { title: { startsWith: escapeLikePattern(`${lead}qa test`), mode: 'insensitive' as const } },
  ]),
  { title: { equals: 'test', mode: 'insensitive' as const } },
  { title: { equals: 'qa test', mode: 'insensitive' as const } },
  // Bracket markers (RED 805 M1): [qa]/[test]/[model pending]
  // wherever positioned, generated from lib/title-judgement.
  ...withoutPostTrigger(bracketMarkerArms()),
  // QA-fixture titles (RED 808 M2): "QA Rerun …" and kin,
  // fixture-shaped so genuine "QA: …" Q&A nights stay live.
  ...withoutPostTrigger(qaFixtureArms()),
  ...['test test', 'private event',
    'private party', 'private parties', 'private function', 'private gathering',
    'invite only', 'invites only', 'invitation only', 'by invitation',
    'graduation dinner', 'graduation ball', 'school formal'].flatMap((phrase) =>
    PHRASE_SEPARATORS.map((sep) => ({
      title: { contains: escapeLikePattern(phrase.replace(/ /g, sep)), mode: 'insensitive' as const },
    }))),
  // Fullwidth spellings (RED 795 M8): the SQL layer carries the
  // fullwidth phrase itself; JS normalisation is the second half.
  ...['test test', 'private event', 'private party', 'invite only', 'invitation only', 'school formal', 'graduation dinner', 'graduation ball']
    .map((phrase) => ({ title: { contains: escapeLikePattern(toFullwidth(phrase)), mode: 'insensitive' as const } })),
  { title: { startsWith: escapeLikePattern(toFullwidth('test ')), mode: 'insensitive' as const } },
  { title: { startsWith: escapeLikePattern(toFullwidth('qa test')), mode: 'insensitive' as const } },
]

/**
 * The held-back title rule as a standalone filter, for public queries on
 * a model PUBLIC_EVENT_AND does not fit (LocalListing has no
 * approval-state fields). Materialised (saturation leg A): the
 * held_back_title_flag() trigger evaluates HELD_BACK_TITLE_ARMS once
 * per title write into heldBackByTitle, so a public read is one boolean
 * instead of NOT (OR of 499 title ILIKE arms) per candidate row — the
 * negated substring arms could not use the pg_trgm index and set the
 * per-statement CPU floor under the 1 Jan 2027 saturation. Semantics
 * are the old predicate by construction (same arms, same escaping);
 * titleHeldBack JS shaping still runs on top exactly as before.
 * HARD ORDERING: the column, trigger and backfill
 * (prisma/sql/20270101_held_back_title_flag.sql) must be live and
 * verified before code carrying this filter deploys.
 */
export const HELD_BACK_TITLE_NOT = {
  // Genuine-industry rescue (RED 811 L3) preserved over the
  // flag: NOT(flagged AND NOT rescued) — a "QA Automation
  // Workshop" / "QA Sample Sale" title is not held by the
  // fixture arms, exactly as JS rescues it. The single NOT
  // key keeps every spread site safe (a sibling OR key would
  // overwrite a moderation OR at spread sites). The 26
  // rescue arms plus the 38 post-trigger arms are the only
  // title arms a public read still evaluates; the 499
  // trigger arms are the boolean.
  NOT: {
    OR: [{ heldBackByTitle: true }, ...POST_TRIGGER_HELD_ARMS],
    NOT: { OR: qaFixtureRescueArms() },
  },
}

/**
 * Cheap held-back title prefilter for the featured loader
 * (RED 811 M1, the RED 801 M2 status precedent applied to
 * titles): every arm here hides only rows JS judgement
 * also holds (titleHeldBack — pinned arm-by-arm in
 * lib/red811.test.ts), so it can never hide a JS-live
 * row; it exists only to keep fixture/test rows from
 * crowding a pool head. The full held-back list rode five
 * featured cold queries (~34KB of where JSON each) and
 * the cold fill ran ~30s, past a timeout into a 500
 * (blue 31s 500; staged 30.03s, production 28.66s).
 * Featured now carries these ~26 arms plus
 * CHEAP_NOT_CANCELLED_PREFILTER and judges fetched rows
 * in JS (featuredRowLive / filterPublicEventRows) with
 * the bounded refill every pool already had — composition
 * is the same bounded equivalence the status prefilter
 * established, with no held-back/fixture/school leak:
 * presentCard re-judges titleHeldBack and school
 * redaction on every card, sponsored included.
 */
const CHEAP_HELD_BACK_TITLE_ARMS = [
  ...['test ', 'test-', 'test:', 'qa test ', 'qa test-', 'qa test:',
    'qa rerun', 'qa fixture', 'qa lifecycle', 'qa mock', 'qa fake',
  ].map((prefix) => ({ title: { startsWith: escapeLikePattern(prefix), mode: 'insensitive' as const } })),
  { title: { equals: 'test', mode: 'insensitive' as const } },
  { title: { equals: 'qa test', mode: 'insensitive' as const } },
  ...['[test ', '[test]', '[test-', '[qa ', '[qa]', '[qa-',
    '[model pending', '[model unconfirmed', '[model-pending',
    'private event', 'test test',
  ].map((part) => ({ title: { contains: escapeLikePattern(part), mode: 'insensitive' as const } })),
  // Private-party boundary shape: JS holds \bprivate
  // party\b, so the cheap arms carry the boundary too
  // ("Private Partying" is JS-live and must pass).
  { title: { startsWith: escapeLikePattern('private party '), mode: 'insensitive' as const } },
  { title: { startsWith: escapeLikePattern('private party-'), mode: 'insensitive' as const } },
  { title: { equals: 'private party', mode: 'insensitive' as const } },
  { title: { contains: escapeLikePattern(' private party '), mode: 'insensitive' as const } },
]
export const CHEAP_HELD_BACK_TITLE_NOT = { NOT: { OR: CHEAP_HELD_BACK_TITLE_ARMS } }

/** The fields redactCommunityPublic judges by. Every public select that
 * carries venueAddress/latitude/longitude/description/imageUrl for an
 * event must carry these too, or the redaction silently cannot run. */
export const COMMUNITY_REDACTION_SELECT = {
  communityKey: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true,
} as const

/** Every field schoolContentTreatment judges (RED #790 H1): a
 * public select that shapes an event must carry all of these,
 * or a school sited only in the omitted field slips through. */
export const SCHOOL_JUDGEMENT_SELECT = {
  title: true, description: true, venueName: true, venueAddress: true, organiserName: true,
  ...COMMUNITY_REDACTION_SELECT,
} as const

const PUBLIC_EVENT_BASE = [
  { deletedAt: null },
  { OR: [{ approvalState: null }, { approvalState: 'APPROVED' }] },
  { hidden: false },
  { OR: [{ moderationStatus: null }, { moderationStatus: { notIn: ['review', 'hidden'] } }] },
]
export const PUBLIC_EVENT_AND = [
  ...PUBLIC_EVENT_BASE,
  HELD_BACK_TITLE_NOT,
]
/** Featured-loader public arms (RED 811 M1): the same
 * base judgement with the cheap title prefilter in place
 * of the full held-back list; JS judgement + refill on
 * fetched rows is the other half, exactly as the cheap
 * cancelled prefilter works. Every other surface keeps
 * PUBLIC_EVENT_AND. */
export const FEATURED_PUBLIC_EVENT_AND = [
  ...PUBLIC_EVENT_BASE,
  CHEAP_HELD_BACK_TITLE_NOT,
]

/**
 * The shared public-discovery judgement (RED #787 M1): the public
 * arms above, plus not-cancelled and not-a-duplicate-copy, in the
 * query; heldBackTitle (the private-gathering shaping predicate no
 * substring arm can express) applied to the rows in hand through
 * filterPublicEventRows / isPublicEventRow. Every discovery
 * surface — board, featured, home, newsletter, watch, sitemap,
 * stats, sponsored, outings, pins — judges by this one pair, so a
 * private party, a cancelled copy or a duplicate can never surface
 * on one door while another holds it back. Surfaces that must show
 * a cancelled row to its saver/owner do not use this; they use
 * savedRowTombstoned below.
 */
/**
 * Compound-cancelled SQL arm: generated in
 * lib/status-judgement from the same lists as the JS
 * judgement (RED 797 M-a) — one shared arm every
 * discovery/detail consumer spreads, never a per-site
 * exact-'CANCELLED' copy.
 */
export const PUBLIC_DISCOVERY_AND = [
  ...PUBLIC_EVENT_AND,
  NOT_CANCELLED_STATUS_WHERE,
  { duplicateOfId: null },
]

/** Fields isPublicEventRow judges by; selects feeding it carry these. */
export const PUBLIC_JUDGEMENT_SELECT = {
  title: true, deletedAt: true, approvalState: true, hidden: true,
  moderationStatus: true, status: true, duplicateOfId: true,
} as const

/**
 * Titles that name a gathering the public cannot turn up to (R-45):
 * invitation-only listings, self-described private parties and functions,
 * and the institutional class public search kept returning as if it were
 * a night out — a school graduation dinner filed under Music, a school
 * formal. This is a shaping predicate, not a query arm, on purpose: the
 * query layer only offers substring matching, and substrings cannot tell
 * "Unbirthday Party" from a birthday party, or a baby-shower expo from a
 * baby shower. The word boundaries here can. The set is deliberately
 * narrower than the PRIVATE definition the community submission rules
 * use: an ingested listing is public inventory until its title says the
 * room is closed, and ticketed hens/bucks packages, wedding expos and
 * plays called "The Birthday Party" are all public inventory — so those
 * phrases are NOT held back here, however private they are when a
 * neighbour submits them as a community listing. The one accepted cost,
 * stated plainly: a public act billed with a held-back phrase itself (a
 * band called "Private Party") is held back with the private listings —
 * a title cannot be told apart from its own billing.
 */
const PRIVATE_GATHERING_TITLE =
  /\b(invites?[-\s]only|invitation[-\s]only|by[-\s]invitation|private[-\s](party|parties|function|gathering|event)|graduation[-\s](dinner|ball)s?|school[-\s]formals?)\b/i

/**
 * Title normalisation before judgement (RED #788 M7): zero-width
 * characters stripped, underscores read as spaces, whitespace runs
 * collapsed — "Private\u200b  Party", "private_party" and
 * "invites\tonly" judge exactly as their plain spellings. The SQL
 * arms carry the separator variants a substring can express; this
 * normalisation is the JS half of the same rule.
 */
export function normaliseTitleForJudgement(title: string): string {
  return title
    // Fullwidth forms fold to ASCII (NFKC), accents strip
    // (NFKD + combining-mark removal): "Ｐｒｉｖａｔｅ" and
    // "Prívate Évènt" judge as their plain spellings (RED 791 M7).
    .normalize('NFKC')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(INVISIBLE_CHARS, '')
    // Quotes/brackets around a phrase and ./|/- style separators
    // are word separators for judgement: '"Private Event"',
    // "private.event", "private|event", "private/event".
    .replace(/["‘“”«»‹›]/g, ' ')
    .replace(/[-_\u2010-\u2015./|\\:;,()\[\]{}<>\"'‘’`~!?@#$%^&*+=]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Zero-width/soft-hyphen as a word separator ("Test\u200bGig",
 * "QA\u00adTest") is the other spelling of the same trick. */
function normaliseTitleSeparatorVariant(title: string): string {
  return normaliseTitleForJudgement(title.replace(INVISIBLE_CHARS, ' '))
}

/** True when the title names a private or institutional gathering (see above). */
export function heldBackTitle(title: string): boolean {
  return PRIVATE_GATHERING_TITLE.test(normaliseTitleForJudgement(title))
    || PRIVATE_GATHERING_TITLE.test(normaliseTitleSeparatorVariant(title))
}

const TICKET_HOSTS = ['ticketmaster.com', 'ticketmaster.com.au', 'ticketek.com.au', 'ticketek.co.nz', 'eventbrite.com', 'eventbrite.com.au', 'humanitix.com', 'moshtix.com.au', 'oztix.com.au', 'trybooking.com', 'stickytickets.com.au', 'universe.com', 'dice.fm']
// Seller subdomains that are the seller's own doors (RED 793 M9):
// an arbitrary subdomain of a seller domain can be a tenant/
// organiser space anyone can register, so only these labels earn
// the Get Tickets trust; anything else is More Info.
const TICKET_SUBDOMAINS = new Set(['www', 'events', 'event', 'organiser', 'organisers', 'organizer', 'organizers', 'tickets', 'ticket', 'checkout', 'secure', 'premier', 'my', 'account', 'boxoffice', 'link'])
function isTicketHost(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
    return TICKET_HOSTS.some((base) => host === base
      || (host.endsWith(`.${base}`) && TICKET_SUBDOMAINS.has(host.slice(0, host.length - base.length - 1))))
  } catch { return false }
}
function isUntrustedTicketSubdomain(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '')
    return TICKET_HOSTS.some((base) => host.endsWith(`.${base}`)
      && !TICKET_SUBDOMAINS.has(host.slice(0, host.length - base.length - 1)))
  } catch { return false }
}
const STREET_SUFFIX = '(?:st|street|rd|road|ave|avenue|pde|parade|dr|drive|way|cres|crescent|cl|close|lane|ln|tce|terrace|pl|place|blvd|boulevard|circuit|cct|hwy|highway|esplanade|esp|walk|row|square|sq)'
const STREET = new RegExp(
  '\\b(?:' +
  // 12A Smith Street / 1/12 Smith St / Lot 4 Smith Road
  '(?:(?:unit|shop|suite|level|apt|apartment|lot)\\s+[\\w-]+\\s*,?\\s*)?\\d{1,5}[a-zA-Z]?(?:\\s*[-/]\\s*\\d{1,5}[a-zA-Z]?)?\\s+[A-Za-z0-9][A-Za-z0-9.\'’\\-]*(?:\\s+[A-Za-z0-9.\'’\\-]+){0,5}\\s+' + STREET_SUFFIX +
  // PO Box 123 / P.O. Box 123
  '|p\\.?\\s?o\\.?\\s+box\\s+\\d+' +
  // corner of Smith Street and Jones Road / cnr Smith St & Jones Rd
  '|(?:corner|cnr)\\.?\\s+(?:of\\s+)?[A-Za-z0-9.\'’\\-]+(?:\\s+[A-Za-z0-9.\'’\\-]+){0,3}\\s+' + STREET_SUFFIX +
  '(?:\\s+(?:and|&|\\/)\\s+[A-Za-z0-9.\'’\\-]+(?:\\s+[A-Za-z0-9.\'’\\-]+){0,3}\\s+' + STREET_SUFFIX + ')?' +
  ')\\b\\.?', 'gi')
const PRIVATE = /\b(birthday party|bday party|invites?[- ]only|invitation[- ]only|by invitation|private (party|function|event|gathering)|wedding (reception|ceremony)|hens? (night|party)|bucks? (night|party)|baby shower|engagement party|family only|guests only)\b/i
const BANNED = /\b(crypto|bitcoin|forex|casino|betting tips|viagra|cialis|escort|onlyfans|payday loan|make money fast|work from home income|weight ?loss pills?|adult (content|services)|xxx)\b/i
const WEAPONS = /\b(guns?|firearms?|ammunition|ammo|vapes?|nicotine|prescription (drugs|meds))\s+(for sale|sale|available)\b/i

export const sectionByKey = (key: string | null | undefined) => COMMUNITY_SECTIONS.find((s) => s.key === key) ?? null
export const isSchoolSection = (key: string | null | undefined) => key === 'school-fundraisers'
export const isCommunityRecurrence = (value: string): value is CommunityRecurrence => COMMUNITY_RECURRENCE.some((r) => r.key === value)

/**
 * Holding art for a community listing, from the slotted set
 * (lib/placeholders). The old flat panels this used to point at are gone:
 * two sections (warehouse-sales, community-events) never had a panel and
 * 404'd. The section key resolves through the same alias table as
 * everything else — farmers-markets gets the markets scene, the dedicated
 * Local sections get their own folders, the rest their genre scene.
 */
export function placeholderSrc(category?: string | null, communityKey?: string | null): string {
  const section = sectionByKey(communityKey)
  if (section) return placeholderPath(section.key, 'hero', [...section.subTags])
  return placeholderPath(category, 'hero')
}

export function looksLikeStreetAddress(value: string | null | undefined): boolean {
  if (!value) return false
  STREET.lastIndex = 0
  return STREET.test(value)
}

export function stripStreetAddresses(text: string): string {
  STREET.lastIndex = 0
  return text.replace(STREET, 'nearby').replace(/\s{2,}/g, ' ').trim()
}


/**
 * School-sited by content (RED #789 H-B): the institution terms a
 * school shelf/flag can miss — Primary, College, Academy,
 * preschool, kindergarten/kindy and the "Riverside PS" spelling —
 * judged site-vs-mention so over-breadth does not strip a pub:
 *  - venue/address/organiser naming an institution is a site;
 *  - a title naming one (proper-noun Primary/PS, or any term
 *    with a fete/open-day/fundraiser shape) is a site;
 *  - a description MENTION alone ("fundraiser for the school",
 *    held at a named pub) is not a site when a non-school
 *    venue/address is present; "at <X> Primary School",
 *    "<X> College hall/grounds/oval" in copy is a site;
 *  - idioms are not sites: old-school (music), School of Rock/
 *    dance/art, Academy Awards, Primary Colours, college sport.
 * "School holidays" is a season, removed before judging.
 */
/**
 * Shared school lists (RED 797 H2/M-b/M-f): judgement, redaction
 * and the SQL/oracle term list are GENERATED from these named
 * lists, so a term cannot judge without a redaction arm or an
 * oracle term — the parity test in lib/red797.test.ts fails if
 * one ever does. The school/cancelled classes kept leaking by
 * list drift (redaction saint list ending at Joan while
 * judgement carried Aloysius/Scholastica); one list ends that.
 */
export const SCHOOL_SAINT_NAMES = [
  'mary', 'joseph', 'patrick', 'francis', 'anthony', 'paul', 'peter', 'john',
  'anne', 'therese', 'brigid', 'clare', 'cecilia', 'michael', 'gabriel',
  'nicholas', 'thomas', 'james', 'andrew', 'matthew', 'mark', 'luke',
  'stephen', 'lawrence', 'vincent', 'dominic', 'ignatius', 'monica',
  'augustine', 'benedict', 'ursula', 'agnes', 'lucy', 'catherine',
  'elizabeth', 'margaret', 'helen', 'rose', 'rita', 'bernadette', 'joan',
  'aloysius', 'scholastica', 'bede', 'columba', 'kevin', 'mackillop',
  'george', 'xavier',
] as const
/** Bare institution names: no saint prefix, no suffix needed. */
export const SCHOOL_BARE_INSTITUTIONS = [
  'holy cross', 'holy family', 'sacred heart', 'good shepherd',
  'stella maris', 'corpus christi', 'monte sant angelo',
  'all saints', 'mary mackillop', 'trinity', 'loreto',
  // Bare Queen of Peace (RED 802 M1): the institution head
  // without its Our Lady prefix judges/generalises exactly
  // as the full form — "Queen of Peace Tigers U12" is a
  // school team, "Queen of Peace Church" stays a place by
  // the idiom below.
  'queen of peace',
  // Bare Help of Christians / Star of the Sea and their
  // Mary- forms (RED 803 M1): the same institution heads
  // without the Our Lady prefix judge/generalise exactly
  // as the full forms — "Help of Christians Tigers U12",
  // "Star of the Sea Fete", "Mary Help of Christians
  // Tigers" are school forms; "Help of Christians Church"
  // stays a public place by the idiom below. Generated
  // into judgement, idiom, redaction, joined-split and
  // the oracle term list from this one list.
  'help of christians', 'star of the sea',
  'mary help of christians', 'mary star of the sea',
  // Bare Mary Queen of Peace (RED 804 L2): the Mary- form
  // of Queen of Peace judges/generalises exactly as
  // Queen of Peace / Mary Help / Mary Star — "Mary Queen
  // of Peace Tigers U12" is a school team, "Mary Queen of
  // Peace Church" stays a public place by the idiom.
  'mary queen of peace',
  // St-prefixed Mary heads (RED 805 L2): "St Mary Queen of
  // Peace Tigers U12" and the Help/Star analogues judge,
  // treat and generalise exactly as the Mary forms — the
  // whole head is consumed before the team/place word, so
  // the idiom cannot eat "Mary Queen of Peace Tigers" as a
  // place and leave the raw organiser behind. Church forms
  // stay public places by the idiom. Generated into
  // judgement, idiom, redaction, joined-split and the
  // oracle term list from this one list.
  'st mary queen of peace', 'st mary help of christians',
  'st mary star of the sea', 'saint mary queen of peace',
  'saint mary help of christians', 'saint mary star of the sea',
] as const
/** Place nouns that make a saint/bare name a public venue. */
export const SCHOOL_PLACE_NOUNS = [
  'tavern', 'hotel', 'winery', 'vineyard', 'place', 'estate',
  'restaurant', 'cafe', 'bar', 'brewery', 'gallery', 'museum',
  'theatre', 'theater', 'cathedral', 'church', 'parish', 'club',
  'leagues', 'hall', 'town hall', 'community hall', 'cinema',
  'coffee', 'music', 'records', 'bakery',
  // RED 798 L1: a saint-named hospital/bank is a public place,
  // not a school site ("St Vincent's Hospital").
  'hospital', 'bank', 'medical centre', 'medical center',
] as const
/** Sport team names (RED 798 L1): "St George Illawarra Dragons"
 * is a club, not a school — judged/redacted as a place. */
export const SCHOOL_TEAM_NAMES = [
  'dragons', 'tigers', 'eagles', 'roosters', 'rabbitohs',
  'bulldogs', 'panthers', 'sharks', 'knights', 'raiders',
  'broncos', 'cowboys', 'titans', 'warriors', 'dolphins',
  'swans', 'giants', 'magpies', 'bombers', 'blues', 'dockers',
  'suns', 'lions', 'demons', 'kangaroos', 'hawks', 'cats',
  'crows', 'power', 'dockers', 'storm', 'rebels', 'reds',
  'waratahs', 'brumbies', 'force',
] as const
export const SCHOOL_STREET_SUFFIXES = [
  'street', 'st', 'road', 'rd', 'avenue', 'ave', 'parade', 'pde',
  'lane', 'ln', 'drive', 'dr', 'crescent', 'cres', 'close', 'cl',
  'terrace', 'tce', 'square', 'sq', 'walk', 'row', 'esplanade',
  'esp', 'boulevard', 'blvd', 'circuit', 'cct', 'highway', 'hwy',
  'way', 'place', 'pl',
] as const
export const SCHOOL_SPORT_WORDS = [
  'football', 'soccer', 'netball', 'cricket', 'tennis', 'rugby',
  'league', 'athletics', 'union', 'hockey', 'basketball',
] as const
/** Title event shapes: institution + shape in a title is a site. */
export const SCHOOL_EVENT_SHAPES = [
  'fete', 'open day', 'fundraiser', 'fundraising', 'disco', 'market',
  'trivia', 'concert', 'working bee', 'sausage sizzle', 'assembly',
  'graduation', 'formal', 'reunion', 'fair', 'carols', 'mufti',
  'book week', 'sports day', 'carnival', 'gala', 'dinner', 'ball',
  'picnic', 'bbq', 'morning tea', 'art show', 'bingo', 'raffle',
  'auction', 'christmas party', 'party', 'quiz night', 'movie night',
] as const
/** Institution suffix terms (single words / phrases). */
export const SCHOOL_SUFFIX_TERMS = [
  'school', 'primary', 'college', 'academy', 'preschool',
  'kindergarten', 'kinder', 'kindy', 'childcare', 'daycare',
  'oshc', 'oosh', 'basc', 'elc', 'montessori', 'grammar',
  'secondary', 'infants', 'steiner', 'waldorf',
] as const

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Alternation, longest first so phrases win over their words. */
const alt = (values: readonly string[], sep = String.raw`\s+`) =>
  `(?:${[...values].sort((a, b) => b.length - a.length).map((v) => escapeRe(v).replace(/ /g, sep).replace(/mackillop/g, String.raw`mac\s?killop`)).join('|')})`
const SAINT_ALT = alt(SCHOOL_SAINT_NAMES)
const BARE_ALT = alt(SCHOOL_BARE_INSTITUTIONS)
const TEAM_ALT = alt(SCHOOL_TEAM_NAMES)
const PLACE_ALT = alt([...SCHOOL_PLACE_NOUNS, ...SCHOOL_STREET_SUFFIXES, ...SCHOOL_SPORT_WORDS, ...SCHOOL_TEAM_NAMES])
/**
 * Place lookahead checked BEFORE the possessive is consumed
 * (RED 797 M-f): "St Joseph's Winery" / "St Francis' Winery" /
 * normalised "st patrick s cathedral" must not judge or redact
 * by backtracking past the possessive.
 */
const NOT_PLACE_AFTER = String.raw`(?!(?:\s+s|s|['’]s|['’])?\s+${PLACE_ALT}\b)(?!(?:\s+s|s)?\s+day\s+(?:festival|parade)\b)`
/**
 * The Our Lady institution head, ONE grammar (RED 802 M1)
 * shared by judgement (SCHOOL_NAME, INSTITUTION_HEAD), the
 * place idiom and redaction/generalisation, parameterised
 * by separator so the spaced and hyphen/underscore forms
 * cannot drift. Covers the common multiword Australian
 * school names the old of-X + <=2-words pattern missed:
 * Our Lady Help of Christians, Our Lady Star of the Sea,
 * Our Lady Queen of Peace, Our Lady of the Sacred Heart
 * (of + 3 words), beside of-X and bare 1-2 word forms.
 * The named help/star/queen alternatives precede the
 * generic word run so the head consumes the whole name
 * before a team/place word is judged.
 */
const HEAD_WORD = String.raw`[\w'’-]+`
const ourLadyHead = (sep: string, word: string = HEAD_WORD) => String.raw`our${sep}lady(?:${sep}(?:mary${sep}(?:queen${sep}of${sep}peace|help${sep}of${sep}christians|star${sep}of${sep}the${sep}sea)|queen${sep}of${sep}peace|help${sep}of${sep}${word}(?:${sep}${word})?|star${sep}of${sep}the${sep}${word}(?:${sep}${word})?|of${sep}${word}(?:${sep}${word}){0,2}|${word}(?:${sep}${word})?))?`
const OUR_LADY_HEAD = ourLadyHead(String.raw`\s+`)

const SCHOOL_IDIOM = new RegExp(String.raw`\b((?:${BARE_ALT}|(?:st|saint)\s+mary\s+mac\s?killop|(?:st|saint)\s+${SAINT_ALT})(?:\s+s|s)?\s+${PLACE_ALT}|${OUR_LADY_HEAD}\s+${PLACE_ALT}|before (?:and )?after (?:band|music|records|label)|(?:basc|oosh|oshc) (?:records|music|label|band)|(?:academy|college) of (?:fine arts|arts|music|drama|dance)|(?:childcare|child care|daycare|day care) (?:union|records|music|label)|old[ -]school|school of (rock|dance|art|music|driving|yoga|life)|academy awards?|primary (colours?|colors?|care|school musical)|high school musical|high (street|road|tea|st)|college (football|sport|basketball|street|road|avenue)|junior (football|soccer|rugby|league|club|sport|sports|athletics|tennis|cricket|hockey|netball)|kindergarten cop|kinder surprise|senior citizens(?: club| hall| centre| center)?|middle eastern|infants (?:clothing|wear|shop|store|boutique)|(?:st|saint)\s+${SAINT_ALT}(?:\s+[\w'’-]+)?\s+${TEAM_ALT}|st marys(?=\s*(?:$|[,.;:!?)]))|(?:st|saint) marys? leagues(?: club)?|(?:st|saint) george leagues(?: club)?|(?:st|saint)\s+${SAINT_ALT}(?:\s+s|s)?\s+day\s+(?:festival|parade)|school[- ]holidays?|(?:academy|montessori|elc|college|primary|grammar|junior|high|secondary|kindergarten|preschool) (?:cinema|cafe|coffee|music|records|theatre|theater|restaurant|bar|hotel|gallery|museum|brewery|bakery))\b`, 'gi')
const SCHOOL_SUFFIX = String.raw`(?:primary\s*school|primaryschool|high\s*school|highschool|secondary(?:\s+(?:school|college))?|grammar(?:\s+school)?|junior(?:\s+school)?|middle\s*school|senior\s*school|infants\s*school|schools?|primary|high|college|academy|preschools?|pre\s*schools?|kindergartens?|kinder|kindy|child\s*care|childcare|day\s*care|daycare|oshc|o\s+s\s+h\s+c|oosh|o\s+o\s+s\s+h|basc|b\s+a\s+s\s+c|out\s+of\s+school\s+hours(?:\s+care)?|early\s+learning(?:\s+(?:centre|center))?|vacation\s+care|outside\s+school\s+hours(?:\s+care)?|before\s+(?:and\s+)?after(?:\s+school)?(?:\s+care)?|before\s+school\s+care|after\s+school\s+care|elc|e\s+l\s+c|montessori|steiner|waldorf|[kp]\s?12|infants|middle|senior|p\s*s|h\s*s)`
const SCHOOL_TERM = new RegExp(String.raw`\b(?:schools?|primary\s*school|primaryschool|high\s*school|highschool|secondary\s+(?:school|college)|grammar\s+school|junior\s+school|middle\s*school|senior\s*school|infants\s*school|college|academy|preschools?|pre\s*schools?|kindergartens?|kinder|kindy|child\s*care|childcare|day\s*care|daycare|oshc|o\s+s\s+h\s+c|oosh|o\s+o\s+s\s+h|basc|b\s+a\s+s\s+c|out\s+of\s+school\s+hours(?:\s+care)?|early\s+learning(?:\s+(?:centre|center))?|vacation\s+care|outside\s+school\s+hours(?:\s+care)?|before\s+(?:and\s+)?after(?:\s+school)?(?:\s+care)?|before\s+school\s+care|after\s+school\s+care|elc|e\s+l\s+c|montessori|steiner|waldorf|[kp]\s?12)\b`, 'i')
// A named institution in any casing/spelling (RED 791 H-A):
// "RiversidePrimarySchool", "Riverside P S", "Riverside P.S",
// "Riverside H.S", "Riverside High", "Riverside Secondary",
// "Riverside Grammar", "Riverside Junior", "Sunshine Childcare",
// "Little Seeds Daycare", "Riverside OSHC", "Riverside Steiner",
// "Riverside K-12" — the name word before the suffix separates
// a site from a bare adjective.
const SCHOOL_PROPER = new RegExp(String.raw`\b(?!(?:the|a|an|our|your|local|new|old|primary|high|secondary|grammar|junior|middle|senior|infants)\b)[\w'’.-]+(?:\s+[\w'’.-]+){0,3}\s+(?:primary|high|secondary|grammar|junior|infants|middle|senior|ps|p\s+s|hs|h\s+s|elc|e\s+l\s+c|kinder|kindergarten|preschool|pre\s*school|college|academy|primaryschool|childcare|child\s+care|daycare|day\s+care|vacation\s+care|outside\s+school\s+hours(?:\s+care)?|before\s+(?:and\s+)?after(?:\s+school)?(?:\s+care)?|before\s+school\s+care|after\s+school\s+care|oshc|o\s+s\s+h\s+c|oosh|o\s+o\s+s\s+h|basc|b\s+a\s+s\s+c|out\s+of\s+school\s+hours(?:\s+care)?|montessori|steiner|waldorf|[kp]\s?12)\b`, 'i')
const SCHOOL_NAME = new RegExp(String.raw`\b(?:${OUR_LADY_HEAD}${NOT_PLACE_AFTER}|${BARE_ALT}${NOT_PLACE_AFTER}(?:\s+s|s)?|(?:st|saint)\s+mary\s+mac\s?killop${NOT_PLACE_AFTER}|(?:st|saint)\s+${SAINT_ALT}${NOT_PLACE_AFTER}(?:\s+s|s)?)\b`, 'i')
const SCHOOL_PC = /\b(?:p\s*&\s*c|p\s+and\s+c|p\s+c|pand\s*c|parents\s*(?:&|and)?\s*citizens)\b/i
const SCHOOL_SITE_COPY = new RegExp(String.raw`\b(?:at|held at|hosted at|located at|venue:?|in the|inside)\s+(?:the\s+)?[^.,;]{0,60}?\b(?:${SCHOOL_SUFFIX}|${BARE_ALT}|(?:st|saint)\s+${SAINT_ALT})\b|\b${SCHOOL_SUFFIX}(?:\s+\w+){0,2}\s+(?:hall|grounds?|oval|gym|assembly|quadrangle|campus|library|classrooms?)\b`, 'i')
const SCHOOL_EVENT_SHAPE = new RegExp(String.raw`\b(?:${alt(SCHOOL_EVENT_SHAPES)}|fundrais\w*)\b`, 'i')

/** Words a zero-width joiner may hide inside (RED 797 H2):
 * generated from the shared lists, saint names included, so
 * "St Jo\u200bseph" joins exactly as "Prim\u200bary" does. */
const ZERO_WIDTH_JOIN_TERMS = new Set<string>([
  ...SCHOOL_SAINT_NAMES,
  ...SCHOOL_BARE_INSTITUTIONS.flatMap((phrase) => phrase.split(' ')),
  ...SCHOOL_SUFFIX_TERMS,
  'primaryschool', 'highschool', 'secondary', 'grammar', 'infants',
  'saint', 'lady', 'queen', 'peace', 'mackillop', 'killop',
])
function joinZeroWidth(value: string): string {
  return value
    .replace(/([A-Za-z])[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u034f\u115f\u1160\u17b4\u17b5\u180e\u2028\u2029\u3164\ufe00-\ufe0f\uffa0]+(?=[A-Za-z])/gu, (m, a: string, offset: number, whole: string) => {
      const leftWord = (whole.slice(0, offset + 1).match(/[A-Za-z]+$/)?.[0] ?? '')
      const rightWord = (whole.slice(offset + m.length).match(/^[A-Za-z]+/)?.[0] ?? '')
      const joined = `${leftWord}${rightWord}`.toLowerCase()
      return leftWord.length === 1 || rightWord.length === 1 || ZERO_WIDTH_JOIN_TERMS.has(joined) ? a : `${a} `
    })
    .replace(INVISIBLE_CHARS, ' ')
}

// Cheap token gate (RED 797 M-b perf): most public rows carry
// no school token at all; the generated judgement/redaction
// regexes only run when one is present, so board shaping over
// thousands of description candidates stays fast.
const SCHOOL_FAST = /(?:(?<![a-z])(?:st|saint|saints|holy|sacred|trinity|loreto|stella|corpus|monte|shepherd|mackillop|lady|queen|school|college|academy|primary|secondary|grammar|infants|preschool|kindergarten|kinder|kindy|childcare|daycare|oshc|oosh|basc|elc|montessori|steiner|waldorf|pandc|before|after|vacation|middle|senior|junior|high|ps|hs)(?![a-z])|p\s*&\s*c|p\s+and\s+c|child[\s-]?care|day[\s-]?care|early\s+learning|parents\s*(?:&|and)?\s*citizens|help\s+of\s+christians|star\s+of\s+the\s+sea|mary\s+(?:help|star)\b|primaryschool|highschool|St[A-Z]|HolyCross|HolyFamily|SacredHeart|GoodShepherd|StellaMaris|CorpusChristi|MonteSantAngelo|AllSaints|MaryMacKillop|OurLady|[kp]-?12|o[.\s]s[.\s]h[.\s]c|e[.\s]l[.\s]c|b[.\s]a[.\s]s[.\s]c|p[.\s]s\b|h[.\s]s\b|[a-z]{5,}ps\b|[a-z]{5,}hs\b)/i

// Description gate is narrower: site-copy/P&C/term paths need
// a school token, not the bare before/after/high/ps words that
// appear in most live-music copy and forced full judgement
// over every long description in board shaping.
const SCHOOL_FAST_DESC = /(?:(?<![a-z])(?:st|saint|saints|holy|sacred|trinity|loreto|stella|corpus|monte|shepherd|mackillop|lady|queen|school|college|academy|primary|secondary|grammar|infants|preschool|kindergarten|kinder|kindy|childcare|daycare|oshc|oosh|basc|elc|montessori|steiner|waldorf|pandc|vacation|care|learning|citizens)(?![a-z])|p\s*&\s*c|p\s+and\s+c|child[\s-]?care|day[\s-]?care|help\s+of\s+christians|star\s+of\s+the\s+sea|mary\s+(?:help|star)\b|primaryschool|highschool|St[A-Z]|HolyCross|HolyFamily|SacredHeart|GoodShepherd|StellaMaris|CorpusChristi|MonteSantAngelo|AllSaints|MaryMacKillop|OurLady|[kp]-?12|o[.\s]s[.\s]h[.\s]c|e[.\s]l[.\s]c)/i

/** Shared institution-join normaliser (RED 798 M2, extended
 * RED 799 L1): judgement and redaction split the SAME joined
 * spellings — upper-camel (StJoseph, HolyCross), lower-camel
 * (stJoseph, holyCross), all-caps/all-lower concatenated
 * (STJOSEPH, holycross), MIXED-case concatenated
 * (hOlYcRoSs, sAcReDhEaRt, OuRlAdY), apostrophe joins
 * (Monte Sant'Angelo, MonteSant'Angelo) and institution
 * joined to the next word (StJosephFete, HolyCrossFete,
 * holycrossfete) — generated from the shared lists, so a
 * form cannot judge without redacting or redact without
 * judging. Only known institution joins split; a remainder
 * word splits off only when it is capitalised or a known
 * event-shape/suffix word, so ordinary camel names and
 * words like "holycrossing" are untouched. */
const JOINED_INSTITUTIONS = new Map<string, string>(
  [...SCHOOL_BARE_INSTITUTIONS, 'our lady']
    .filter((phrase) => phrase.includes(' '))
    .map((phrase) => [phrase.replace(/ /g, ''), phrase.split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')]),
)
const JOINED_INSTITUTION_RE = new RegExp(
  String.raw`\b(${[...JOINED_INSTITUTIONS.keys()].sort((a, b) => b.length - a.length).join('|')})([A-Za-z][A-Za-z0-9]*)?\b`, 'gi')
const JOIN_REMAINDER_WORDS = new Set<string>([
  ...SCHOOL_EVENT_SHAPES.flatMap((shape) => shape.split(' ')),
  ...SCHOOL_SUFFIX_TERMS, 'campus', 'hall', 'grounds', 'oval', 'gym',
  // Team names (RED 800 M1): a joined institution+team
  // (holycrosstigers, stjosephtigers) splits exactly as the
  // spaced form judges/generalises.
  ...SCHOOL_TEAM_NAMES,
])
const capitaliseWord = (w: string) => w[0].toUpperCase() + w.slice(1).toLowerCase()
/** Joined team remainder (RED 801 M1, extended RED 802 L4):
 * holycrosstigersu12 / trinitydragonsu12 / stjosephtigersu12
 * split exactly as the spaced "Tigers U12" judges; an
 * age-grade joined to an ensemble noun
 * (trinitytigersu12band, holycrosstigersunder12band) splits
 * to "Tigers U12 Band" so the age-grade still wins over the
 * ensemble exemption, and a college/school suffix joined
 * before the team (stmarymackillopcollegetigers) splits to
 * "College Tigers" exactly as the spaced form judges. */
const JOINED_ENSEMBLE_WORDS: Record<string, string> = {
  band: 'Band', theatrecompany: 'Theatre Company',
  theatercompany: 'Theater Company', tributeband: 'Tribute Band',
  tributeshow: 'Tribute Show', theatre: 'Theatre', theater: 'Theater',
  company: 'Company', collective: 'Collective', choir: 'Choir',
  orchestra: 'Orchestra', ensemble: 'Ensemble', society: 'Society',
  records: 'Records', label: 'Label',
}
const JOINED_AGE = String.raw`(?:under|u)\d{1,2}(?:s|[a-z])?`
const JOINED_ENSEMBLE = Object.keys(JOINED_ENSEMBLE_WORDS).sort((a, b) => b.length - a.length).join('|')
const JOINED_TEAM = [...new Set(SCHOOL_TEAM_NAMES)].sort((a, b) => b.length - a.length).join('|')
// Joined tails are a token loop, not a fixed shape (RED 805
// L1): ensemble, age-grade (division letter included:
// u12a), div/division number and — only after an age-grade —
// a trailing word/year may repeat in any order, so
// tigersbandchoiru12, tigersu12u14, tigersbandu12choiru14,
// tigersu12live2026 and tigersu12div1 all split to the
// spaced shapes, which judge because an age-grade anywhere
// wins. A trailing word rides only after an age-grade, so a
// team name that is merely the prefix of a longer word
// (tigershark) never splits, and an ensemble with no
// age-grade (tigersband, tigersbandlive) stays the public
// ensemble whole. TEAM_AGE_TAIL is the loose anchor the Our
// Lady generic joined form matches against; the parser
// below is the judge of whether the remainder really splits.
const TEAM_AGE_TAIL = String.raw`(?:(?:${JOINED_ENSEMBLE}|${JOINED_AGE}|div(?:ision)?\d{1,2}|[a-z]{2,}\d{0,4})*)?`
const JOINED_SUFFIXES = ['primaryschool', 'highschool', 'college', 'primary', 'school', 'academy', 'grammar', 'secondary', 'high']
const JOINED_TEAMS = [...new Set(SCHOOL_TEAM_NAMES)].sort((a, b) => b.length - a.length)
const JOINED_ENSEMBLES = Object.keys(JOINED_ENSEMBLE_WORDS).sort((a, b) => b.length - a.length)
function splitTeamAgeRemainder(remainder: string): string | null {
  let rest = remainder.toLowerCase()
  const parts: string[] = []
  const suffix = JOINED_SUFFIXES.find((candidate) =>
    rest.startsWith(candidate) && JOINED_TEAMS.some((team) => rest.startsWith(team, candidate.length)))
  if (suffix) {
    parts.push(suffix === 'primaryschool' ? 'Primary School'
      : suffix === 'highschool' ? 'High School' : capitaliseWord(suffix))
    rest = rest.slice(suffix.length)
  }
  const team = JOINED_TEAMS.find((candidate) => rest.startsWith(candidate))
  if (!team) return null
  parts.push(capitaliseWord(team))
  rest = rest.slice(team.length)
  let seenAge = false
  while (rest) {
    const ensemble = JOINED_ENSEMBLES.find((candidate) => rest.startsWith(candidate))
    if (ensemble) {
      parts.push(JOINED_ENSEMBLE_WORDS[ensemble])
      rest = rest.slice(ensemble.length)
      continue
    }
    const age = rest.match(/^(under|u)(\d{1,2})(s|[a-z]{1,4}\d?)?/)
    // School ages only (RED 808 L4): u40/under40/u99 joined
    // forms are adult grades and never split into a school
    // team; the whole organiser stays public.
    if (age && Number(age[2]) >= 5 && Number(age[2]) <= 18) {
      // Division letters (u12a, u12ab — RED 808 L1) are
      // consumed only when what follows them can continue
      // the tail — the end, an ensemble, another age-grade,
      // a div token or a known trailing event word — so
      // u12live reads U12 Live and u12band reads U12 Band,
      // never U12l Ive / U12b And. The longest letter tail
      // that continues wins (u12ab at the end is U12AB).
      const continuesAfter = (consumed: number) => {
        const after = rest.slice(consumed)
        return !after
          || JOINED_ENSEMBLES.some((candidate) => after.startsWith(candidate))
          || /^(?:under|u)\d{1,2}/.test(after)
          || /^div(?:ision)?\d/.test(after)
          || /^(?:live|presents|night|gala|concert|show|party|festival|tour)\d*$/.test(after)
      }
      let tail = age[3] ?? ''
      // Four-letter division tails (RED 811 L5) must not
      // eat an ensemble/trailing word: u12band reads
      // U12 Band and u12live reads U12 Live, never
      // U12BAND/U12LIVE division letters.
      if (tail && tail !== 's'
        && new RegExp(`^(?:${JOINED_ENSEMBLE}|live|presents|night|gala|concert|show|party|festival|tour)`)
          .test(rest.slice(age[1].length + age[2].length))) tail = ''
      if (tail && tail !== 's') {
        // Longest continuing tail wins (RED 809 L3):
        // u12abc / u12a1 at the end keep their full tail,
        // u12live still reads U12 Live.
        const base = age[1].length + age[2].length
        // A div/year/grade token after the age-grade is
        // its own token, never division letters
        // (u12div1 reads U12 Div 1, not U12DIV1).
        if (/^(?:div(?:ision)?|year|grade|yr)\d/.test(tail)) tail = ''
        while (tail && !continuesAfter(base + tail.length)) tail = tail.slice(0, -1)
      }
      const label = age[1] === 'under' ? `Under ${age[2]}` : `U${age[2]}`
      parts.push(tail === 's' ? `${label}s` : tail ? `${label}${tail.toUpperCase()}` : label)
      rest = rest.slice(age[1].length + age[2].length + tail.length)
      seenAge = true
      continue
    }
    const div = rest.match(/^div(ision)?(\d{1,2})([a-z]{1,3})?/)
    if (div) {
      // Division letter joined (RED 808 L1): division1a /
      // div1a split as "Division 1A" / "Div 1A" when the
      // letter ends or continues the tail; div1live keeps
      // its letter for the trailing word instead.
      let letter = div[3] ?? ''
      // Division letters joined (RED 809 L3): division1ab
      // splits as "Division 1AB"; shorten until the tail
      // continues, so div1live keeps its letter.
      while (letter) {
        const after = rest.slice((div[1] ? 8 : 3) + div[2].length + letter.length)
        const continues = !after
          || JOINED_ENSEMBLES.some((candidate) => after.startsWith(candidate))
          || /^(?:under|u)\d{1,2}/.test(after)
          || /^div(?:ision)?\d/.test(after)
        if (continues) break
        letter = letter.slice(0, -1)
      }
      parts.push(`${div[1] ? 'Division' : 'Div'} ${div[2]}${letter.toUpperCase()}`)
      rest = rest.slice(div[1] ? 8 : 3).slice(div[2].length + letter.length)
      continue
    }
    // Bare age-grade joined (RED 808 L1): band12a / 12ab
    // split as "12A" / "12AB" exactly as the spaced forms
    // judge. 10s is the decade, never an age plural.
    const bare = rest.match(/^(1[0-8]|[5-9])(s|[a-z]{1,4}\d?)/)
    // Bare number + ensemble (12band) reads "12 Band",
    // never division letters "12BAND" (RED 811 L5).
    if (bare && bare[2] !== 's'
      && JOINED_ENSEMBLES.some((candidate) => rest.startsWith(candidate, bare[1].length))) {
      parts.push(bare[1])
      rest = rest.slice(bare[1].length)
      seenAge = true
      continue
    }
    if (bare && !(bare[1] === '10' && bare[2] === 's')) {
      const after = rest.slice(bare[0].length)
      const continues = !after
        || JOINED_ENSEMBLES.some((candidate) => after.startsWith(candidate))
        || /^(?:under|u)\d{1,2}/.test(after)
        || /^div(?:ision)?\d/.test(after)
        || /^(?:live|presents|night|gala|concert|show|party|festival|tour)\d*$/.test(after)
      if (continues) {
        parts.push(`${bare[1]}${bare[2] === 's' ? 's' : bare[2].toUpperCase()}`)
        rest = after
        seenAge = true
        continue
      }
    }
    // School-year joined (RED 809 L3): bandyear7 /
    // tigersgrade7 split as "Year 7" / "Grade 7", an
    // age-grade signal in its own right.
    const schoolYear = rest.match(/^(year|grade|yr)([0-9]|1[0-2])([a-z])?(?![0-9])/)
    if (schoolYear) {
      parts.push(`${capitaliseWord(schoolYear[1])} ${schoolYear[2]}${(schoolYear[3] ?? '').toUpperCase()}`)
      rest = rest.slice(schoolYear[0].length)
      seenAge = true
      continue
    }
    if (seenAge) {
      const trailing = rest.match(/^[a-z]{2,}\d{0,4}/)
      if (trailing) {
        parts.push(capitaliseWord(trailing[0]))
        rest = rest.slice(trailing[0].length)
        continue
      }
      const year = rest.match(/^\d{4}/)
      if (year) {
        parts.push(year[0])
        rest = rest.slice(year[0].length)
        continue
      }
    }
    return null
  }
  return parts.join(' ')
}
export function splitInstitutionJoins(text: string): string {
  return text
    // Multiword Our Lady joined forms (RED 801 M1, extended
    // RED 802 M1/L4): ourladyoflourdestigersu12,
    // ourladyqueenofpeacetigers,
    // ourladyhelpofchristianstigersu12,
    // ourladystaroftheseatigers. The team remainder (team +
    // optional college suffix / age-grade / ensemble noun,
    // splitTeamAgeRemainder) anchors the token end, so the
    // name word cannot greedily eat the team name.
    .replace(/\bourlady(maryqueenofpeace|maryhelpofchristians|marystarofthesea|queenofpeace|helpofchristians|starofthesea)([a-z][a-z0-9]*)?\b/gi,
      (m, joined: string, rest?: string) => {
        const heads: Record<string, string> = {
          maryqueenofpeace: 'Our Lady Mary Queen of Peace',
          maryhelpofchristians: 'Our Lady Mary Help of Christians',
          marystarofthesea: 'Our Lady Mary Star of the Sea',
          queenofpeace: 'Our Lady Queen of Peace',
          helpofchristians: 'Our Lady Help of Christians',
          starofthesea: 'Our Lady Star of the Sea',
        }
        const head = heads[joined.toLowerCase()]
        if (!rest) return head
        const split = splitTeamAgeRemainder(rest)
        return split ? `${head} ${split}` : m
      })
    .replace(new RegExp(String.raw`\bourlady(helpof|starofthe|of)([a-z]+?)((?:primaryschool|highschool|college|primary|school|academy|grammar|secondary|high)?(?:${JOINED_TEAM})${TEAM_AGE_TAIL.replace(/\((?!\?)/g, '(?:')})\b`, 'gi'),
      (m, kind: string, nameWord: string, rest: string) => {
        const split = splitTeamAgeRemainder(rest)
        if (!split) return m
        const head = kind.toLowerCase() === 'helpof' ? `Our Lady Help of ${capitaliseWord(nameWord)}`
          : kind.toLowerCase() === 'starofthe' ? `Our Lady Star of the ${capitaliseWord(nameWord)}`
            : `Our Lady Of ${capitaliseWord(nameWord)}`
        return `${head} ${split}`
      })
    .replace(/\bourladyof([a-z]+)\b/gi, (_m, ofWord: string) => `Our Lady Of ${capitaliseWord(ofWord)}`)
    .replace(/\b(st|saint)marymac\s?killop([a-z][a-z0-9]*)?\b/gi, (m, prefix: string, rest?: string) => {
      const head = `${capitaliseWord(prefix)} Mary MacKillop`
      if (!rest) return head
      const split = splitTeamAgeRemainder(rest)
      if (split) return `${head} ${split}`
      if (/^[A-Z]/.test(rest) || JOIN_REMAINDER_WORDS.has(rest.toLowerCase())) return `${head} ${capitaliseWord(rest)}`
      return m
    })
    // Apostrophe join inside a bare institution word, with or
    // without a joined prefix (MonteSant'Angelo).
    .replace(/Monte\s*Sant['’]Angelo/gi, 'Monte Sant Angelo')
    .replace(/Sant['’]Angelo/gi, 'Sant Angelo')
    // Saint joins in any casing, optionally joined to the
    // next word: stJoseph / StJoseph / STJOSEPH / StJosephFete.
    .replace(/\b(st|saint)([A-Za-z][A-Za-z0-9]*)\b/gi, (m, prefix: string, rest: string) => {
      const lower = rest.toLowerCase()
      const name = [...SCHOOL_SAINT_NAMES]
        .sort((a, b) => b.length - a.length)
        .find((candidate) => lower.startsWith(candidate))
      if (!name) return m
      const remainder = rest.slice(name.length)
      const head = `${capitaliseWord(prefix)} ${capitaliseWord(name)}`
      if (!remainder) return head
      const teamAge = splitTeamAgeRemainder(remainder)
      if (teamAge) return `${head} ${teamAge}`
      if (/^[A-Z]/.test(remainder) || JOIN_REMAINDER_WORDS.has(remainder.toLowerCase())) {
        return `${head} ${capitaliseWord(remainder)}`
      }
      return m
    })
    // Single-word bare institution joined to a team name
    // (trinitydragons, loretohawks — RED 800 M1 parity;
    // trinitytigersu12band / trinitycollegetigers — RED 802
    // L4, via the shared remainder splitter).
    .replace(new RegExp(String.raw`\b(${SCHOOL_BARE_INSTITUTIONS.filter((b) => !b.includes(' ')).join('|')})([a-z][a-z0-9]*)\b`, 'gi'),
      (m, institution: string, rest: string) => {
        const split = splitTeamAgeRemainder(rest)
        return split ? `${capitaliseWord(institution)} ${split}` : m
      })
    // Bare institution / our-lady joins in any casing,
    // optionally joined to the next word.
    .replace(JOINED_INSTITUTION_RE, (m, joined: string, remainder?: string) => {
      const spaced = JOINED_INSTITUTIONS.get(joined.toLowerCase())
      if (!spaced) return m
      if (!remainder) return spaced
      const teamAge = splitTeamAgeRemainder(remainder)
      if (teamAge) return `${spaced} ${teamAge}`
      if (/^[A-Z]/.test(remainder) || JOIN_REMAINDER_WORDS.has(remainder.toLowerCase())) {
        return `${spaced} ${capitaliseWord(remainder)}`
      }
      return m
    })
}

function schoolText(value: string | null | undefined): string {
  // Zero-width joins and camel/concatenated spellings split
  // before judging (RED 791 H-A): "Riverside\u200bPrimary
  // \u200bSchool", "RiversidePrimarySchool" and the lowercase
  // "riversideprimaryschool" all read as the spaced name.
  const split = splitInstitutionJoins(joinZeroWidth((value ?? '').normalize('NFKC')))
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\b(\w+?)(primaryschool|highschool|secondaryschool|grammarschool|juniorschool|middleschool|seniorschool|infantsschool|preschool|kindergarten|childcare|daycare)\b/gi, '$1 $2')
    // Lowercase concatenated PS/HS (RED 797 H2): "riversideps"
    // reads as "riverside ps". Stem must be long and vowel-
    // final so "friendships"/"workshops" never split.
    .replace(/\b([a-z]{5,}?)(ps|hs)\b/g, (m, stem: string, suffix: string) =>
      /[aeiouy]$/.test(stem) ? `${stem} ${suffix}` : m)
  return normaliseTitleForJudgement(split)
    .replace(/\bschool[- ]holidays?\b/gi, ' ')
    .replace(SCHOOL_IDIOM, ' ')
}

/** Institution directly + team name, organiser context only
 * (RED 799 L1). Shared by judgement and publicOrganiserName
 * so the two cannot disagree. */
// Suffix-tolerant tail (RED 800 M1, tightened RED 801 M1/L1):
// age grades (U12, Under 12s), a suburb/city, Inc, & Friends,
// a parenthetical — any tail words at all — still judge,
// because institution+team at the head of an ORGANISER name
// is the school signal. Every institution form heads the
// pattern, multiword Our Lady of X / Our Lady Queen of Peace
// and St Mary MacKillop included, so judgement and
// generalisation cannot disagree by institution shape. The
// genuine-public exceptions are anchored shapes, not tail
// words anywhere: an ensemble-shaped tail (the ensemble noun
// directly after the team name — "Tigers Band", "Hawks
// Theatre Company"), a service-club tail ("Trinity Lions
// Club" is the public Lions Club, not a school team), and
// the named professional club for sport/club tails. An
// age-grade signal anywhere in the tail wins over every
// exemption ("Tigers U12 Band", "Dragons U12" are school
// teams); place/presenter words in the tail (Bar, Hotel,
// Church Fete, Presents, Music Night) exempt nothing.
// Every institution form heads the pattern (RED 802 M1):
// bare Queen of Peace rides BARE_ALT, the Our Lady grammar
// is the shared ourLadyHead (Help of Christians / Star of
// the Sea / Queen of Peace / of-X), St Mary MacKillop
// included — and an institution suffix word may sit between
// head and team (RED 802 L4: "St Mary MacKillop College
// Tigers", "Holy Cross College Tigers" judge exactly as
// the joined collegetigers form splits).
const INSTITUTION_SUFFIX = String.raw`(?:\s+(?:primary\s+school|high\s+school|college|primary|school|academy|grammar|secondary|high))?`
const INSTITUTION_HEAD = String.raw`(?:${BARE_ALT}|${OUR_LADY_HEAD}|(?:st|saint)\s+mary\s+mac\s?killop|(?:st|saint)\s+${SAINT_ALT})${INSTITUTION_SUFFIX}`
const SCHOOL_TEAM_ORGANISER = new RegExp(
  String.raw`^(?:the\s+)?${INSTITUTION_HEAD}(?:\s+s|s)?\s+(${TEAM_ALT.slice(3, -1)})((?:\s+[\w'’-]+)*)$`, 'i')
// Age-grade grammar (RED 805 L1): division letters count
// (U12A, Under12A, Under 12A, bare 12A, Division U12A,
// Div 1), decades and the band U2 do not — a bare \d{1,2}s
// is an age plural only at school ages (5-18: 12s, not
// 80s/90s/70s), and u/under grades start at 5, so
// "Tigers Band 80s Night" and "Tigers Band U2 Tribute"
// stay public ensembles while "Tigers Band U12A" judges.
// RED 808 L1/L4 rulings on this grammar:
//  - two division letters judge ("Band U12AB"), a division
//    number with its letter judges ("Band Division 1A",
//    "Band Div 1A"), and a spaced division letter judges
//    ("Band 12 A", "Band U12 A");
//  - adult grades do NOT judge: u/under grades are school
//    ages 5-18 only, so "Band U40", "Band Under 40" and
//    "Band U99" (masters/adult grades) stay public whole.
//    U19+ is declared adult/youth beyond school age;
//  - a bare decade does NOT judge: "Band 10s Night" is a
//    decade ensemble like 80s/90s, so the bare plural arm
//    excludes 10s (12s/15s age plurals still judge);
//  - division-only tails ("Band Division 1", "Band Div 1")
//    still judge — declared accepted trade: division
//    naming in an institution+team organiser is the school
//    signal this grammar exists for, and an adult ensemble
//    billed that way is the cost, as with "QA Test — …".
// RED 809 L3: three division letters (U12ABC), a division
// letter+digit (12A1, U12A1, Division 1AB) and school-year
// tails (Year 7, Grade 7, Year7) judge too — with an
// ensemble present they previously leaked the institution
// raw ("Tigers Band U12ABC", "Tigers Band Year 7" stayed
// public whole). Adult grades (U40/U99/Under 40) and
// decade ensembles (Band 80s/10s) stay public: the
// u/under age range is still 5-18 and the bare plural
// still excludes 10s. "Year 2026" is a year, not a school
// year (the grade number is 0-12 and word-bounded).
// RED 811 L5: four division letters (U12ABCD), three
// after a division number (Division 1ABC), the Yr
// abbreviation (Yr 7, bandyr7) and the "&Under" shape
// (12&Under, 12 and Under) judge too, joined forms
// included; Year 7A / Grade 7B / U-12 / Under 12s /
// Year 7/8 already judged and are pinned both ways in
// lib/red811.test.ts. An adult club with no institution
// head ("Rovers Division 1AB") still does not judge -
// the tail only wins inside an institution+team
// organiser, it never generalises a bare club name.
const AGE_GRADE_TAIL = /\b(?:(?:u|under)[-\s]?(?:0?[5-9]|1[0-8])(?:s|[a-z]{1,4}\d?|\s[a-z]{1,3}\d?)?|(?:[5-9]|1[0-8])(?:[a-rt-z](?:\d|[a-z]{1,3})?|[a-z]{2,4})|(?:[5-9]|1[1-8])s|(?:[5-9]|1[0-8])\s[a-z]{1,3}\d?|div(?:ision)?[-\s]?\d{1,2}(?:[a-z]{1,3}\d?|\s[a-z]{1,3})?|division\s+[a-z]|(?:year|grade|yr)[-\s]?(?:[0-9]|1[0-2])[a-z]?|(?:[5-9]|1[0-8])(?:\s*(?:&|and)\s*|\s+)under)\b/i
const ENSEMBLE_SHAPED_TAIL = /^\s+(?:band|theatre company|theater company|theatre|theater|company|collective|choir|orchestra|ensemble|society|records|label|tribute band|tribute show)\b/i
const PRO_TEAM_HEAD = /^st george (?:illawarra )?dragons((?:\s+[\w'’-]+)*)$/
const PRO_TEAM_TAIL = /^(?:\s+(?:rugby|league|football|club|association|inc|ltd|pty|nrl|sydney|illawarra|wollongong|foundation|community|supporters|supporter|charity|junior|group|trust))*$/
/**
 * Ensemble exemption, one shape for every institution form
 * (RED 803 L1): institution (+ optional college/school
 * suffix) + team + ensemble noun directly after the team,
 * with no age-grade anywhere, is a genuine public ensemble
 * — "Queen of Peace College Tigers Band", "Holy Cross
 * College Tigers Band", "St Mary MacKillop College Tigers
 * Band" and the joined stmarymackillopcollegetigersband
 * exactly as "Our Lady Help of Christians College Tigers
 * Band" already was. The exemption must hold in TREATMENT
 * too, not only in the team judgement: the college/school
 * suffix word otherwise re-judges the organiser as a site
 * (SCHOOL_TERM) for every form whose head does not eat the
 * suffix as a name word. An age-grade tail still wins
 * ("Tigers Band U12", "Tigers U12 Band" judge).
 */
export function isSchoolEnsembleOrganiser(name: string): boolean {
  const normalised = normaliseTitleForJudgement(splitInstitutionJoins(joinZeroWidth(name.normalize('NFKC')))).toLowerCase()
  const pro = normalised.match(PRO_TEAM_HEAD)
  const tail = pro ? (pro[1] ?? '') : (normalised.match(SCHOOL_TEAM_ORGANISER)?.[2] ?? null)
  if (tail === null) return false
  return !AGE_GRADE_TAIL.test(tail) && ENSEMBLE_SHAPED_TAIL.test(tail)
}

export function isSchoolTeamOrganiser(name: string): boolean {
  const normalised = normaliseTitleForJudgement(splitInstitutionJoins(joinZeroWidth(name.normalize('NFKC')))).toLowerCase()
  // The named professional club, both forms, one rule
  // (RED 801 L1): sport/club/foundation/community tails are
  // the public club; an age-grade tail is a school team;
  // any other tail judges exactly as the plain form does.
  const pro = normalised.match(PRO_TEAM_HEAD)
  if (pro) {
    if (AGE_GRADE_TAIL.test(pro[1])) return true
    if (PRO_TEAM_TAIL.test(pro[1]) || ENSEMBLE_SHAPED_TAIL.test(pro[1])) return false
    return true
  }
  const m = normalised.match(SCHOOL_TEAM_ORGANISER)
  if (!m) return false
  const team = m[1].toLowerCase()
  const tail = m[2] ?? ''
  if (AGE_GRADE_TAIL.test(tail)) return true
  if (ENSEMBLE_SHAPED_TAIL.test(tail)) return false
  // Public service club (RED 801 L1): "<place> Lions Club".
  if (team === 'lions' && /^\s+club\b/i.test(tail)) return false
  return true
}

export function schoolContentTreatment(input: {
  section?: string | null
  title?: string | null
  description?: string | null
  venueName?: string | null
  address?: string | null
  organiserName?: string | null
}): boolean {
  if (input.section === 'school-fundraisers') return true
  const shortFields = [input.title, input.venueName, input.address, input.organiserName]
  // Gate on the join-split form (RED 799 L1): mixed-case and
  // next-word joins (hOlYcRoSs, MonteSant'Angelo) carry no
  // fast token until split, and judgement must not gate them
  // out before schoolText can split them.
  if (!shortFields.some((f) => f && SCHOOL_FAST.test(splitInstitutionJoins(joinZeroWidth(f.normalize('NFKC')))))
    && !(input.description && SCHOOL_FAST_DESC.test(splitInstitutionJoins(joinZeroWidth(input.description.normalize('NFKC')))))) return false
  const venue = schoolText(input.venueName)
  const address = schoolText(input.address)
  const organiser = schoolText(input.organiserName)
  // School-team organiser (RED 799 L1): an institution named
  // DIRECTLY with a team name as the organiser ("Holy Cross
  // Tigers", "St Joseph's Hawks") is a school team — the
  // place/team idiom that keeps sports reporting public must
  // not make the organiser public. A saint + place-word +
  // team ("St George Illawarra Dragons") is a professional
  // club and stays public, as does the exact known pro form
  // "St George Dragons". Title/venue team forms remain
  // public sports forms; only organiser context holds.
  if (input.organiserName && isSchoolTeamOrganiser(input.organiserName)) return true
  // Ensemble organiser (RED 803 L1): the college/school
  // suffix inside a genuine ensemble name must not re-judge
  // it as a site below; other fields still judge on their
  // own, and a P&C organiser still judges.
  const ensembleOrganiser = !!input.organiserName && isSchoolEnsembleOrganiser(input.organiserName)
  const title = schoolText(input.title)
  const description = schoolText(input.description)
  // Site fields: the place/organiser itself is the institution,
  // in any casing/spelling (RED #790 H1). A P&C organiser is a
  // school parents-and-citizens body by itself.
  for (const field of [venue, address, organiser]) {
    if (!field) continue
    if (!(ensembleOrganiser && field === organiser)
      && (SCHOOL_TERM.test(field) || SCHOOL_PROPER.test(field) || SCHOOL_NAME.test(field))) return true
    if (SCHOOL_PC.test(field)) return true
    // Bare "Primary"/"Kinder"/"ELC" as the whole venue/organiser.
    if (/^(?:primary|high|secondary|grammar|junior|infants|middle|senior|kinder|kindy|elc|e l c|preschool|kindergarten|college|academy|childcare|child care(?: centre| center)?|daycare|day care|vacation care|outside school hours(?: care)?|before (?:and|&) after(?: school)? care|before school care|after school care|oshc|o\s+s\s+h\s+c|oosh|o\s+o\s+s\s+h|basc|b\s+a\s+s\s+c|out\s+of\s+school\s+hours(?:\s+care)?|montessori|pandc|queen of peace|help of christians|star of the sea|mary help of christians|mary star of the sea|mary queen of peace|(?:st|saint) mary (?:queen of peace|help of christians|star of the sea)|our lady(?: (?:mary (?:queen of peace|help of christians|star of the sea)|queen of peace|help of [\w'’-]+|star of the [\w'’-]+|of [\w'’-]+(?: [\w'’-]+){0,2}|[\w'’-]+(?: [\w'’-]+)?))?|(?:st|saint) mary'?s?)$/i.test(field.trim())) return true
  }
  // Title: a named institution with an event shape, a possessive
  // host, or a P&C host; a bare term needs the event shape too.
  // "High School Musical" / "Primary Colours" are idioms above.
  if ((SCHOOL_PROPER.test(title) || SCHOOL_NAME.test(title)) && (SCHOOL_EVENT_SHAPE.test(title) || /['’]s\b/.test(title))) return true
  if (SCHOOL_PC.test(title) && (SCHOOL_EVENT_SHAPE.test(title) || SCHOOL_PROPER.test(title) || SCHOOL_TERM.test(`${title} ${description}`))) return true
  if ((SCHOOL_TERM.test(title) || /\b(?:ps|p\s+s|hs|h\s+s)\b/i.test(title))
    && SCHOOL_EVENT_SHAPE.test(title)) return true
  if (new RegExp(String.raw`\b${SCHOOL_SUFFIX}(?:'s|’s)\s+\w+`, 'i').test(title)) return true
  // Description: site copy only. A beneficiary mention with a
  // non-school venue/address present keeps that venue's address.
  if (SCHOOL_SITE_COPY.test(description)) return true
  if (SCHOOL_PC.test(description) && SCHOOL_SITE_COPY.test(`${title} ${description}`)) return true
  const hasNonSchoolPlace = !!(venue || address)
  if (!hasNonSchoolPlace && (SCHOOL_TERM.test(description) || SCHOOL_PC.test(description))
    && /\b(fete|fundrais\w*|sausage sizzle|open day)\b/i.test(`${title} ${description}`)) return true
  return false
}

/** School treatment for a row in hand, flags/section included. */
export function isSchoolTreatmentRow(ev: {
  title?: string | null; description?: string | null; venueName?: string | null
  venueAddress?: string | null; organiserName?: string | null
  communityKey?: string | null; communityFlags?: string[] | null
}): boolean {
  const flags = ev.communityFlags ?? []
  return isSchoolSection(ev.communityKey) || flags.includes('SCHOOL') || flags.includes('SCHOOL_ADDRESS')
    || schoolContentTreatment({
      section: ev.communityKey, title: ev.title, description: ev.description,
      venueName: ev.venueName, address: ev.venueAddress, organiserName: ev.organiserName,
    })
}

/** Replace a named institution in copy with a generic word, any casing. */
export function redactSchoolNames(text: string, replacement = 'the school'): string {
  // Street first (RED 791 H-A): "12 Smith Street Primary School"
  // must not leave the street behind once the name is replaced.
  // Normalised redaction (RED 795 H2): fullwidth folds to
  // ASCII and zero-width joiners vanish or separate exactly as
  // in judgement (shared joinZeroWidth, RED 797 H2).
  const normalised = splitInstitutionJoins(joinZeroWidth(text.normalize('NFKC')))
  const noStreet = stripStreetAddresses(normalised)
  if (!SCHOOL_FAST.test(noStreet)) return noStreet
  // A preceding name word is never a glue word (RED 792 false
  // positives): the old greedy {0,4} run ate "at the Enmore
  // Theatre near Riverside" before "Primary School". Each word
  // before the suffix must not be a preposition/article/verb of
  // placement, so the match starts at the institution's own name.
  const NAME_WORD = String.raw`(?!(?:at|in|on|near|from|to|for|with|and|the|a|an|of|by|live|held|hosted|located|inside|outside|behind|beside|opposite|next|our|your|this|that|gig|concert|night|party|fete|presents?)\b)[\w'’-]+`
  const SEP = String.raw`[\s\-_./|\\:;,]+`
  const SEP0 = String.raw`[\s\-_./|\\:;]*`
  const NOT_PLACE_OR_SPORT = String.raw`(?!(?:['’]s|['’])?\s+(?:${alt([...SCHOOL_PLACE_NOUNS, ...SCHOOL_STREET_SUFFIXES, ...SCHOOL_SPORT_WORDS, ...SCHOOL_TEAM_NAMES, 'cinema', 'coffee', 'citizens', 'eastern', 'clothing', 'wear'])})\b)`
  const SAINT_RED = alt(SCHOOL_SAINT_NAMES)
  const BARE_RED = alt(SCHOOL_BARE_INSTITUTIONS, String.raw`[\s\-_./|:;,|'’]+`)
  const PLACE_RED = alt([...SCHOOL_PLACE_NOUNS, ...SCHOOL_STREET_SUFFIXES, ...SCHOOL_SPORT_WORDS, ...SCHOOL_TEAM_NAMES], String.raw`[\s\-_./|:;,]+`)
  // False-positive places/labels/unions are not schools: park
  // them behind an opaque token no arm below can match. The
  // park set is GENERATED from the same place/sport/street
  // lists judgement excludes by (RED 797 M-f), possessive
  // forms included, so judgement and redaction cannot disagree
  // on St Patrick's Cathedral / St Joseph's Winery / taverns /
  // halls / sports clubs / street suffixes.
  const parkedPhrases: string[] = []
  let parkMark = '\u0002'
  while (noStreet.includes(parkMark)) parkMark += '\u0001'
  const park = (m: string) => { parkedPhrases.push(m); return `${parkMark}${parkedPhrases.length - 1}${parkMark}` }
  // Shared Our Lady grammar (RED 802 M1) with event-shape
  // words guarded out of the name-word slots, so "Our Lady
  // Help of Christians Fete" redacts the institution and
  // keeps the shape, exactly as judgement reads it.
  const RED_WORD = String.raw`(?!(?:fete|gala|dinner|ball|picnic|bbq|bingo|raffle|auction|party|concert|market|trivia|disco|fair|carols|formal|reunion|assembly|graduation|carnival)\b)[\w'’-]+`
  const INSTITUTION_RED = String.raw`(?:${ourLadyHead(SEP, RED_WORD)}|${BARE_RED}|(?:st|saint)\.?${SEP}mary${SEP}mac\s?killop|(?:st|saint)\.?${SEP}${SAINT_RED})`
  return noStreet
    .replace(/\b(?:Academy|College) of (?:Fine Arts|Arts|Music|Drama|Dance)\b/gi, park)
    .replace(/\b(?:Childcare|Child-Care|Daycare|Day-Care) (?:Union|Records|Music|Label)\b/gi, park)
    .replace(new RegExp(String.raw`\b(?:Senior Citizens(?: Club| Hall| Centre| Center)?|Middle Eastern|Infants (?:Clothing|Wear|Shop|Store|Boutique)|Before (?:and |& )?After (?:Band|Music|Records|Label)|(?:BASC|OOSH|OSHC) (?:Records|Music|Label|Band)|${INSTITUTION_RED}(?:['’]s|['’]|s)?${SEP}(?:${PLACE_RED})(?:${SEP}club)?|(?:st|saint)\.?${SEP}${SAINT_RED}(?:['’]s|['’]|s)?${SEP}day${SEP}(?:festival|parade)|(?:st|saint)\.?${SEP}${SAINT_RED}${SEP}[\w'’-]+${SEP}(?:${alt(SCHOOL_TEAM_NAMES)}))\b`, 'gi'), park)
    .replace(/\bst marys(?=\s*(?:$|[,.;:!?)]))/gi, park)
    // Named institution whole (RED 797 H2): an optional
    // preceding name word ("Riverside St Joseph"), the
    // institution, and an optional campus/place tail
    // ("St Joseph Riverside Campus", "Holy Cross North
    // Campus") or suffix tail consume together, so no name
    // fragment survives. Place lookahead precedes the
    // possessive so a winery/cathedral is never half-eaten.
    .replace(new RegExp(String.raw`\b(?:${NAME_WORD}${SEP})?${INSTITUTION_RED}(?!(?:['’]s|['’]|s)?${SEP}(?:${PLACE_RED})\b)(?:['’]s|['’]|s)?(?:${SEP}(?:(?:${NAME_WORD}${SEP}){0,2}campus|campus|primary|high|secondary|grammar|junior|infants|middle|senior|school|college|academy))?\b`, 'gi'), replacement)
    // Concatenated/camel spelling as one token.
    .replace(new RegExp(String.raw`\b${NAME_WORD}(?:${SEP}${NAME_WORD}){0,3}${SEP}[\w'’-]*?(?:PrimarySchool|HighSchool|SecondarySchool|GrammarSchool|JuniorSchool|MiddleSchool|SeniorSchool|InfantsSchool|primaryschool|highschool)\b`, 'g'), replacement)
    .replace(new RegExp(String.raw`\b${NAME_WORD}(?:${SEP}${NAME_WORD}){0,3}${SEP}(?:OSHC|BASC|OOSH|O\.S\.H\.C|E\.L\.C)\b`, 'g'), replacement)
    .replace(/\b[\w'’-]*?(?:PrimarySchool|HighSchool|SecondarySchool|GrammarSchool|JuniorSchool|MiddleSchool|SeniorSchool|InfantsSchool|primaryschool|highschool|OSHC|BASC|OOSH)\b/g, replacement)
    // Lowercase concatenated PS/HS token (riversideps).
    .replace(/\b([a-z]{5,}?)(ps|hs)\b/g, (m, stem: string) => (/[aeiouy]$/.test(stem) ? replacement : m))
    // "<Name> P&C" / "PandC" / "Parents & Citizens" host, and standalone.
    .replace(new RegExp(String.raw`\b${NAME_WORD}(?:${SEP}${NAME_WORD}){0,3}${SEP}(?:P\s*&\s*C|P\s+and\s+C|PandC|Parents\s*(?:&|and)?\s*Citizens)\b`, 'gi'), replacement)
    .replace(/\b(?:P\s*&\s*C|P\s+and\s+C|PandC|Parents\s*(?:&|and)?\s*Citizens)\b/gi, replacement)
    // Named institution, hyphen/underscore separators and every
    // suffix spelling. The lookahead keeps "High Street",
    // "Junior Football" and entertainment nouns unredacted.
    .replace(new RegExp(String.raw`\b${NAME_WORD}(?:${SEP}${NAME_WORD}){0,4}${SEP}(?:primary${SEP0}school|secondary(?:${SEP}(?:school|college))?|high${SEP0}school|grammar(?:${SEP}school)?|junior(?:${SEP}school)?|middle(?:${SEP}school)?|senior(?:${SEP}school)?|infants(?:${SEP}school)?|primary|high|college|academy|preschools?|pre${SEP0}schools?|kindergartens?|kinder|kindy|child${SEP0}care|day${SEP0}care|vacation${SEP}care|outside${SEP}school${SEP}hours(?:${SEP}care)?|before${SEP}(?:and${SEP}|&${SEP0})?after(?:${SEP}school)?(?:${SEP}care)?|before${SEP}school${SEP}care|after${SEP}school${SEP}care|oshc|o\.?${SEP0}s\.?${SEP0}h\.?${SEP0}c\.?|oosh|basc|b\.?${SEP0}a\.?${SEP0}s\.?${SEP0}c\.?|out\s+of\s+school\s+hours(?:\s+care)?|early${SEP}learning(?:${SEP}(?:centre|center))?|elc|e\.?${SEP0}l\.?${SEP0}c\.?|montessori|steiner|waldorf|[kp][\s\-]?12|p\.?\s*s\.?|h\.?\s*s\.?)(?:['’]s)?\b${NOT_PLACE_OR_SPORT}`, 'gi'), replacement)
    .replace(new RegExp(String.raw`\b${NAME_WORD}(?:${SEP}${NAME_WORD}){0,3}${SEP}schools?(?:['’]s)?\b`, 'gi'), replacement)
    // A remaining bare institution word in school copy.
    .replace(/\b(?:primary\s*school|primaryschool|high\s*school|preschools?|kindergartens?|childcare|child-care|daycare|day-care|vacation\s+care|oshc|o\.?[\s\-_./|\\:;]*s\.?[\s\-_./|\\:;]*h\.?[\s\-_./|\\:;]*c\.?|oosh|basc|b\.?[\s\-_./|\\:;]*a\.?[\s\-_./|\\:;]*s\.?[\s\-_./|\\:;]*c\.?|out\s+of\s+school\s+hours(?:\s+care)?|e\.l\.c\.?)\b/gi, replacement)
    .replace(/\b(?:outside[\s\-_./|\\:;]+school[\s\-_./|\\:;]+hours(?:[\s\-_./|\\:;]+care)?|before[\s\-_./|\\:;]+(?:and[\s\-_./|\\:;]+|&[\s\-_./|\\:;]*)?after(?:[\s\-_./|\\:;]+school)?(?:[\s\-_./|\\:;]+care)?|before[\s\-_./|\\:;]+school[\s\-_./|\\:;]+care|after[\s\-_./|\\:;]+school[\s\-_./|\\:;]+care|child[\s\-_./|\\:;]+care(?:[\s\-_./|\\:;]+(?:centre|center))?|elc)\b/gi, replacement)
    .replace(new RegExp(`${parkMark}(\\d+)${parkMark}`, 'g'), (_m, i: string) => parkedPhrases[Number(i)] ?? ' ')
}

/** Organiser name for a public surface (RED 795 M6, 797 M-e):
 * a street/unit/PO-box/corner/suburb-postcode tail tacked onto
 * a name is dropped in every separator form (comma, dash,
 * colon, slash, @, parenthesis, bare space), but a name that
 * merely contains a street word ("Smith Street Band",
 * "12 Smith Street Theatre Company") is not over-redacted.
 * A whole organiser that is just an address withholds. */
export function publicOrganiserName(name: string | null | undefined): string | null {
  if (!name?.trim()) return null
  const ensemble = /\b(band|theatre|theater|company|collective|society|club|choir|orchestra|ensemble|presents?|records|music|label)\b/i
  const SUFFIX = String.raw`(?:st|street|rd|road|ave|avenue|pde|parade|dr|drive|way|cres|crescent|cl|close|lane|ln|tce|terrace|pl|place|blvd|boulevard|circuit|cct|hwy|highway|esplanade|esp|walk|row|square|sq)`
  // Address tail start inside a segment: numbered/range street,
  // unit/shop/suite prefix, PO box (PO / P.O.), corner/cnr.
  const PLURAL_SUFFIX = String.raw`(?:streets|sts|roads|rds|avenues|aves|lanes|lns|drives|crescents|terraces|places|boulevards|circuits|highways|esplanades|walks|rows|squares|parades|closes)`
  // RED 798 L4 + RED 799 L4: PO Box with no number, GPO Box
  // and POBox (common Australian forms), Locked Bag, and
  // corner tails whose suffix is plural/abbreviated or
  // shared ("Corner Smith and Jones Sts", "Cnr Smith/Jones
  // Streets") are address tails too.
  // RED 800 L-c: box/bag numbers with no space (PO Box123,
  // POBox123, Locked Bag123) and suffix-less corners
  // (Corner of Smith & Jones, Cnr Smith/Jones) are tails too.
  const TAIL = new RegExp(String.raw`\b(?:(?:unit|shop|suite|level|apt|apartment|lot)\s+[\w-]+\s*,?\s*)?(?:\d{1,5}[a-zA-Z]?(?:\s*[-/]\s*\d{1,5}[a-zA-Z]?)?\s+[A-Za-z0-9][A-Za-z0-9.'’-]*(?:\s+[A-Za-z0-9.'’-]+){0,5}\s+${SUFFIX}\b|(?:g\.?\s?p\.?\s?o\.?|p\.?\s?o\.?)\s*box(?:\s*\d+)?(?![a-z])|locked\s+bag(?:\s*\d+)?(?![a-z])|(?:corner|cnr)\.?\s+(?:of\s+)?[A-Za-z0-9.'’-]+(?:\s*(?:and|&|\/)\s*[A-Za-z0-9.'’-]+)?(?:\s+[A-Za-z0-9.'’-]+){0,3}\s+(?:${SUFFIX}|${PLURAL_SUFFIX})\b|(?:corner|cnr)\.?\s+(?:of\s+)?[A-Za-z0-9.'’-]+(?:\s+[A-Za-z0-9.'’-]+){0,3}\s+${SUFFIX}\b(?:\s+(?:and|&|\/)\s+[A-Za-z0-9.'’-]+(?:\s+[A-Za-z0-9.'’-]+){0,3}\s+(?:${SUFFIX}|${PLURAL_SUFFIX})\b)?|(?:corner|cnr)\.?\s+(?:of\s+)?[A-Za-z0-9.'’-]+(?:\s+[A-Za-z0-9.'’-]+){0,2}\s*(?:and|&|\/)\s*[A-Za-z0-9.'’-]+(?:\s+[A-Za-z0-9.'’-]+){0,2}\b)`, 'i')
  const UNIT_ONLY = /^(?:unit|shop|suite|level|apt|apartment|lot)\s+[\w-]+$/i
  const SUBURB_POSTCODE = /^[A-Za-z][A-Za-z'’ -]*\s+(?:NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\s+\d{4}$/i
  const STATE_POSTCODE = /^(?:NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\s+\d{4}$/i
  const NO_NUMBER_STREET = new RegExp(String.raw`^[A-Za-z0-9.'’-]+(?:\s+[A-Za-z0-9.'’-]+){0,3}\s+${SUFFIX}$`, 'i')
  const cityNames = new Set(CITIES.map((c) => c.name.toLowerCase()))
  let work = name.trim()
  work = work.replace(/\s*[\(\[][^)\]]*[\]\)]/g, (seg) => (looksLikeStreetAddress(seg) || TAIL.test(seg) ? '' : seg)).trim()
  // Split on comma/semicolon/pipe/dash, and on colon/slash/@
  // only when what follows looks like an address tail — a
  // slash inside a band name ("AC/DC Tribute") is not a tail.
  const segments: string[] = []
  for (const chunk of work.split(/\s*[,;|]\s*|\s+[-–—]\s+/)) {
    let rest = chunk.trim()
    for (;;) {
      const m = rest.match(/\s*[:/@]\s*/)
      if (!m || m.index === undefined) break
      const after = rest.slice(m.index + m[0].length)
      // School-year slash (RED 811 L5): "Year 7/8" is one
      // age tail, not an address segment boundary - the
      // digit after the slash must not split it into
      // "Year 7, 8".
      if (m[0].includes('/') && /(?:year|grade|yr)\s*\d{1,2}$/i.test(rest.slice(0, m.index))
        && /^\d{1,2}\b/.test(after.trim())) break
      if (TAIL.test(after) || UNIT_ONLY.test(after.trim()) || SUBURB_POSTCODE.test(after.trim())
        || NO_NUMBER_STREET.test(after.trim()) || /^\d/.test(after.trim())) {
        segments.push(rest.slice(0, m.index).trim())
        rest = after.trim()
      } else break
    }
    if (rest) segments.push(rest)
  }
  const cleaned: string[] = []
  segments.forEach((rawSeg, index) => {
    const seg = rawSeg.replace(/^[\s,:;/@|–—-]+|[\s,:;/@|–—-]+$/g, '').trim()
    if (!seg) return
    if (UNIT_ONLY.test(seg) || (SUBURB_POSTCODE.test(seg) && seg.split(/\s+/).length <= 4) || STATE_POSTCODE.test(seg) || /^\d{4}$/.test(seg)) return
    if (index > 0 && cityNames.has(seg.toLowerCase())) return
    const tailAt = seg.search(TAIL)
    if (tailAt === -1) {
      const stateTail = seg.match(/^(.+)\s+(?:NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\s+\d{4}$/i)
      if (stateTail && index === 0) {
        const words = stateTail[1].split(/\s+/)
        // Cut a trailing known city/suburb word run, else one
        // suburb word, keeping the organiser name whole.
        let cut = words.length - 1
        for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
          if (cityNames.has(words.slice(words.length - n).join(' ').toLowerCase())) { cut = words.length - n; break }
        }
        const headName = words.slice(0, Math.max(cut, 1)).join(' ')
        if (headName) { cleaned.push(headName); return }
      }
      // No-number street tail segment ("…, Smith Street") or a
      // bare street name after name words ("Collective Smith
      // Street") drops/cuts; ensemble names keep whole.
      if (index > 0 && NO_NUMBER_STREET.test(seg) && !ensemble.test(seg)) return
      const bareTail = seg.match(new RegExp(String.raw`^(.+)\s+[A-Za-z0-9.'’-]+(?:\s+[A-Za-z0-9.'’-]+){0,2}\s+${SUFFIX}$`, 'i'))
      if (bareTail && ensemble.test(seg) && !new RegExp(String.raw`\b${SUFFIX}\s+(?:band|theatre|theater|company|collective|society|club|choir|orchestra|ensemble)\b`, 'i').test(seg)
        && index === 0 && segments.length === 1 && /\b(collective|society|presents?)\b/i.test(bareTail[1])) {
        cleaned.push(bareTail[1].replace(/[\s,:;/@|–—-]+$/, '').trim())
        return
      }
      cleaned.push(seg)
      return
    }
    if (tailAt === 0) {
      // Address-first: ensemble tail keeps the name
      // ("12 Smith Street Theatre Company"), else drop whole.
      // RED 800 L-c: the ensemble keep is not street-suffix
      // only — "Locked Bag Records" / "GPO Box Band" are
      // ensemble names whose head merely looks like a box
      // address (no box number), and a corner-phrase ensemble
      // ("Corner Smith & Jones Band") likewise keeps whole.
      const ensembleWord = String.raw`(?:band|theatre|theater|company|collective|society|club|choir|orchestra|ensemble|records|music|label)`
      // RED 801 L6, both directions: a STANDALONE box/corner
      // ensemble keeps whole with or without a box number
      // ("Locked Bag123 Records", "PO Box123 Band"), but the
      // same segment after a comma is an address tail on a
      // named organiser ("Foo, Locked Bag Records",
      // "Foo, Corner Smith & Jones Band") and drops — it is
      // not a co-organiser.
      if (ensemble.test(seg) && (new RegExp(String.raw`\b${SUFFIX}\s+${ensembleWord}\b`, 'i').test(seg)
        || (index === 0 && new RegExp(String.raw`^(?:(?:g\.?\s?p\.?\s?o\.?|p\.?\s?o\.?)\s*box|locked\s+bag)(?:\s*\d+)?\s+${ensembleWord}\b`, 'i').test(seg))
        || (index === 0 && new RegExp(String.raw`^(?:corner|cnr)\.?\s+(?:of\s+)?.+\s${ensembleWord}$`, 'i').test(seg)))) cleaned.push(seg)
      return
    }
    const head = seg.slice(0, tailAt).replace(/[\s,:;/@|–—-]+$/, '').trim()
    if (head) cleaned.push(head)
  })
  if (!cleaned.length) return null
  const joined = cleaned.join(', ').replace(/[\s,:;/@|–—-]+$/, '').trim()
  if (!joined) return null
  // School-team organiser (RED 799 L1): judgement holds, and
  // redaction must not park the institution+team as a public
  // sports form — the institution generalises, the team name
  // (not identifying on its own) stays.
  if (isSchoolTeamOrganiser(joined)) {
    // Generalise on the join-split form judgement used (RED
    // 800 M1): holycross / HolyCross / hOlYcRoSs / StJoseph /
    // ourlady / holycrosstigers all split first, so the
    // institution prefix the regex removes is the spaced one
    // judgement saw — never the raw joined string.
    const split = splitInstitutionJoins(joinZeroWidth(joined.normalize('NFKC')))
    const SEP = String.raw`[\s\-_./|,:;()\[\]]+`
    const BARE_SEP = alt(SCHOOL_BARE_INSTITUTIONS, SEP)
    // Every institution form judgement heads (RED 801 M1,
    // grammar unified RED 802 M1/L4): bare Queen of Peace,
    // Our Lady Help of Christians / Star of the Sea / of X,
    // St Mary MacKillop, an optional college/school suffix,
    // and the Illawarra word in an age-grade Dragons form
    // all go with the institution. Generalisation extracts
    // team+tail from the SAME anchored head+team shape
    // judgement matched, instead of a greedy prefix replace
    // that could eat the team/age words into an of-X name
    // run ("Our Lady of Lourdes Tigers U12 Band" must keep
    // "Tigers U12 Band", not generalise to "the school
    // Band") — judgement and generalisation agree by
    // construction.
    const HEAD_SEP = String.raw`(?:${BARE_SEP}|${ourLadyHead(SEP)}|(?:st|saint)\.?${SEP}mary${SEP}mac\s?killop|(?:st|saint)\.?${SEP}${SAINT_ALT})(?:${SEP}(?:primary${SEP}school|high${SEP}school|college|primary|school|academy|grammar|secondary|high))?`
    // Bracket/quote heads (RED 808 L2): "(Holy Cross)
    // Tigers U12" and quoted heads judge on the normalised
    // form, so extraction runs on the bracket/quote-stripped
    // form judgement saw — the raw bracketed head must not
    // ride out because the anchored head pattern missed it.
    // Possessive apostrophes survive the strip ("St
    // Joseph's Hawks" must not become "Joseph s Hawks");
    // only edge quotes and brackets go. Extraction tries
    // the raw split first, so a bracketed tail ("Band
    // (U12)") keeps its shape exactly as before.
    const cleanSplit = split.replace(/[\[\](){}"“”«»]/g, ' ')
      .replace(/(^|\s)['‘’]+/g, '$1 ')
      .replace(/['‘’]+(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ').trim()
    const extractFrom = (value: string) => value.match(new RegExp(
      String.raw`^(?:the${SEP})?(${HEAD_SEP})(?:['’]s|['’]|s)?${SEP}(?:illawarra${SEP})?(${TEAM_ALT.slice(3, -1)})((?:${SEP}[\w'’-]+)*[)\]]?)$`, 'i'))
    // Second institution mention in the tail (RED 809
    // L4): "Holy Cross Tigers Holy Cross U12" generalised
    // to "the school Tigers Holy Cross U12" — the head
    // went, the repeat rode out raw. Every institution
    // mention after the head is stripped from the
    // generalised form (the generic "the school" already
    // stands for it), whatever form it takes: bare, saint,
    // Our Lady, with a college/school suffix.
    // Abbreviated second mention (RED 811 L5): the head
    // institution's initials in the tail ("Holy Cross
    // Tigers HC U12", "H.C. U12") name the same school
    // and strip with it. Initials of two or more letters
    // only - a single-letter head (Trinity) strips
    // nothing, and suffix words (College/School/...)
    // never contribute a letter.
    const headInitials = (head: string) => head
      .split(/[^A-Za-z]+/).filter(Boolean)
      .filter((word) => !/^(?:the|primary|high|school|college|academy|grammar|secondary)$/i.test(word))
      .map((word) => word[0].toLowerCase()).join('')
    const stripTailInstitutions = (value: string, initials = '') => {
      let out = value
        .replace(new RegExp(String.raw`(?:${SEP})?${HEAD_SEP}(?:['’]s|['’]|s)?(?=${SEP}|$)`, 'gi'), '')
      if (initials.length >= 2) {
        const dotted = initials.split('').join('\\.?')
        out = out.replace(new RegExp(String.raw`(?:^|${SEP})${dotted}\.?(?=${SEP}|$)`, 'gi'), '')
      }
      return out
        // Parenthesised second mention (RED 811 L5):
        // "(Holy Cross)" strips to a stray ")" - an empty
        // bracket pair or a standalone closing bracket
        // left behind goes too, while a bracketed tail
        // that still holds words ("Band (U12)") keeps
        // its shape.
        .replace(/\(\s*\)|\[\s*\]/g, '')
        .replace(/(^|\s)[)\]](?=\s|$)/g, '$1')
        .replace(/\s+/g, ' ')
        .replace(/\s+([)\]])/g, '$1')
        .trim()
    }
    const extracted = extractFrom(split) ?? extractFrom(cleanSplit)
    if (extracted) {
      const tail = stripTailInstitutions(extracted[3] ?? '', headInitials(extracted[1] ?? ''))
      return `the school ${capitaliseWord(extracted[2])}${tail ? ` ${tail}` : ''}`
    }
    const generaliseFrom = (value: string) => value.replace(
      new RegExp(String.raw`^(?:the${SEP})?${HEAD_SEP}(?:['’]s|['’]|s)?${SEP}(?:illawarra${SEP})?`, 'i'),
      'the school ')
    const generalised = generaliseFrom(split)
    if (generalised !== split) return stripTailInstitutions(generalised)
    const generalisedClean = generaliseFrom(cleanSplit)
    // Fail closed (RED 808 L2): judged a school team but
    // the institution could not be extracted — withhold the
    // name behind the generic form, never return it raw.
    return generalisedClean === cleanSplit ? 'the school' : stripTailInstitutions(generalisedClean)
  }
  if (schoolContentTreatment({ organiserName: joined })) {
    const redacted = redactSchoolNames(joined)
    // Fail closed (RED 808 L2): judged, but redaction left
    // the name untouched — the generic form, never raw.
    return redacted === joined ? 'the school' : redacted
  }
  return joined
}

/** Ingested listings pass through. Community listings hide the street unless the organiser opted in, and school listings always do. */
export function redactCommunityPublic<T extends {
  title?: string | null
  organiserName?: string | null
  communityKey?: string | null
  locationVisibility?: string | null
  venueName?: string | null
  venueAddress?: string | null
  suburb?: string | null
  latitude?: number | null
  longitude?: number | null
  description?: string | null
  imageUrl?: string | null
  childrenInImage?: boolean | null
  imageKidSafe?: boolean | null
  communityFlags?: string[] | null
  organiserUrl?: string | null
  ticketUrl?: string | null
  sourceUrl?: string | null
  source?: string | null
  sources?: string[] | null
  orgName?: string | null
  price?: string | null
  priceNote?: string | null
  galleryUrls?: string[] | null
  accessibilityInfo?: string | null
  ageRestriction?: string | null
  transportInfo?: string | null
  sourceEditUrl?: string | null
  seriesKey?: string | null
  promoterId?: string | null
  venueId?: string | null
  dedupeHash?: string | null
  duplicateOfId?: string | null
  statusSource?: string | null
  materialConflict?: string | null
  templateKey?: string | null
  submissionState?: string | null
  approvalState?: string | null
  imageAssetId?: string | null
  hidden?: boolean | null
  moderationStatus?: string | null
  deletedAt?: Date | string | null
}>(ev: T): T {
  // Flags judge on their own, communityKey or not (RED #787 M4): a
  // row whose key was cleared but whose SCHOOL / CHILDREN_IMAGE
  // flags or childrenInImage survive is still a school/children
  // row, and an ingested row with none of these passes untouched.
  const flags = ev.communityFlags ?? []
  // Content-school (RED #789 H-B): a listing sited at a Primary/
  // College/Academy/preschool/kindergarten by its own venue,
  // address, organiser, title or site copy gets the school
  // treatment (suburb-only, centroid/no pin, kid-safe image gate)
  // even with no school section or flag. A mere beneficiary
  // mention at a named pub does not (schoolContentTreatment).
  const contentSchool = schoolContentTreatment({
    section: ev.communityKey, title: ev.title, description: ev.description,
    venueName: ev.venueName, address: ev.venueAddress, organiserName: ev.organiserName,
  })
  const school = isSchoolSection(ev.communityKey) || flags.includes('SCHOOL') || flags.includes('SCHOOL_ADDRESS') || contentSchool
  const gated = !!ev.communityKey || school || flags.includes('SCHOOL_IMAGE') || flags.includes('CHILDREN_IMAGE')
    || !!ev.childrenInImage || ev.locationVisibility === 'SUBURB'
  if (!gated) return ev
  const precise = !school && ev.locationVisibility === 'PRECISE'
  const next: T = { ...ev }
  if (!precise) {
    next.venueAddress = null
    next.latitude = null
    next.longitude = null
    if (looksLikeStreetAddress(next.venueName)) next.venueName = ev.suburb || 'Neighbourhood spot'
    if (typeof next.description === 'string') next.description = stripStreetAddresses(next.description)
  }
  if (school) {
    next.venueAddress = null
    next.latitude = null
    next.longitude = null
    next.locationVisibility = 'SUBURB'
    // The school's own name is the address in words (RED #788 M7):
    // a redacted school row generalises its venue name to the
    // suburb, whatever form the stored name took.
    if (next.venueName) next.venueName = ev.suburb || 'Neighbourhood spot'
    if ('organiserName' in next) next.organiserName = null
    if ('orgName' in next) next.orgName = null
    // Title, links, source and price can each carry the school's
    // name/host in words (RED #790 H1): title/price redact,
    // organiser/ticket/source links withhold whole (their host
    // is the institution), source generalises.
    if (typeof next.title === 'string') next.title = redactSchoolNames(stripStreetAddresses(next.title))
    if ('organiserUrl' in next) next.organiserUrl = null
    if ('ticketUrl' in next) next.ticketUrl = null
    if ('sourceUrl' in next) next.sourceUrl = null
    if ('source' in next && typeof next.source === 'string') next.source = ev.communityKey ? 'community' : null
    if ('sources' in next && Array.isArray(next.sources)) next.sources = ev.communityKey ? ['community'] : []
    if (typeof next.price === 'string') next.price = redactSchoolNames(stripStreetAddresses(next.price))
    if (typeof next.priceNote === 'string') next.priceNote = redactSchoolNames(stripStreetAddresses(next.priceNote))
    if (typeof next.description === 'string') next.description = redactSchoolNames(stripStreetAddresses(next.description))
    // Detail-door fields (RED 791 H-C): gallery pictures are the
    // school's pictures, accessibility/transport/age copy can
    // name the site/street, and source-edit/series/promoter/
    // venue/dedupe identifiers link straight back to the
    // institution record — none ride a school payload.
    if ('galleryUrls' in next) next.galleryUrls = []
    if (typeof next.accessibilityInfo === 'string') next.accessibilityInfo = redactSchoolNames(stripStreetAddresses(next.accessibilityInfo))
    if (typeof next.transportInfo === 'string') next.transportInfo = redactSchoolNames(stripStreetAddresses(next.transportInfo))
    if (typeof next.ageRestriction === 'string') next.ageRestriction = redactSchoolNames(stripStreetAddresses(next.ageRestriction))
    if ('sourceEditUrl' in next) next.sourceEditUrl = null
    if ('seriesKey' in next) next.seriesKey = null
    if ('promoterId' in next) next.promoterId = null
    if ('venueId' in next) next.venueId = null
    if ('dedupeHash' in next) next.dedupeHash = null
    if ('statusSource' in next && typeof next.statusSource === 'string') next.statusSource = redactSchoolNames(next.statusSource)
    if ('materialConflict' in next) next.materialConflict = null
    if ('templateKey' in next) next.templateKey = null
    // Internal judgement identifiers/state never ride a school
    // payload (RED 792 H2): the image asset hash, duplicate and
    // submission/approval/moderation/deleted state are pipeline
    // facts, not public copy.
    if ('imageAssetId' in next) next.imageAssetId = null
    if ('duplicateOfId' in next) next.duplicateOfId = null
    if ('submissionState' in next) next.submissionState = null
    if ('approvalState' in next) next.approvalState = null
    if ('hidden' in next) next.hidden = false
    if ('moderationStatus' in next) next.moderationStatus = null
    if ('deletedAt' in next) next.deletedAt = null
    if ('statusSource' in next) next.statusSource = null
  }
  const flaggedImage = flags.includes('SCHOOL_IMAGE') || flags.includes('CHILDREN_IMAGE')
  if (ev.childrenInImage || flaggedImage || (school && !ev.imageKidSafe)) {
    next.imageUrl = null
    if ('galleryUrls' in next) next.galleryUrls = []
  }
  return next
}

const PRIVATE_EVENT_KEYS = ['contactEmail', 'submitIpHash', 'manageTokenHash', 'emailVerifiedAt', 'communityFlags'] as const

/** Fields that must never reach a public JSON payload. */
export function omitCommunitySecrets<T extends Record<string, unknown>>(ev: T): T {
  const next = { ...ev }
  for (const key of PRIVATE_EVENT_KEYS) delete next[key]
  return next
}

/**
 * The gate fields themselves never ride a public payload: they state
 * why a street address or picture was withheld (children in the
 * photo, school flags, suburb-only visibility). communityKey stays —
 * the website card reads it to choose holding art for an imageless
 * community listing, and it names only the public section.
 */
export function opaqueSeriesKey(seriesKey: string | null | undefined): string | null {
  if (!seriesKey) return null
  if (seriesKey.startsWith('s-')) return seriesKey
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < seriesKey.length; i++) {
    hash ^= BigInt(seriesKey.charCodeAt(i))
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return `s-${hash.toString(16).padStart(16, '0')}`
}

/** Known listing-source slugs (RED 796 M1): the only values a
 * status-source label may carry verbatim. Mirrors lib/quality
 * SOURCES plus the internal doors that stamp statusSource. */
export const KNOWN_SOURCE_SLUGS = new Set([
  'promoter', 'cityofsydney', 'brisbanecouncil', 'frontier', 'curated',
  'ticketmaster', 'humanitix', 'moshtix', 'oztix', 'ticketek', 'eventbrite',
  'trybooking', 'stickytickets', 'universe', 'dice', 'facebook',
  'community', 'organiser', 'venue', 'local', 'admin', 'ops', 'system',
])

export function stripCommunityGateFields<T extends Record<string, unknown>>(ev: T): T {
  const next = { ...ev } as Record<string, unknown>
  delete next.locationVisibility
  delete next.childrenInImage
  delete next.imageKidSafe
  delete next.communityFlags
  // Homepage/detail payload family (RED 793 M1): internal
  // duplicate/status-source/series/source identifiers never
  // ride. The client keeps only what it renders: a status
  // attribution label, an opaque series key for saved-series
  // matching, and no raw source slug.
  delete next.duplicateOfId
  if ('statusSource' in next) {
    // Label allowlist (RED 795 M1): only a source slug rides;
    // free text (a school/street name in statusSource) is
    // redacted to a generic attribution, never copied raw.
    // True allowlist (RED 796 M1): a slug-shaped school name
    // ('riverside-primary-school') is free text in slug form,
    // not a source. Only known source slugs ride; anything
    // else is the generic attribution.
    next.statusSourceLabel = typeof next.statusSource === 'string' && KNOWN_SOURCE_SLUGS.has(next.statusSource.toLowerCase().replace(/[^a-z0-9]/g, ''))
      ? next.statusSource.toLowerCase().replace(/[^a-z0-9]/g, '')
      : typeof next.statusSource === 'string' && next.statusSource ? 'a listing site' : null
    delete next.statusSource
  }
  if ('seriesKey' in next) next.seriesKey = opaqueSeriesKey(next.seriesKey as string | null)
  delete next.source
  delete next.sources
  return next as T
}

/** A stored imageUrl that is only whitespace is no image at all. */
export function hasStoredImage(imageUrl: string | null | undefined): boolean {
  return typeof imageUrl === 'string' && imageUrl.replace(/\s/g, '').replace(INVISIBLE_CHARS, '').length > 0
}

const HELD_BACK_TITLE_TEXT =
  /^(?:test(?:[\s\-:]|$)|qa[\s\-:]test(?:[\s\-:]|$))|test[\s\-:]test|private[\s\-:]event/i

/** Held-back/private judgement on a title in hand, normalised (M7). */
export function titleHeldBack(title: string | null | undefined): boolean {
  const raw = title ?? ''
  // Bracket markers (RED 805 M1): the shared grammar in
  // lib/title-judgement judges [qa]/[test]/[model pending]
  // wherever positioned on the raw title, because
  // normalisation strips the brackets — the old normalised
  // "[model" arm was dead and unconfirmed-model rows were
  // reachable by id through every JS-only door.
  if (bracketMarkerHeldBack(raw)) return true
  // QA-fixture titles (RED 808 M2), same grammar as the SQL
  // arms, so the detail/image/saved doors hold the fixture
  // row the board arms hold.
  if (qaFixtureHeldBack(raw)) return true
  const normalised = normaliseTitleForJudgement(raw)
  const separatorVariant = normaliseTitleSeparatorVariant(raw)
  return HELD_BACK_TITLE_TEXT.test(normalised)
    || HELD_BACK_TITLE_TEXT.test(separatorVariant)
    || heldBackTitle(raw)
}

/**
 * The PUBLIC_EVENT_AND judgement for a row already in hand (the
 * image door reads one event by id, where no query filter ran):
 * deleted, unapproved, hidden, in-review and held-back/private
 * titles are not public, exactly as the query arms judge them.
 */
export function isPublicEventRow(ev: {
  title?: string | null
  deletedAt?: Date | string | null
  approvalState?: string | null
  hidden?: boolean | null
  moderationStatus?: string | null
  status?: string | null
  duplicateOfId?: string | null
} | null | undefined): boolean {
  if (!ev || ev.deletedAt) return false
  if (ev.approvalState && ev.approvalState !== 'APPROVED') return false
  if (isHiddenFromPublic(ev)) return false
  if (isCancelledStatus(ev.status) || ev.duplicateOfId) return false
  return !titleHeldBack(ev.title)
}

/**
 * The shaping half of the shared judgement: drop every row the
 * query arms cannot judge in SQL (held-back/private titles) and,
 * where the select carried them, cancelled/duplicate rows too.
 * Rows whose select omitted status/duplicateOfId are judged on
 * title alone here — their query must carry PUBLIC_DISCOVERY_AND.
 */
export function filterPublicEventRows<T extends Parameters<typeof isPublicEventRow>[0]>(rows: T[]): T[] {
  return rows.filter((row) => isPublicEventRow(row))
}

/**
 * Whether a saver's own saved row must collapse to a tombstone:
 * deleted, unapproved, hidden/in-review, held-back/private
 * title, cancelled or duplicate (RED #788 H3 declared — no
 * status history proves a save was made while public).
 */
/**
 * Date eligibility for a public list that must include ongoing
 * runs: upcoming rows, plus a multi-day run still inside its span
 * (endsAt in future bounded by endDate, or a null-endsAt span
 * reaching the floor). A future endsAt alone never resurrects an
 * ancient row. `floor` is the earliest relevant city today.
 */
export function publicSpanEligibility(floor: Date, now = new Date()) {
  // Ancient bound (RED #788 Low): a span that started more than
  // 400 days before the floor is not an ongoing run however far
  // its endDate/endsAt reaches — a stale row with a far-future
  // end must not ride every upcoming list forever.
  const earliestStart = new Date(floor.getTime() - 400 * 86_400_000)
  return {
    OR: [
      { date: { gte: floor }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
      {
        endsAt: { gt: now },
        date: { gte: earliestStart },
        OR: [{ endDate: { gte: floor } }, { endDate: null, date: { gte: floor } }],
      },
      { endsAt: null, endDate: { gte: floor }, date: { gte: earliestStart } },
    ],
  }
}

/**
 * Address-match arm for search (RED #788 M5): a raw venueAddress
 * may only match a search word when the row's address is public —
 * a community/school/suburb-only row's stored street must not be
 * findable by typing it, however the payload redacts it.
 */
const likeSafe = (value: string) => value.normalize('NFKC').replace(/[%_\\]/g, ' ').trim() || '\u0000no-match'
export function publicAddressMatch(contains: string) {
  return {
    AND: [
      { venueAddress: { contains: likeSafe(contains), mode: 'insensitive' as const } },
      { communityKey: null },
      { OR: [{ locationVisibility: null }, { locationVisibility: { not: 'SUBURB' } }] },
      // Every gate flag, not just the address pair (RED #789 M-C):
      // a SCHOOL_IMAGE / CHILDREN_IMAGE row is a school/children
      // row whose street is withheld with its picture.
      { NOT: { communityFlags: { hasSome: ['SCHOOL', 'SCHOOL_ADDRESS', 'SCHOOL_IMAGE', 'CHILDREN_IMAGE'] } } },
      { childrenInImage: false },
    ],
  }
}

/**
 * Description-match arm (RED #789 M-C): raw description text may
 * only match a search word where the description itself is
 * public — a suburb-only/school/children row's stored street or
 * school name in copy must not be findable by typing it, however
 * the payload strips it. Community PRECISE rows publish their
 * description, so they keep matching; school-flagged rows do not.
 */
/**
 * Oracle term list GENERATED from the shared school lists
 * (RED 797 M-b): every saint (st/saint/camel-joined), every
 * bare institution, every suffix term and spelling variant
 * judgement knows — kinder, child-care, spaced acronyms
 * (o s h c / e l c), StJoseph, steiner/waldorf, k-12/p-12.
 * The parity test fails if a judged term lacks an entry here
 * or a redaction arm.
 *
 * Perf (RED 797 M-b, measured): the old arm ran this list as
 * ~52 terms × 4 fields = 208 unindexed ILIKE contains per
 * search word (up to 12 words); Ask "school fete" took ~11.4s
 * warm on production and board search ~11–18s cold. Generating
 * the full list into SQL would have made it ~756 arms/word.
 * Instead: SQL is the pre-filter (description contains + the
 * cheap flag/visibility gates below) and the JS oracle hold
 * (publicSearchWordsMatch on the PRESENTED row, applied by
 * board shaping and Ask) is the judgement — a word that only
 * matched raw/redacted copy never returns the row, so its
 * presence confirms nothing typed. Board gathers exactly
 * (total after the hold); Ask over-fetches chunks past held
 * rows so they cannot starve the candidate pool. Final
 * inclusion equivalence with the old SQL forest is proven by
 * the generated-corpus parity test in lib/red797.test.ts,
 * with one declared refinement: a word present in the
 * PRESENTED copy (e.g. "school" in "the school Fete") may
 * now return the row — it confirms only public copy.
 */
export const SCHOOL_SQL_TERMS: string[] = [
  ...SCHOOL_SUFFIX_TERMS,
  'pre-school', 'pre school', 'child care', 'child-care',
  'day care', 'day-care', 'o.s.h.c', 'o s h c', 'o.o.s.h',
  'b.a.s.c', 'b a s c', 'e.l.c', 'e l c',
  'out of school hours', 'outside school hours',
  'before and after', 'before-after', 'before & after',
  'early learning', 'vacation care',
  'junior school', 'middle school', 'senior school',
  'k-12', 'p-12', 'k12', 'p12',
  'our lady', 'p&c', 'p & c', 'pandc',
  'parents and citizens', 'parents & citizens',
  ...SCHOOL_BARE_INSTITUTIONS,
  ...SCHOOL_SAINT_NAMES.flatMap((name) => [`st ${name}`, `saint ${name}`, `st${name}`, `st. ${name}`]),
]

export function publicDescriptionMatch(contains: string) {
  const arm = { description: { contains: likeSafe(contains), mode: 'insensitive' as const } }
  const noSchoolFlags = { NOT: { communityFlags: { hasSome: ['SCHOOL', 'SCHOOL_ADDRESS', 'SCHOOL_IMAGE', 'CHILDREN_IMAGE'] } } }
  return {
    AND: [
      arm,
      noSchoolFlags,
      { childrenInImage: false },
      {
        OR: [
          { communityKey: null, OR: [{ locationVisibility: null }, { locationVisibility: { not: 'SUBURB' } }] },
          { communityKey: { not: null }, locationVisibility: 'PRECISE', NOT: { communityKey: 'school-fundraisers' } },
        ],
      },
    ],
  }
}

/**
 * Venue-name match arm (RED #789 M-C): a school row's venue name
 * is generalised to the suburb in every payload, so the stored
 * school name must not match search either. Non-school venue
 * names are public and keep matching.
 */
export function publicVenueMatch(contains: string) {
  return {
    AND: [
      { venueName: { contains: likeSafe(contains), mode: 'insensitive' as const } },
      { NOT: { communityFlags: { hasSome: ['SCHOOL', 'SCHOOL_ADDRESS', 'SCHOOL_IMAGE', 'CHILDREN_IMAGE'] } } },
      { OR: [{ communityKey: null }, { NOT: { communityKey: 'school-fundraisers' } }] },
    ],
  }
}

/**
 * Post-match search-oracle hold (RED #790 H2): SQL arms match
 * raw title/description/venue/address, but a content-school
 * row publishes none of those in raw form. A search word that
 * only matched a redacted field must not return the row —
 * its presence would confirm the school name/street typed.
 * The row in hand here is the PRESENTED (redacted) row; every
 * word must be findable in its public fields (title, suburb,
 * city, category, tags, public venue/address/description).
 */
/** Search words as SQL may see them (RED 795 M2/M8): LIKE
 * wildcards (% _ \) never ride a contains arm, single-char
 * words are real words, and punctuation-only input is no word. */
export const PUBLIC_SEARCH_WORD_CAP = 12
export function publicSearchWords(search: string): string[] {
  // Accent-fold (RED 796 Low): café is the word cafe, not caf.
  // Cap raised to a declared 12 and signalled by
  // publicSearchWordsTruncated so a longer ask is never
  // silently narrowed.
  return search.normalize('NFKC').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
    .slice(0, PUBLIC_SEARCH_WORD_CAP)
}
export function publicSearchWordsTruncated(search: string): boolean {
  return search.normalize('NFKC').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean).length > PUBLIC_SEARCH_WORD_CAP
}

export function publicSearchWordsMatch(row: {
  title?: string | null; suburb?: string | null; city?: string | null
  category?: string | null; subTags?: string[] | null
  venueName?: string | null; venueAddress?: string | null; description?: string | null
}, words: string[]): boolean {
  // Tokenisation (RED 792 H3 + false positives): a multiword
  // suburb ("Bondi Junction") is its words, accents fold
  // ("Café" = "cafe") and apostrophes join ("O'Connor" =
  // "oconnor", "O’Connor" likewise) on BOTH sides, so a
  // legitimate place search is not held by spelling.
  const tokens = (value: string | null | undefined): string[] =>
    (value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/['’]/g, '')
      .split(/[^a-z0-9]+/).filter(Boolean)
  const required = words.flatMap((w) => tokens(w)).filter((w) => w.length >= 1)
  if (!required.length) return true
  const presented = new Set([
    ...tokens(row.title), ...tokens(row.suburb), ...tokens(row.city),
    ...tokens(row.category), ...(row.subTags ?? []).flatMap(tokens),
    ...tokens(row.venueName), ...tokens(row.venueAddress), ...tokens(row.description),
  ])
  // Prefix oracle tightened (RED 792 H3): a prefix may only
  // complete a place/tag token (suburb, city, category, sub-tag)
  // — never a title/venue/description token, where completing
  // "riversi…" would confirm a redacted school's name a
  // keystroke at a time. Exact whole tokens match anywhere.
  const placeTokens = new Set([
    ...tokens(row.suburb), ...tokens(row.city), ...tokens(row.category),
    ...(row.subTags ?? []).flatMap(tokens),
  ])
  return required.every((word) => {
    if (presented.has(word)) return true
    return word.length >= 4 && [...placeTokens].some((token) => token.startsWith(word) && token.length - word.length <= 2)
  })
}

/**
 * Presented-suburb match (RED 793 M2): the asked suburb must be
 * the presented suburb, or the location tail of the presented
 * address/venue ("12 Smith St, Bondi Junction NSW", "Hall,
 * Bondi") — never a business-name phrase ("Bondi Junction
 * Hotel" in another suburb), never a prefix of a longer suburb
 * name ("Bondi" for Bondi Junction), and an empty ask matches
 * nothing.
 */
export function presentedSuburbMatches(row: {
  suburb?: string | null; venueName?: string | null; venueAddress?: string | null
}, suburb: string): boolean {
  const fold = (v: string | null | undefined) => (v ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
  const want = fold(suburb)
  if (!want) return false
  if (fold(row.suburb) === want) return true
  // Location tail only (RED 795 M2): the suburb must be the
  // comma-separated location segment, or follow a street
  // suffix in an address — never the tail of a venue/business
  // name ("Hotel Bondi" in Waverley is not in Bondi).
  const stripTail = (tokens: string[]) => {
    while (tokens.length && /^(nsw|vic|qld|sa|wa|tas|nt|act|australia|\d{4})$/.test(tokens[tokens.length - 1])) tokens.pop()
    return tokens
  }
  const segmentMatches = (value: string | null | undefined) => {
    if (!value) return false
    const segments = value.split(',')
    if (segments.length < 2) return false
    return stripTail(fold(segments[segments.length - 1]).split(' ').filter(Boolean)).join(' ') === want
      || (segments.length > 2 && stripTail(fold(segments[segments.length - 2]).split(' ').filter(Boolean)).join(' ') === want
        && /^(nsw|vic|qld|sa|wa|tas|nt|act|australia|\d{4})(\s|$)/.test(fold(segments[segments.length - 1])))
  }
  const addressTail = () => {
    const tokens = stripTail(fold(row.venueAddress).split(' ').filter(Boolean))
    const suffixAt = tokens.map((t, i) => (/^(st|street|rd|road|ave|avenue|pde|parade|dr|drive|way|cres|crescent|cl|close|lane|ln|tce|terrace|pl|place|blvd|boulevard|circuit|cct|hwy|highway|esplanade|esp|walk|row|square|sq)$/.test(t) ? i : -1))
      .filter((i) => i >= 0).pop()
    return suffixAt !== undefined && tokens.slice(suffixAt + 1).join(' ') === want
  }
  return segmentMatches(row.venueAddress) || addressTail() || segmentMatches(row.venueName)
}

export function savedRowTombstoned(ev: {
  title?: string | null
  deletedAt?: Date | string | null
  approvalState?: string | null
  hidden?: boolean | null
  moderationStatus?: string | null
  status?: string | null
  duplicateOfId?: string | null
} | null | undefined): boolean {
  if (!ev || ev.deletedAt) return true
  if (ev.approvalState && ev.approvalState !== 'APPROVED') return true
  if (isHiddenFromPublic(ev)) return true
  // Cancelled/duplicate tombstone too (RED #788 H3, declared): no
  // stored fact proves a save was made while the row was public
  // (there is no status history), so a never-public row must never
  // read in full through an any-id save — and the same tombstone
  // covers the legitimately-saved-then-cancelled row. The saver
  // keeps the save's place and timing; the listing's details stay
  // behind the public judgement.
  if (isCancelledStatus(ev.status) || ev.duplicateOfId) return true
  return titleHeldBack(ev.title)
}

/**
 * Whether this row's picture may be served/shown publicly: the row
 * is public AND its image survives community redaction AND a real
 * imageUrl is stored. An asset/display derivative without a stored
 * imageUrl is the redacted/absent picture itself, never a way back
 * to it (asset-only rows are imageless everywhere).
 */
export function publicImageAllowed(ev: Parameters<typeof isPublicEventRow>[0] & {
  status?: string | null
  duplicateOfId?: string | null
  communityKey?: string | null
  locationVisibility?: string | null
  venueName?: string | null
  venueAddress?: string | null
  suburb?: string | null
  latitude?: number | null
  longitude?: number | null
  description?: string | null
  imageUrl?: string | null
  childrenInImage?: boolean | null
  imageKidSafe?: boolean | null
  communityFlags?: string[] | null
} | null | undefined): boolean {
  if (!ev || !isPublicEventRow(ev)) return false
  return hasStoredImage(redactCommunityPublic(ev).imageUrl)
}

export function listingCta(ev: {
  id?: string | null
  title?: string | null
  ticketUrl?: string | null
  organiserUrl?: string | null
  communityKey?: string | null
  source?: string | null
}): { href: string; label: 'Get Tickets' | 'More Info'; external: boolean } | null {
  const community = !!(ev.communityKey || ev.source === 'community')
  // Stored links leave only through the shared website judgement
  // (RED #789 M-F): no raw-http fallback (credentials, private
  // hosts, odd ports rode it) and no site-relative stored path
  // (a stored /\host or /admin shape is not a first-party link;
  // the only internal href is the generated own-event path).
  const plain = (raw: string) => {
    const trimmed = raw.trim()
    if (!/^https?:\/\//i.test(trimmed)) return ''
    const safe = safeHttpUrl(trimmed)
    if (!safe) return ''
    return stripTrackingParams(safe) ?? safe
  }
  const ticket = plain(ev.ticketUrl ?? '')
  const site = plain(ev.organiserUrl ?? '')
  const own = ev.id ? eventPath({ id: ev.id, title: ev.title }) : ''
  // Ticket label needs a ticket path (RED 795 M9): a seller
  // homepage/login/search path is More Info, not Get Tickets.
  const ticketPathOk = (url: string) => {
    try {
      const path = new URL(url).pathname.toLowerCase()
      return path.length > 1 && !/^\/(login|signin|sign-in|signup|search|home|about|help|account)(\/|$)/.test(path)
    } catch { return false }
  }
  if (ticket && isTicketHost(ticket) && ticketPathOk(ticket)) return { href: ticket, label: 'Get Tickets', external: true }
  // Untrusted subdomain of a ticket host (RED 793 M9): the
  // plain arm must not re-grant Get Tickets trust.
  if (ticket && isUntrustedTicketSubdomain(ticket)) return { href: ticket, label: 'More Info', external: true }
  if (community) {
    const href = ticket || site || own
    if (!href) return null
    return { href, label: 'More Info', external: /^https?:\/\//i.test(href) }
  }
  // Get Tickets is a seller-host trust label (RED 796 M6): a
  // ticket-like path on an unknown host is More Info, however
  // it is spelled — the link still rides, the label is honest.
  if (ticket) return { href: ticket, label: 'More Info', external: true }
  if (site) return { href: site, label: 'More Info', external: true }
  return null
}

export interface CommunityInput {
  title: string
  communityKey: CommunityKey
  description: string
  suburb: string
  city: string
  startDate: string
  startTime: string
  endTime: string | null
  endDate: string | null
  recurrence: CommunityRecurrence
  recurUntil: string | null
  placeName: string | null
  streetAddress: string | null
  showPrecise: boolean
  organiserName: string
  contactEmail: string
  websiteUrl: string | null
  isFree: boolean
  priceNote: string | null
  imageUrl: string | null
  childrenInImage: boolean
  imageKidSafe: boolean
  locationVisibility: 'SUBURB' | 'PRECISE'
  boardCategory: string
  subTags: string[]
}

export interface CommunityDecision {
  input: CommunityInput
  flags: string[]
  review: boolean
  /** Street text the organiser typed for a school. Kept off the listing. */
  droppedSchoolAddress: boolean
}

const clean = (value: unknown, max: number) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

export function spamSignals(title: string, description: string, filledMs: number | null): string[] {
  const flags: string[] = []
  const text = `${title} ${description}`
  if (filledMs !== null && filledMs >= 800 && filledMs < 4000) flags.push('FAST')
  if ((text.match(/https?:\/\//g) ?? []).length > 2) flags.push('SPAM')
  if (title.length > 12 && title === title.toUpperCase() && /[A-Z]/.test(title)) flags.push('SPAM')
  if (/(.)\1{6,}/.test(text)) flags.push('SPAM')
  if (/\b(whatsapp|telegram|dm me|text me on)\b/i.test(text) && /\+?\d[\d\s]{8,}/.test(text)) flags.push('SPAM')
  return [...new Set(flags)]
}

/**
 * Validates a community submission.
 * `now` is injectable so tests do not depend on the clock.
 */
export function parseCommunity(body: Record<string, unknown>, now = new Date()): { error: string } | CommunityDecision {
  if (clean(body.company, 80)) return { error: 'That listing could not be accepted.' }
  const communityKey = clean(body.communityKey, 40)
  const section = sectionByKey(communityKey)
  if (!section) return { error: 'Pick a community category to get started.' }
  const title = clean(body.title, 100)
  const description = String(body.description ?? '').trim().slice(0, 1500)
  const city = clean(body.city, 40)
  const suburb = clean(body.suburb, 60)
  if (title.length < 5) return { error: 'Please give it a title of at least 5 characters.' }
  if (description.length < 20) return { error: 'Please tell people what’s on, in at least a sentence.' }
  if (!CITIES.some((c) => c.name === city)) return { error: 'Pick a city we cover.' }
  if (suburb.length < 2) return { error: 'Add the suburb so neighbours can find it.' }
  if (looksLikeStreetAddress(suburb)) return { error: 'Pop the suburb in that box, not the street address.' }

  const tz = CITIES.find((c) => c.name === city)!.tz
  const today = todayIn(tz, now)
  if (!isDateStr(body.startDate)) return { error: 'When are we going out? Please add a date.' }
  const startDate = body.startDate
  if (startDate < today) return { error: 'That date has already packed up. Pick today or a day ahead.' }
  if (diffDays(today, startDate) > COMMUNITY_MAX_AHEAD_DAYS) return { error: 'Listings can go up to a year ahead.' }
  if (!isTimeStr(body.startTime)) return { error: 'Add a start time.' }
  const endTime = body.endTime ? clean(body.endTime, 5) : ''
  if (endTime && !isTimeStr(endTime)) return { error: 'That finish time doesn’t look right.' }
  if (endTime && endTime <= body.startTime) return { error: 'The finish time needs to be after the start.' }

  const recurrence = clean(body.recurrence, 20) || 'NONE'
  if (!isCommunityRecurrence(recurrence)) return { error: 'Pick how often it runs.' }
  let endDate: string | null = null
  let recurUntil: string | null = null
  if (recurrence === 'NONE') {
    if (body.endDate && isDateStr(body.endDate) && body.endDate > startDate) {
      if (diffDays(startDate, body.endDate) >= COMMUNITY_MAX_SPAN_DAYS) return { error: `A one-off listing can run for up to ${COMMUNITY_MAX_SPAN_DAYS} days.` }
      endDate = body.endDate
    }
  } else {
    const cap = addDaysStr(startDate, COMMUNITY_MAX_RECUR_DAYS)
    recurUntil = body.recurUntil && isDateStr(body.recurUntil) ? (body.recurUntil < cap ? body.recurUntil : cap) : cap
    if (recurUntil < startDate) return { error: 'The repeat-until date is before the first date.' }
  }

  const contactEmail = clean(body.contactEmail, 200).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) return { error: 'Add a real contact email. It stays off the public page and we use it to send your code.' }
  const organiserName = clean(body.organiserName, 80)
  if (organiserName.length < 2) return { error: 'Add the name that should appear on the listing.' }
  let websiteUrl: string | null = clean(body.websiteUrl, 300) || null
  if (websiteUrl) {
    websiteUrl = safeWebsiteUrl(websiteUrl)
    if (!websiteUrl) return { error: 'That website link doesn’t look right.' }
  }
  if (body.isPublic !== true) return { error: 'Confirm this is open to the public. Private gatherings stay off VibePeep.' }

  const text = normaliseTitleForJudgement(`${title} ${description}`)
  if (PRIVATE.test(text)) return { error: 'VibePeep community listings are for things neighbours can actually turn up to. Private or invitation-only gatherings can’t be listed.' }
  if (BANNED.test(text) || WEAPONS.test(text)) return { error: 'This listing includes something we can’t publish.' }

  const startedAt = typeof body.startedAt === 'number' ? body.startedAt : null
  const filledMs = startedAt && startedAt < now.getTime() && now.getTime() - startedAt < 86_400_000 ? now.getTime() - startedAt : null
  if (filledMs !== null && filledMs < 800) return { error: 'That was a bit too speedy. Give the form another go.' }

  const school = isSchoolSection(section.key)
  const placeName = clean(body.placeName, 120) || null
  let streetAddress = clean(body.streetAddress, 160) || null
  const showPrecise = body.showPrecise === true && !school
  const flags = spamSignals(title, description, filledMs)
  let droppedSchoolAddress = false
  if (school && (streetAddress || (placeName && looksLikeStreetAddress(placeName)) || looksLikeStreetAddress(description))) {
    flags.push('SCHOOL_ADDRESS')
    droppedSchoolAddress = true
    streetAddress = null
  }
  if (school) flags.push('SCHOOL')
  const storedDescription = school ? stripStreetAddresses(description) : description

  const childrenInImage = body.childrenInImage === true
  const imageKidSafe = body.imageKidSafe === true && !childrenInImage
  const imageUrl = clean(body.imageUrl, 500) || null
  if (imageUrl && body.imageRights !== true) return { error: 'Confirm you can use that photo, or remove it.' }
  if (childrenInImage) flags.push('CHILDREN_IMAGE')
  if (school && imageUrl && !imageKidSafe) flags.push('SCHOOL_IMAGE')

  const safePlace = placeName && !looksLikeStreetAddress(placeName) ? placeName : null
  const optedStreet = streetAddress || (placeName && looksLikeStreetAddress(placeName) ? placeName : null)
  const locationVisibility: 'SUBURB' | 'PRECISE' = !school && showPrecise && optedStreet && looksLikeStreetAddress(optedStreet) ? 'PRECISE' : 'SUBURB'
  if (body.showPrecise === true && school) flags.push('SCHOOL_ADDRESS')

  const review = flags.some((f) => f === 'SCHOOL' || f === 'SCHOOL_ADDRESS' || f === 'SCHOOL_IMAGE' || f === 'CHILDREN_IMAGE' || f === 'SPAM' || f === 'FAST')
  return {
    input: {
      title,
      communityKey: section.key,
      description: storedDescription,
      suburb,
      city,
      startDate,
      startTime: body.startTime,
      endTime: endTime || null,
      endDate: recurrence === 'NONE' ? endDate : recurUntil,
      recurrence,
      recurUntil,
      placeName: safePlace,
      streetAddress: locationVisibility === 'PRECISE' ? optedStreet : null,
      showPrecise,
      organiserName,
      contactEmail,
      websiteUrl,
      isFree: body.isFree !== false,
      priceNote: clean(body.priceNote, 80) || null,
      imageUrl,
      childrenInImage,
      imageKidSafe,
      locationVisibility,
      boardCategory: section.boardCategory,
      subTags: [...section.subTags],
    },
    flags: [...new Set(flags)],
    review,
    droppedSchoolAddress,
  }
}

export function overRateLimit(recentCount: number): boolean {
  return recentCount >= COMMUNITY_RATE_LIMIT
}

export function moderationResult(action: 'approve' | 'reject' | 'remove' | 'hold'): {
  approvalState: 'APPROVED' | 'REJECTED' | 'REMOVED' | 'PENDING'
  softDelete: boolean
  audit: 'APPROVE' | 'REJECT' | 'REMOVE' | 'HOLD'
} {
  switch (action) {
    case 'approve':
      return { approvalState: 'APPROVED', softDelete: false, audit: 'APPROVE' }
    case 'reject':
      return { approvalState: 'REJECTED', softDelete: false, audit: 'REJECT' }
    case 'remove':
      return { approvalState: 'REMOVED', softDelete: true, audit: 'REMOVE' }
    default:
      return { approvalState: 'PENDING', softDelete: false, audit: 'HOLD' }
  }
}

/**
 * Whether a moderation 'remove' is the removal that notifies the poster
 * (the P5 mail). Due only when the listing is not already in the removed
 * state when the moderator acts: a repeat removal must neither re-send
 * the notice nor re-issue the poster's manage token under a mail that
 * has already gone out (state-before-send, the programme's claim rule).
 * A listing that was removed, restored and removed again is due a fresh
 * notice, because its state at the second removal is not removed.
 */
export function removalNoticeDue(prior: { approvalState: string | null; deletedAt: Date | null }): boolean {
  return prior.approvalState !== 'REMOVED' && prior.deletedAt == null
}

export interface CommunityOccurrence {
  id: string
  communityKey: string
  city: string
  suburb: string | null
  date: string
  endDate: string | null
  recurrence: string | null
  time: string | null
  isFree: boolean
  status: string
}

/** Dates a listing occupies inside an inclusive YYYY-MM-DD window. Cancelled rows stay so the date filter can show the cancellation. */
export function datesForListing(ev: CommunityOccurrence, from: string, to: string): string[] {
  if (!ev.date || ev.date > to) return []
  const pattern = ev.recurrence === 'MONTHLY' ? 'MONTHLY_NTH' : ev.recurrence && ev.recurrence !== 'NONE' ? ev.recurrence : 'NONE'
  if (pattern !== 'NONE' && ev.endDate && ev.endDate < from) return []
  return occurrences({
    startDate: ev.date,
    endDate: pattern === 'NONE' ? ev.endDate : null,
    recurrence: pattern,
    recurUntil: pattern === 'NONE' ? null : ev.endDate,
  }, from, to)
}

export interface CommunityFilter {
  section?: string | null
  city?: string | null
  suburb?: string | null
  from: string
  to: string
  free?: boolean
  when?: WhenKey | null
}

export function suburbMatches(stored: string | null | undefined, want: string): boolean {
  const raw = (stored ?? '').trim()
  const needle = want.trim()
  if (!raw || !needle) return false
  return raw.toLowerCase() === needle.toLowerCase() || slugify(raw) === slugify(needle)
}

/**
 * Applies category, city, suburb, free and date filters.
 * A weekly listing matches a date only when an occurrence falls in the window.
 */
export function filterCommunityListings<T extends CommunityOccurrence>(rows: T[], filters: CommunityFilter, city: CityDef): Array<T & { occursOn: string }> {
  const when = filters.when ? whenRange(city, filters.when) : null
  const from = when && when.from > filters.from ? when.from : filters.from
  const to = when && when.to < filters.to ? when.to : filters.to
  if (from > to) return []
  const out: Array<T & { occursOn: string }> = []
  for (const row of rows) {
    if (filters.section && row.communityKey !== filters.section) continue
    if (filters.city && row.city !== filters.city) continue
    if (filters.suburb && !suburbMatches(row.suburb, filters.suburb)) continue
    if (filters.free && !row.isFree) continue
    let dates = datesForListing(row, from, to)
    if (filters.when === 'tonight') dates = dates.filter(() => isTonightSlot(row.time))
    for (const occursOn of dates) out.push({ ...row, occursOn })
  }
  return out.sort((a, b) => a.occursOn.localeCompare(b.occursOn) || (a.time ?? '').localeCompare(b.time ?? ''))
}

export type CommunityPageKind = 'section' | 'city' | 'suburb' | 'date'

export function freshListingCount(rows: { id: string; occursOn: string }[], from: string): number {
  const until = addDaysKey(from, INDEX_FRESH_DAYS)
  return new Set(rows.filter((row) => row.occursOn <= until).map((row) => row.id)).size
}

/** Same gate as the city guides. Dated pages skip the freshness check because the URL is already a date window. */
export function communityPageIndexable(listingCount: number, kind: CommunityPageKind, fresh?: number): boolean {
  return assessIndexability({
    total: listingCount,
    fresh: fresh ?? listingCount,
    requireFresh: kind === 'suburb',
    mode: kind === 'section' || kind === 'city' ? 'editorial' : 'combo',
  }).index
}

export function communitySectionPath(key: string): string {
  return `/local/in/${key}`
}

export function communityCityPath(key: string, city: string): string {
  return `/local/in/${key}/${citySlug(city)}`
}

export function communityPlacePath(key: string, city: string, place: string): string {
  return `/local/in/${key}/${citySlug(city)}/${slugify(place)}`
}

export const isWhenKey = (value: string): value is WhenKey => (WHEN_KEYS as readonly string[]).includes(value)

export function defaultWindow(city: CityDef, now = new Date()): { from: string; to: string } {
  const from = cityToday(city, now)
  return { from, to: addDaysKey(from, 120) }
}

export const COMMUNITY_PRESETS: Array<{
  key: string
  label: string
  communityKey: CommunityKey
  startTime: string
  endTime: string
  recurrence: CommunityRecurrence
  description: string
  isFree: boolean
}> = [
  { key: 'saturday-garage', label: 'Saturday garage sale', communityKey: 'garage-sales', startTime: '08:00', endTime: '13:00', recurrence: 'NONE', description: 'Household goods out the front. Cash is easiest. Come past during the hours on the listing.', isFree: true },
  { key: 'monthly-market', label: 'Monthly farmers market', communityKey: 'farmers-markets', startTime: '08:00', endTime: '12:30', recurrence: 'MONTHLY', description: 'Local produce, coffee and a few makers. Same weekday each month. Details can change, so check back before you go.', isFree: true },
  { key: 'dog-walk', label: 'Sunday dog meetup', communityKey: 'dog-friendly', startTime: '09:00', endTime: '10:00', recurrence: 'WEEKLY', description: 'A friendly off-lead wander for local dogs and their people. Bring water. The meeting point is the suburb on this listing.', isFree: true },
  { key: 'school-fete', label: 'School fete (suburb only)', communityKey: 'school-fundraisers', startTime: '10:00', endTime: '15:00', recurrence: 'NONE', description: 'A public school fete with stalls and a sausage sizzle. The public listing shows the suburb only.', isFree: true },
]

export function presetByKey(key: string | null | undefined) {
  return COMMUNITY_PRESETS.find((p) => p.key === key) ?? null
}
