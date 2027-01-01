/**
 * Cancelled-status judgement — ONE definition (RED 797 M-a,
 * rebuilt RED 798 M1).
 *
 * JS judgement, the SQL discovery arm and every label/consumer
 * derive from the lists below, so they cannot drift by spelling
 * list. Normalisation folds fullwidth (NFKC), accents (NFKD +
 * combining-mark strip) and zero-width joiners, and collapses
 * every separator run, so CANCELLED_BY_ORGANISER,
 * cancelled-weather, ＣＡＮＣＥＬＬＥＤ, CAN\u200bCELLED and
 * CANCÉLLED all judge cancelled.
 *
 * A negated status is a WHOLE-status negation only:
 * NOT_CANCELLED, never cancelled, NOT.CANCELLED, NOTCANCELLED,
 * uncancelled. A compound that merely contains a negation
 * (CANNOT_CANCELLED, CANCELLED_NOT_CANCELLED,
 * WAS_NOT_CANCELLED_NOW_CANCELLED) is cancelled — the old
 * substring rescue let exactly those through SQL while JS held
 * them, and held NOT\tCANCELLED / NEVER_CANCELLED /
 * 'NOT CANCELED' in SQL while JS showed them.
 *
 * SQL shape (RED 798 M1): the fragment arm (canc/celled) let
 * DOUBLE-obfuscated spellings through — c\u200banc\u200belled,
 * cáncélled, cａncｅｌled, can\u200bcel\u200bled contain
 * neither fragment, so every SQL-only consumer (stats count,
 * sitemap, SEO guides, featured gather, community list,
 * link-health, partner-scope cancelled filter) saw a
 * JS-cancelled row as live. Shorter fragments cannot fix this:
 * the bigrams that survive spaced obfuscation ('ed', 'el')
 * also sit inside SCHEDULED/POSTPONED. The arm is therefore a
 * letter conjunction: a status is SQL-hidden when it contains
 * a c-variant AND an a-variant AND an n-variant AND an
 * l-variant, where a variant is the plain letter, its
 * fullwidth forms, its precomposed accented forms, or its
 * circled forms. The variant lists are GENERATED from Unicode
 * decomposition (RED 799 M-B): every precomposed form in the
 * Latin ranges that JS folds to the letter, both cases
 * explicitly, so SQL case folding (ILIKE on non-ASCII is
 * locale-dependent in Postgres) is never load-bearing. Every
 * stem (cancelled/canceled/cancellation) carries all four
 * letters, and no obfuscation in the corpus classes —
 * zero-width insertion (letters stay plain), accent
 * replacement with any precomposed Latin form, fullwidth
 * replacement, mixed, at any number of positions — can remove
 * a letter from its variant set, so no such spelling passes
 * SQL. That is the proven claim; it does not extend to
 * combining-mark sequences that never precompose, or to
 * non-Latin folds (declared fail-open below). Ordinary
 * statuses cannot match: SCHEDULED/RESCHEDULED carry no a/n,
 * POSTPONED no c/a/l, SOLD_OUT no c/a/n, ON_SALE no c. The
 * negated spellings rescue by exact IN (one arm, second),
 * generated for the classes enumerated at
 * NEGATED_CANCELLED_SPELLINGS below (RED 798 L2, RED 799 L6,
 * widened RED 800 L-a/L-b).
 *
 * Declared residuals, accurate as of RED 802 (featured/
 * boosts now apply this same SQL-hidden set in JS via
 * isStatusSqlHidden, RED 802 L2, so the fail-closed class
 * below is held on featured exactly as on board/stats/SEO;
 * the cheap prefilter no longer hides stem-prefix JS-live
 * forms at the SQL layer — they pass it and the JS
 * SQL-hidden judgement holds them, at refill cost only;
 * prefilter/rescue LIKE escaping verified against Prisma
 * v6 docs and pinned RED 803, real Postgres NOT TESTED):
 *  - Fail-closed in SQL only (SQL hides, JS does not label
 *    cancelled): any non-stem status containing c+a+n+l in
 *    variant forms ('CLINICAL'/'CANAL_LOCK' style compounds
 *    hide; 'CANCELLATION_PENDING' is JS-cancelled anyway).
 *    Known plausible live statuses of that shape rescue by
 *    exact IN, with the same generated separator/padding/
 *    punctuation variants as the negations
 *    (NON_CANCELLED_STATUS_ALLOWLIST: FINAL_CALL, LAST_CHANCE,
 *    LOCAL_ANNOUNCEMENT, CANCER_AWARENESS_WALK — RED 800 L-a);
 *    an unlisted compound of the same shape still hides in
 *    SQL-only consumers until it is allowlisted. The precise
 *    generated boundary (RED 800 L-b, classes unified across
 *    negations / uncancelled / allowlist RED 801 L2):
 *    separators are the CANCELLED_SEPARATORS list
 *    (single/double space, tab, double tab, -/--, _/__,
 *    ' - ', ' -', '- ', ., .., /, //, |, ||, :, ::, ;, ;;,
 *    backslash, VT, FF, CR, NBSP, joined) for every rescued
 *    class, plus fullwidth common-separator forms; padding
 *    is ONE lead and/or trail character from
 *    space/tab/newline/CR/VT/FF/NBSP (tab/newline mixes
 *    included), or a double space/tab on one side, for the
 *    common separators (space/-/_/joined); trailing
 *    punctuation is exactly one of . ! , : ; or !! (plus
 *    lead-space + '.'), and bracketed forms are (...) /
 *    [...] whole-status, same bases. Outside that boundary —
 *    triple-or-longer padding or separator runs, mixed
 *    padding characters, padding COMBINED with other
 *    punctuation/brackets, padded exotic separators,
 *    zero-width or accented forms — a JS-not-cancelled
 *    spelling still hides in SQL only. The corpus test pins
 *    examples of each declared class. Counts (RED 801,
 *    measured from the generated lists): negated spellings
 *    and allowlist spellings are pinned exactly in
 *    lib/red801.test.ts; the IN arm carries both, beside
 *    131 letter-variant ILIKE arms.
 *  - Fail-open in SQL only: a JS-cancelled spelling whose c, a,
 *    n or l appears ONLY in a fold outside the generated
 *    Latin ranges (mathematical 𝑎, superscript, squared
 *    forms), or as a base letter plus combining marks that
 *    never precompose in the stored string (c + U+0327),
 *    passes the SQL arm; every surface that shapes rows in JS
 *    still holds it, and the corpus test pins the boundary.
 *    No zero-width/precomposed-accent/fullwidth/mixed
 *    spelling, at any obfuscation count, is in this class.
 */
