/**
 * Bracket held-back marker grammar — ONE definition (RED 805 M1).
 *
 * The square-bracket test/QA/model markers are generated into
 * both layers from the lists below, so JS judgement and the SQL
 * arms cannot drift by separator or position:
 *  - a marker holds wherever it sits in the title (leading,
 *    middle, trailing, glued to the word before/after it);
 *  - the separator after qa/test is the BRACKET_SEPARATORS
 *    class (space, tab/LF/CR, underscore, hyphen, colon, dot,
 *    pipe, slash, backslash, parens, closing bracket, comma,
 *    semicolon, bang, question, NBSP, em/en dash, zero-width),
 *    a digit after test, a glued filler word (testgig, qagig),
 *    or the end of the title;
 *  - model pending/unconfirmed carries the phrase-separator
 *    class between model and the state word, or glued
 *    (modelpending);
 *  - app test is the partner-surface vendor extension of the
 *    same grammar (includeApp), with a following-boundary
 *    requirement so "[App Testing Workshop]" stays live.
 *
 * Genuine bracketed words stay live in both layers:
 * "[Testing] Workshop", "[Testament] Live", "[Testa] Live",
 * "[QAGOMA] After Dark" — the marker must be set off, glued
 * only to a filler word, never a bare prefix of a longer word.
 * The old bare "[test" SQL arm held those genuine titles in
 * SQL while JS showed them; it is gone.
 *
 * JS is a superset of the SQL arms (safe direction): the JS
 * regex also reads a parenthesis opener, any punctuation
 * separator, a space after the opening bracket and fullwidth
 * forms (NFKC), so a SQL-held title is always JS-held. The
 * converse is not claimed for those JS-only spellings — SQL
 * is the pre-filter, JS shaping runs on every surface, and
 * the parity corpus pins the square-bracket class above as
 * held in BOTH layers and the genuine class as live in both.
 */
import { escapeLikePattern } from '@/lib/status-judgement'

export const BRACKET_SEPARATORS = [
  ' ', '\t', '\n', '\r', '_', '-', ':', '.', '|', '/', '\\',
  '(', ')', ']', ',', ';', '!', '?', '\u00a0', '\u2014', '\u2013', '\u200b',
] as const
const MODEL_SEPARATORS = [' ', '\t', '-', '_', '.', '|', '/', '\\', ':', ';', '\u00a0', '\u200b'] as const
// Separator RUNS between model and its state word (RED 808
// M1): "[model  pending]", "[model - pending]",
// "[model--pending]", "[model\t pending]",
// "[model\u00a0 pending]" were live in BOTH layers — the JS
// regex consumed one separator character and the SQL arms
// carried one. JS now consumes a run; SQL carries the
// common runs below. An exotic run (three mixed separators
// and the like) is JS-held/SQL-live, the safe direction:
// SQL is the pre-filter, JS shaping runs on every surface.
const MODEL_SEPARATOR_RUNS = [
  '  ', ' - ', '--', '\t ', ' \t', '\u00a0 ', ' \u00a0',
  '- ', ' -', ' _ ', '__', '..', '::', '||', '//', '\\\\',
  '\u200b ', ' \u200b', '  -  ', ' -  ', '  - ',
] as const
// App-internal separators (RED 808 L3): tab, pipe, em/en
// dash, NBSP, double space, backslash and semicolon join
// the class, so "[app\ttest]", "[app|test]", "[app—test]",
// "[app\u00a0test]" and "[app  test]" hold in SQL exactly
// as the JS run grammar holds them.
const APP_INTERNAL_SEPARATORS = [
  ' ', '-', '_', ':', '.', '/', '\t', '|', '\u2014', '\u2013',
  '\u00a0', '  ', '\\', ';',
] as const
/** Glued filler words: [testgig / [qagig are test rows, not words. */
export const BRACKET_GLUED_FILLERS = ['gig', 'event', 'show', 'night', 'listing'] as const