export const CANCELLED_STEMS = ['cancelled', 'canceled', 'cancellation'] as const
export const CANCELLED_NEGATORS = ['not', 'never'] as const
export const CANCELLED_SEPARATORS = [' ', '  ', '\t', '\t\t', '-', '--', '_', '__', ' - ', ' -', '- ', '.', '..', '/', '//', '|', '||', ':', '::', ';', ';;', '\\', '\v', '\f', '\r', '', '\u00a0'] as const
export const UNCANCELLED_FORMS = [
  'uncancelled', 'uncanceled', 'un-cancelled', 'un-canceled',
  'un_cancelled', 'un_canceled', 'un cancelled', 'un canceled',
] as const

const toFullwidth = (value: string) =>
  value.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).replace(/ /g, '\u3000')

/**
 * ONE rescue-generation class set (RED 801 L2): negations,
 * uncancelled forms and the plausible-live allowlist are
 * generated by the SAME classes, so a separator/padding form
 * cannot rescue one and hide another (FINAL  CALL,
 * FINAL\t\tCALL, \t\tFINAL_CALL, FINAL..CALL, FINAL\vCALL,
 * ＦＩＮＡＬ＿ＣＡＬＬ, \t\tuncancelled, un--cancelled,
 * un\tcancelled, un.canceled all hid SQL-only while their
 * negation twins rescued). Classes: every CANCELLED_SEPARATORS
 * base; fullwidth common-separator forms, both cases; and on
 * common-separator bases the padding class (one lead and/or
 * trail space/tab/newline/CR/VT/FF/NBSP, tab/newline mixes,
 * double-space/double-tab lead or trail), trailing
 * punctuation (. ! , : ; !!, plus lead-space + '.'), and
 * bracketed whole-status forms. Outside that boundary —
 * triple-or-longer runs, mixed padding, padding combined
 * with other punctuation/brackets, padded exotic separators,
 * zero-width/accented forms — JS-not-cancelled spellings
 * still hide in SQL only (declared in the header).
 */
const COMMON_SEPARATORS = [' ', '-', '_', ''] as const
function rescueVariants(base: string): string[] {
  return [
    ...[' ', '\t', '\n', '\r', '\v', '\f', '\u00a0'].flatMap((pad) =>
      [`${pad}${base}`, `${base}${pad}`, `${pad}${base}${pad}`]),
    '\t' + base + '\n', '\n' + base + '\t',
    `  ${base}`, `${base}  `, `\t\t${base}`, `${base}\t\t`,
    `${base}.`, `${base}!`, `${base},`, `${base}:`, `${base};`, `${base}!!`,
    ` ${base}.`,
    `(${base})`, `[${base}]`,
  ]
}
function fullwidthVariants(words: string[]): string[] {
  // Fullwidth spellings of the common separators, lowercase
  // and uppercase: ＮＯＴ_ＣＡＮＣＥＬＬＥＤ /
  // ＦＩＮＡＬ＿ＣＡＬＬ are JS-not-cancelled, and SQL
  // IN-insensitive cannot be trusted to fold fullwidth case
  // in every locale, so both ride, with the ASCII separator
  // kept and with the fullwidth separator.
  return COMMON_SEPARATORS.flatMap((sep) => [
    toFullwidth(words.join(sep)),
    toFullwidth(words.join(sep).toUpperCase()),
    words.map(toFullwidth).join(sep),
    words.map((w) => toFullwidth(w.toUpperCase())).join(sep),
  ])
}

/** Every generated whole-status negated spelling (lowercase;
 * SQL equals is case-insensitive, JS normalises case). */
export const NEGATED_CANCELLED_SPELLINGS: string[] = [...new Set([
  ...CANCELLED_NEGATORS.flatMap((negator) =>
    CANCELLED_STEMS.flatMap((stem) => [
      ...CANCELLED_SEPARATORS.map((sep) => `${negator}${sep}${stem}`),
      ...fullwidthVariants([negator, stem]),
      ...COMMON_SEPARATORS.flatMap((sep) => rescueVariants(`${negator}${sep}${stem}`)),
    ])),
  // Uncancelled forms generated as un + separator + stem
  // over the same classes (RED 801 L2), cancellation stem
  // included: JS segments [un, stem] judge not-cancelled
  // for every separator, so SQL rescues every separator.
  ...CANCELLED_STEMS.flatMap((stem) => [
    ...CANCELLED_SEPARATORS.map((sep) => `un${sep}${stem}`),
    ...fullwidthVariants(['un', stem]),
    ...COMMON_SEPARATORS.flatMap((sep) => rescueVariants(`un${sep}${stem}`)),
  ]),
])]

/**
 * Plausible live statuses that carry c+a+n+l and would
 * otherwise fail closed in SQL (RED 799 M-B). Exact-IN rescue
 * beside the negations; JS never labels these cancelled.
 * Add a status here when a real feed adopts one — the corpus
 * test pins these four visible on both sides.
 */
export const NON_CANCELLED_STATUS_ALLOWLIST = [
  'FINAL_CALL', 'LAST_CHANCE', 'LOCAL_ANNOUNCEMENT', 'CANCER_AWARENESS_WALK',
] as const

/**
 * Generated allowlist spellings (RED 800 L-a, classes unified
 * RED 801 L2): each allowlisted status rescues in every
 * separator form, fullwidth form, and the same padding /
 * punctuation / bracketed class as the negations, generated
 * by the shared helpers above. Padding combined with
 * punctuation, padded exotic-separator forms, and unlisted
 * c+a+n+l compounds remain the declared SQL-only fail-closed
 * remainder.
 */