// Invisible characters stripped before judging (RED 809
// L2): soft hyphen, zero-width space/joiners, word joiner,
// BOM, combining grapheme joiner U+034F, variation selector
// U+FE0F, Mongolian vowel separator U+180E and Arabic
// letter mark U+061C. "[model pen\u034fding]" and
// "[te\u034fst]" judge as their plain spellings in JS; the
// SQL arms below carry the U+034F specimens. The other
// added characters are JS-held/SQL-live (declared, safe
// direction) — SQL is the pre-filter, JS shaping runs on
// every surface, and the detail/image/saved doors are JS.
export const INVISIBLE_CHARS = /[\u00ad\u034f\u061c\u180e\u200b-\u200d\u2060\ufe0f\ufeff]/g

const toFullwidth = (value: string) =>
  value.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).replace(/ /g, '\u3000')

export type BracketArm =
  | { title: { contains: string; mode: 'insensitive' } }
  | { title: { endsWith: string; mode: 'insensitive' } }

const contains = (value: string): BracketArm =>
  ({ title: { contains: escapeLikePattern(value), mode: 'insensitive' } })
const endsWith = (value: string): BracketArm =>
  ({ title: { endsWith: escapeLikePattern(value), mode: 'insensitive' } })

/** The SQL arms for the bracket grammar, generated from the lists above. */
export function bracketMarkerArms(options: { includeApp?: boolean } = {}): BracketArm[] {
  const arms: BracketArm[] = []
  for (const marker of ['qa', 'test']) {
    for (const sep of BRACKET_SEPARATORS) arms.push(contains(`[${marker}${sep}`))
    arms.push(endsWith(`[${marker}`))
    for (const filler of BRACKET_GLUED_FILLERS) arms.push(contains(`[${marker}${filler}`))
    // A space after the opening bracket: "[ qa] Gig", "[ test Gig".
    arms.push(contains(`[ ${marker}]`), contains(`[ ${marker} `),
      contains(`[ ${marker}-`), contains(`[ ${marker}:`))
    arms.push(contains(toFullwidth(`[${marker}]`)), contains(toFullwidth(`[${marker} `)))
  }
  for (let digit = 0; digit <= 9; digit++) arms.push(contains(`[test${digit}`))
  // Combining grapheme joiner inside the marker (RED 809
  // L2): "[te\u034fst]" holds in SQL as JS holds it.
  arms.push(contains('[te\u034fst'))
  for (const state of ['pending', 'unconfirmed']) {
    for (const sep of MODEL_SEPARATORS) arms.push(contains(`[model${sep}${state}`))
    for (const run of MODEL_SEPARATOR_RUNS) arms.push(contains(`[model${run}${state}`))
    arms.push(contains(`[model${state}`), contains(`[ model ${state}`),
      contains(toFullwidth(`[model ${state}`)))
    // Zero-width INSIDE the state word (RED 808 M1):
    // "[model pen\u200bding]" — one zero-width at each
    // internal split of pending/unconfirmed, and inside
    // "model" itself. JS strips zero-width before judging,
    // so these arms keep SQL from lagging the JS layer.
    for (let i = 1; i < state.length; i++) {
      arms.push(contains(`[model ${state.slice(0, i)}\u200b${state.slice(i)}`))
    }
    for (let i = 1; i < 'model'.length; i++) {
      arms.push(contains(`[${'model'.slice(0, i)}\u200b${'model'.slice(i)} ${state}`))
    }
    // U+034F inside the state word (RED 809 L2), the
    // specimen split: "[model pen\u034fding]". Other splits
    // and the unconfirmed spelling are JS-held/SQL-live.
    if (state === 'pending') arms.push(contains('[model pen\u034fding'))
  }
  if (options.includeApp) {
    for (const internal of APP_INTERNAL_SEPARATORS) {
      for (const sep of BRACKET_SEPARATORS) arms.push(contains(`[app${internal}test${sep}`))
      arms.push(endsWith(`[app${internal}test`))
    }
    for (const sep of BRACKET_SEPARATORS) arms.push(contains(`[apptest${sep}`))
    arms.push(endsWith('[apptest'), contains('[ app test]'), contains('[ app test '))
  }
  return arms
}

const FILLER_ALT = BRACKET_GLUED_FILLERS.join('|')
// Model separator is a RUN (RED 808 M1): "[model  pending]"
// and "[model - pending]" hold. Accepted trades, declared
// (RED 808 L4): a glued filler plus a plural tail holds
// ("[Testevents]", "[Qashow]") and a state word glued to a
// longer word holds ("[model pendington]") — the SQL
// contains arms cannot express a not-a-letter boundary
// after the state word without multiplying every separator
// arm by a trailing class, so both layers hold the shape
// together rather than disagree; filler/state vocabulary
// in bracket position is fixture naming, and no genuine
// billing in that shape is evidenced. The genuine-word
// protection sits on qa/test themselves ("[Testing]",
// "[QAGOMA]" stay live in both layers).
const BRACKET_JS = new RegExp(
  String.raw`[\[(]\s*(?:(?:qa|test)(?:[^\p{L}\p{N}]|$)|test\d|(?:qa|test)(?:${FILLER_ALT})|model(?:[^\p{L}\p{N}]+)?(?:pending|unconfirmed))`,
  'iu')
const BRACKET_APP_JS = new RegExp(
  String.raw`[\[(]\s*(?:app[^\p{L}\p{N}]+test(?:[^\p{L}\p{N}]|$)|apptest(?:[^\p{L}\p{N}]|$))`,
  'iu')

/** JS judgement for the bracket grammar; a superset of the SQL arms. */
export function bracketMarkerHeldBack(
  title: string | null | undefined,
  options: { includeApp?: boolean } = {},
): boolean {
  // Zero-width stripped before judging (RED 808 M1), so a
  // zero-width inside a marker word ("pen\u200bding",
  // "te\u200bst") judges as the plain spelling; the SQL
  // arms above carry the common zero-width spellings.
  const folded = (title ?? '').normalize('NFKC').replace(INVISIBLE_CHARS, '')
  return BRACKET_JS.test(folded) || (!!options.includeApp && BRACKET_APP_JS.test(folded))
}

/**
 * Leading/trailing trim parity for prefix arms (RED 805 L3):
 * the JS side trims its input, the SQL side cannot, so every
 * equals/startsWith prefix arm is generated with each leading
 * trim spelling (and equals arms with each trailing one) from
 * this one list. The class is one trim character — space,
 * tab, LF, CR, VT, FF, NBSP, thin space, narrow NBSP,
 * ideographic space, BOM — plus a double space. Longer or
 * mixed whitespace runs are the declared residual: JS-held,
 * SQL-live, the safe direction for a badge, never a leak of
 * a held row as presentable without its Hidden badge class
 * being the known cost the corpus pins.
 */
export const TITLE_TRIM_LEADS = [
  ' ', '  ', '\t', '\n', '\r', '\v', '\f',
  '\u00a0', '\u2009', '\u202f', '\u3000', '\ufeff',
] as const

export type PrefixArm =
  | { title: { equals: string; mode: 'insensitive' } }
  | { title: { startsWith: string; mode: 'insensitive' } }

export function prefixTitleArms(prefixes: {
  equalsPhrases?: string[]
  startsWithPrefixes?: string[]
}): PrefixArm[] {
  const arms: PrefixArm[] = []
  for (const phrase of prefixes.equalsPhrases ?? []) {
    arms.push({ title: { equals: phrase, mode: 'insensitive' } })
    for (const lead of TITLE_TRIM_LEADS) {
      arms.push({ title: { equals: `${lead}${phrase}`, mode: 'insensitive' } })
      arms.push({ title: { equals: `${phrase}${lead}`, mode: 'insensitive' } })
      // Both edges trimmed at once (RED 808 L3): the JS
      // side trims both, so " test ", "\ttest\t" and the
      // NBSP-edged forms must hold in SQL too — every
      // lead/trail pair from the one trim list.
      for (const trail of TITLE_TRIM_LEADS) {
        arms.push({ title: { equals: `${lead}${phrase}${trail}`, mode: 'insensitive' } })
      }
    }
  }
  for (const prefix of prefixes.startsWithPrefixes ?? []) {
    arms.push({ title: { startsWith: escapeLikePattern(prefix), mode: 'insensitive' } })
    for (const lead of TITLE_TRIM_LEADS) {
      arms.push({ title: { startsWith: escapeLikePattern(`${lead}${prefix}`), mode: 'insensitive' } })
    }
  }
  return arms
}