export const NON_CANCELLED_ALLOWLIST_SPELLINGS: string[] = [...new Set(
  NON_CANCELLED_STATUS_ALLOWLIST.flatMap((status) => {
    const words = status.toLowerCase().split('_')
    return [
      ...CANCELLED_SEPARATORS.map((sep) => words.join(sep)),
      ...fullwidthVariants(words),
      ...COMMON_SEPARATORS.flatMap((sep) => rescueVariants(words.join(sep))),
    ]
  }),
)]

/**
 * Letter variants for the SQL conjunction (RED 798 M1,
 * generated RED 799 M-B): every character in the Latin ranges
 * below that JS folds (NFKC, then NFKD + combining-mark strip,
 * lowercased) to the required letter — plain, fullwidth,
 * precomposed accents incl. Vietnamese double-diacritic forms,
 * circled, ordinal/subscript forms (ª, ₐ) — BOTH cases
 * explicitly, so Postgres ILIKE locale folding of non-ASCII
 * is never load-bearing. Generated, never hand-listed: the
 * corpus test re-derives the set by scanning the same ranges
 * independently and asserts equality. Plain letter first so
 * the common match is the first arm Postgres tries (no
 * short-circuit is claimed — Postgres may reorder AND/OR
 * evaluation by cost; RED 799 P2).
 */
const VARIANT_SCAN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00aa, 0x00aa], // ª feminine ordinal -> a
  [0x00c0, 0x024f], // Latin-1 supplement + Latin Extended-A/B
  [0x1e00, 0x1eff], // Latin Extended Additional (Vietnamese etc.)
  [0x2090, 0x209c], // subscript letters (ₐ ₙ ₗ)
  [0x2113, 0x2113], // ℓ script small l
  [0x24b6, 0x24e9], // circled letters
  [0xff21, 0xff5a], // fullwidth letters
]
const foldVariant = (ch: string): string => ch
  .normalize('NFKC').normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '').toLowerCase()
function letterVariants(letter: string): string[] {
  const found = new Set<string>([letter, letter.toUpperCase()])
  for (const [lo, hi] of VARIANT_SCAN_RANGES) {
    for (let cp = lo; cp <= hi; cp++) {
      const ch = String.fromCodePoint(cp)
      if (foldVariant(ch) === letter) found.add(ch)
    }
  }
  // Plain, plain-uppercase, fullwidth pair first (the forms a
  // real feed could plausibly carry), then the generated rest
  // in codepoint order.
  const head = [letter, letter.toUpperCase(), toFullwidth(letter), toFullwidth(letter.toUpperCase())]
  return [...head, ...[...found].filter((ch) => !head.includes(ch))]
}
export const CANCELLED_SQL_LETTER_VARIANTS: Record<string, string[]> = {
  c: letterVariants('c'),
  a: letterVariants('a'),
  n: letterVariants('n'),
  l: letterVariants('l'),
}
/** The letters every cancelled stem carries. Listed n-first
 * (most ordinary statuses carry no n); Postgres may reorder
 * evaluation, so this is a hint, not a short-circuit claim. */
export const CANCELLED_SQL_REQUIRED_LETTERS = ['n', 'l', 'c', 'a'] as const

export function normaliseStatusSegments(status: string | null | undefined): string[] {
  return (status ?? '')
    .normalize('NFKC')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean)
}

export function isCancelledStatus(status: string | null | undefined): boolean {
  const segments = normaliseStatusSegments(status)
  if (!segments.length) return false
  // Whole-status negation: [not|never, stem], a joined
  // notcancelled/nevercanceled token, or an uncancelled form
  // with no stem beside it.
  if (segments.length === 2
    && (CANCELLED_NEGATORS as readonly string[]).includes(segments[0])
    && (CANCELLED_STEMS as readonly string[]).includes(segments[1])) return false
  if (segments.length === 1) {
    const joined = segments[0]
    if ((UNCANCELLED_FORMS as readonly string[]).some((form) => form.replace(/[^a-z]/g, '') === joined)) return false
    if (CANCELLED_NEGATORS.some((negator) =>
      CANCELLED_STEMS.some((stem) => joined === `${negator}${stem}`))) return false
  }
  if (segments.length === 2 && segments[0] === 'un'
    && (CANCELLED_STEMS as readonly string[]).includes(segments[1])) return false
  return segments.some((seg) => (CANCELLED_STEMS as readonly string[]).includes(seg))
}

/**
 * SQL arm generated from the same lists: a row is visible when
 * its status is exactly a generated negated spelling, or
 * misses at least one required letter in every variant form.
 */
/**
 * Cheap status prefilter for loaders that judge the rows in
 * hand in JS and refill/widen against crowding (RED 801 M2,
 * featured; stem-prefix boundary corrected RED 802 L2):
 * excludes only a status that IS a cancelled stem, or starts
 * with a stem followed by a separator character — every such
 * status is JS-cancelled (its first segment is the stem),
 * and no JS-not-cancelled status has that shape: negations
 * and uncancelled forms start with their negator, and a
 * stem-prefix compound whose stem runs into more letters
 * (CANCELLATIONS, CANCELLEDNESS, canceledout — JS-live,
 * first segment is not a stem) passes. So the prefilter
 * never hides a JS-live row; the RED 801 3-startsWith shape
 * did hide those stem-prefix forms (no regression vs the
 * full arm, which hid them too — see isStatusSqlHidden).
 * Compound/obfuscated cancelled spellings pass it and are
 * dropped by isCancelledStatus on the fetched rows. It is
 * NOT a standalone judgement: a consumer without JS
 * judgement + refill must use NOT_CANCELLED_STATUS_WHERE.
 * Cost: 3 equals + 3x19 startsWith arms instead of 131
 * ILIKE arms + the exact-IN rescue list.
 */
const PREFILTER_SEPARATORS = [' ', '\t', '\n', '\r', '\v', '\f', '\u00a0',
  '-', '_', '.', '/', '|', ':', ';', '\\', '!', ',', ')', ']', '}'] as const
/**
 * LIKE-pattern escaping (RED 803, Prisma v6 docs): Prisma
 * compiles startsWith/contains to LIKE/ILIKE and passes
 * the value through as a PATTERN — literal %, _ and \
 * must be escaped by the caller ("\_benny" in the docs).
 * Unescaped, the stem+'_' arm matched stem+ANY character
 * (hiding CANCELLATIONS at the SQL layer, contrary to
 * the claim above) and stem+'\\' matched a literal
 * stem+% only. Every startsWith/contains value generated
 * here escapes \\, % and _; the contains variants are
 * single letters (no wildcards) and the rescue IN/equals
 * arms are equality, not LIKE (Prisma docs distinguish
 * equals/not expression indexes from LIKE operators), so
 * rescue spellings ride literal. Real-Postgres execution
 * is NOT TESTED (no DB access in the fix flow); the unit
 * simulation implements Postgres LIKE semantics and pins
 * the escaped values.
 */
export const escapeLikePattern = (value: string): string =>
  value.replace(/[\\%_]/g, '\\$&')
/**
 * Superseded as a production filter (saturation fix-forward,
 * 1 Jan 2027): featured/sponsorship now ride
 * NOT_CANCELLED_STATUS_WHERE (the statusSqlHidden boolean),
 * which is cheaper than these 60 arms and hides SQL-hidden
 * rows at the SQL layer with the same final visible set. Kept
 * exported because the corpus tests pin its semantics as the
 * historical boundary; no production consumer may re-adopt it
 * without re-arguing that trade.
 */
export const CHEAP_NOT_CANCELLED_PREFILTER = {
  NOT: {
    OR: CANCELLED_STEMS.flatMap((stem) => [
      { status: { equals: stem, mode: 'insensitive' as const } },
      ...PREFILTER_SEPARATORS.map((sep) => ({
        status: { startsWith: escapeLikePattern(`${stem}${sep}`), mode: 'insensitive' as const },
      })),
    ]),
  },
}