/**
 * QA-fixture titles (RED 808 M2): a bare "QA …" prefix
 * walks past every marker grammar on purpose — a Q&A night
 * billed "QA: …" is genuine public inventory — but the QA
 * programme's own fixture rows name themselves with fixture
 * vocabulary directly after the QA marker: the live row
 * "QA Rerun C2L Lifecycle EDITED" was served anonymously
 * on the board and at its detail URL. The arm is
 * fixture-shaped, not QA-shaped: QA, a separator, then a
 * fixture word. Genuine Q&A titles stay live ("QA Session
 * with the Director", "QA: Meet the Artist", "Q&A Rerun of
 * the Panel" — the ampersand spelling never matches).
 * Accepted trade, declared: a genuine listing literally
 * billed "QA Rerun …" / "QA Lifecycle …" is held with the
 * fixtures, mirroring the existing "QA Test — …" trade.
 * One definition, generated into JS and SQL like the
 * bracket grammar above, shared by the public and partner
 * surfaces.
 *
 * RED 809 M1/L1: JS is a true superset of the SQL arms.
 * The old JS regex ended the fixture word with a
 * not-a-letter-or-digit lookahead while the SQL arms were
 * bare startsWith prefixes, so "QA Rerun2 Gig",
 * "QA Reruns Gig", "QA Fixtures Gig", "QA Edited2 Gig",
 * "QA test-run2 Gig" and "QA Rerun\u200bGig" were SQL-held
 * but JS-live and leaked through the JS-only doors
 * (detail-by-id, image, saved). The lookahead is gone for
 * bare fixture words: plural/digit/glued tails hold in
 * both layers, exactly as the SQL prefix already held
 * them. Vocabulary widened (smoke, dummy, placeholder,
 * automation, uat, sandbox, internal, playwright,
 * staging) in the same QA-prefixed fixture shape only —
 * a bare "Sample Sale" / "Smoke Show" / "Staging the
 * Play" with no QA marker stays live. Three words are
 * bounded (temp, delete, sample): they hold only with a
 * separator/digit/plural tail, so "QA Temporary
 * Exhibition", "QA Deleted Scenes" and "QA SampleSale"
 * stay live in both layers while "QA Temp Gig",
 * "QA Temps Gig", "QA Delete Gig" and "QA Sample Gig"
 * hold. The phrase also holds non-anchored ("Gig QA
 * Rerun Night"), spaced-Q ("Q A Rerun Gig") and
 * zero-width-joined ("QA\u200bRerun Gig"), and
 * "QA smoke_test Gig" holds via the smoke prefix.
 *
 * SQL arm economy (featured cold-fill cost, RED 809 blue
 * Low): the SQL layer carries the space-separated shape
 * in its anchored, non-anchored, Q-A and zero-width
 * spellings (98 arms for 23 words, against 77 for the old
 * 11 words in 7 separator spellings). Non-space QA/fixture
 * separators ("QA-Rerun", "QA\tRerun", "QA  Rerun",
 * "QA:Rerun", "QA_Rerun", NBSP) and underscore-joined
 * hyphen words ("QA test_run") are JS-held/SQL-live —
 * the safe direction, declared: JS shaping holds them on
 * every surface and the JS-only doors hold them; only a
 * SQL-only count can include them. Genuine Q&A titles
 * stay live in both layers ("QA Session with the
 * Director", "QA: Meet the Artist", "Q&A Rerun of the
 * Panel", "QA Testing Workshop").
 */