/**
 * The SQL arm's judgement for a row already in hand (RED 802
 * L2): true exactly when NOT_CANCELLED_STATUS_WHERE hides
 * the status — it carries a c-variant AND an a-variant AND
 * an n-variant AND an l-variant, and is not an exact-IN
 * rescue spelling. Featured/boosts judge fetched rows with
 * this beside isCancelledStatus, so a JS-live but
 * SQL-hidden spelling (CLINICAL, CANAL_LOCK, FINAL   CALL,
 * NOT   CANCELLED, CANCELLATIONS) is held on featured
 * exactly as board/stats/SEO hold it, instead of surfacing
 * on the one surface that dropped the arm for cold cost.
 * Plausible-live shapes stay rescued by the allowlist
 * (FINAL_CALL etc. are not hidden); an unlisted c+a+n+l
 * compound hides everywhere until allowlisted, which is
 * the declared fail-closed boundary in the header.
 */
const RESCUE_SPELLINGS = new Set(
  [...NEGATED_CANCELLED_SPELLINGS, ...NON_CANCELLED_ALLOWLIST_SPELLINGS]
    .map((spelling) => spelling.toLowerCase()))
const VARIANT_LETTER_OF = new Map<string, string>()
for (const letter of CANCELLED_SQL_REQUIRED_LETTERS) {
  for (const variant of CANCELLED_SQL_LETTER_VARIANTS[letter]) {
    VARIANT_LETTER_OF.set(variant, letter)
  }
}
export function isStatusSqlHidden(status: string | null | undefined): boolean {
  if (!status) return false
  if (RESCUE_SPELLINGS.has(status.toLowerCase())) return false
  const present = new Set<string>()
  for (const ch of status) {
    const letter = VARIANT_LETTER_OF.get(ch)
    if (letter) present.add(letter)
    if (present.size === CANCELLED_SQL_REQUIRED_LETTERS.length) return true
  }
  return false
}

/**
 * The old per-read arm shape, kept ONLY as the definition the
 * statusSqlHidden trigger is generated from (lib/held-back-
 * flag-sql.ts) and as the simulation target for the corpus
 * tests. No production query may ride it: 131 letter-variant
 * ILIKE arms + the rescue IN list per candidate row was the
 * residual per-statement cost after the title flag (RED M2,
 * saturation fix-forward 1 Jan 2027).
 */
export const NOT_CANCELLED_STATUS_WHERE_ARMS = {
  OR: [
    {
      NOT: {
        AND: CANCELLED_SQL_REQUIRED_LETTERS.map((letter) => ({
          OR: CANCELLED_SQL_LETTER_VARIANTS[letter].map((variant) => ({
            status: { contains: escapeLikePattern(variant), mode: 'insensitive' as const },
          })),
        })),
      },
    },
    // One IN arm, not ~100 equals arms: this where rides every
    // board/Ask query and per-row OR evaluation timed out live
    // search (RED 797 M-b measurement). The IN list carries the
    // negated spellings plus the plausible-live allowlist.
    { status: { in: [...NEGATED_CANCELLED_SPELLINGS, ...NON_CANCELLED_ALLOWLIST_SPELLINGS], mode: 'insensitive' as const } },
  ],
}

/**
 * Materialised cancelled-status judgement (saturation
 * fix-forward 1 Jan 2027): statusSqlHidden on Event, maintained
 * ONLY by the status_sql_hidden_flag() trigger generated from
 * NOT_CANCELLED_STATUS_WHERE_ARMS above — true exactly when
 * that arm shape hid the row (isStatusSqlHidden). Public reads
 * filter the boolean instead of evaluating 131 ILIKE arms + the
 * rescue IN list per row. Event only: LocalListing.status is
 * an approval state and no consumer applies this judgement to
 * it. HARD ORDERING: column, trigger and backfill
 * (prisma/sql/20270101_held_back_title_flag.sql) live and
 * verify mismatch = 0 BEFORE code carrying this filter merges
 * — merge is deploy, code before SQL is a P2022 outage.
 */
export const NOT_CANCELLED_STATUS_WHERE = { statusSqlHidden: false }

/** The positive judgement, for consumers that select cancelled rows. */
export const CANCELLED_STATUS_WHERE = { statusSqlHidden: true }