export const QA_FIXTURE_BARE_WORDS = [
  'rerun', 'lifecycle', 'fixture', 'regression', 'e2e',
  'seeded', 'edited', 'c2l', 'smoke-test', 'test-run',
  'verification-run',
  // RED 809 L1 widened vocabulary, QA-prefixed shape only.
  'smoke', 'dummy', 'placeholder', 'automation', 'uat',
  'sandbox', 'internal', 'playwright', 'staging',
] as const
/** Bounded fixture words (RED 809 L1): a separator, digit
 * or plural tail must follow, so genuine longer words
 * (Temporary, Deleted) stay live in both layers. */
export const QA_FIXTURE_BOUNDED_WORDS = ['temp', 'delete', 'sample'] as const
export const QA_FIXTURE_WORDS = [
  ...QA_FIXTURE_BARE_WORDS, ...QA_FIXTURE_BOUNDED_WORDS,
] as const

export type QaFixtureArm =
  | { title: { startsWith: string; mode: 'insensitive' } }
  | { title: { contains: string; mode: 'insensitive' } }

export function qaFixtureArms(): QaFixtureArm[] {
  const arms: QaFixtureArm[] = []
  const startsWith = (value: string): QaFixtureArm =>
    ({ title: { startsWith: escapeLikePattern(value), mode: 'insensitive' } })
  const containsArm = (value: string): QaFixtureArm =>
    ({ title: { contains: escapeLikePattern(value), mode: 'insensitive' } })
  for (const word of QA_FIXTURE_BARE_WORDS) {
    // Bare prefix, no trailing boundary (RED 809 M1): the
    // JS grammar below carries no lookahead either, so
    // Rerun2/Reruns/Fixtures/Edited2/test-run2 hold in
    // both layers together.
    arms.push(startsWith(`qa ${word}`))
    // Non-anchored phrase (RED 809 L1); also covers a
    // leading-space stored title.
    arms.push(containsArm(` qa ${word}`))
    // Spaced Q and zero-width-joined QA (RED 809 L1).
    arms.push(startsWith(`q a ${word}`))
    arms.push(startsWith(`qa\u200b${word}`))
  }
  for (const word of QA_FIXTURE_BOUNDED_WORDS) {
    // Bounded tails only: separator or plural, never a
    // longer genuine word (Temporary/Deleted stay live).
    arms.push(startsWith(`qa ${word} `), startsWith(`qa ${word}-`),
      startsWith(`qa ${word}s `))
    arms.push(containsArm(` qa ${word} `))
    arms.push(startsWith(`q a ${word} `))
    arms.push(startsWith(`qa\u200b${word} `))
  }
  return arms
}

const QA_BARE_ALT = QA_FIXTURE_BARE_WORDS
  .map((word) => word.replace(/-/g, '[-_]')).join('|')
const QA_BOUNDED_ALT = QA_FIXTURE_BOUNDED_WORDS.join('|')
// No trailing lookahead on bare words (RED 809 M1); the
// bounded words require a non-letter or plural tail.
// The QA marker may be spaced ("Q A"), the phrase may sit
// anywhere a word boundary precedes it (non-anchored),
// and separators are any run of space/dash/underscore/
// colon/dot/slash/pipe. "SQA Rerun" does not match (the
// marker is glued to a preceding letter) and the
// ampersand spelling "Q&A Rerun" never matches.
const QA_FIXTURE_JS = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:q[\s\-_.]*a)(?:[\s\-_:./|]+)(?:(?:${QA_BARE_ALT})|(?:${QA_BOUNDED_ALT})(?:s(?![\p{L}])|(?![\p{L}])))`,
  'iu')

/** JS judgement for QA-fixture titles; a superset of the SQL arms. */
export function qaFixtureHeldBack(title: string | null | undefined): boolean {
  const raw = (title ?? '').normalize('NFKC')
  // Two invisible-character readings (RED 809 M1/L1/L2):
  // stripped ("QA Rerun\u200bGig", "QA Re\u200brun Gig",
  // "QA\u034fRerun" once the separator variant below reads
  // it) and as a separator ("QA\u200bRerun Gig").
  const stripped = raw.replace(INVISIBLE_CHARS, '')
  const separated = raw.replace(INVISIBLE_CHARS, ' ')
  return QA_FIXTURE_JS.test(stripped) || QA_FIXTURE_JS.test(separated)
}
