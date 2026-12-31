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
 * Declared residuals, accurate as of RED 799:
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
 *    generated boundary (RED 800 L-b): separators are the
 *    CANCELLED_SEPARATORS list (single/double space, tab,
 *    double tab, -/--, _/__, ' - ', ' -', '- ', ., .., /, //,
 *    |, ||, :, ::, ;, ;;, backslash, VT, FF, CR, NBSP,
 *    joined); padding is ONE lead and/or trail character from
 *    space/tab/newline/CR/VT/FF/NBSP, or a double space/tab
 *    on one side, for the common separators (space/-/_
 *    /joined) and the allowlist separator forms; trailing
 *    punctuation is exactly one of . ! , : ; or !!, and
 *    bracketed forms are (...) / [...] whole-status, same
 *    bases. Outside that boundary — triple-or-longer padding
 *    or separator runs, mixed padding characters, padding
 *    COMBINED with punctuation/brackets, padded exotic
 *    separators, zero-width or accented negations — a
 *    JS-not-cancelled spelling still hides in SQL only. The
 *    corpus test pins examples of each declared class.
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

/** Every generated whole-status negated spelling (lowercase;
 * SQL equals is case-insensitive, JS normalises case). */
export const NEGATED_CANCELLED_SPELLINGS: string[] = [...new Set([
  ...CANCELLED_NEGATORS.flatMap((negator) =>
    CANCELLED_STEMS.flatMap((stem) =>
      CANCELLED_SEPARATORS.map((sep) => `${negator}${sep}${stem}`))),
  ...UNCANCELLED_FORMS,
  // Fullwidth spellings of the common separators, lowercase
  // and uppercase (RED 799 L6): ＮＯＴ_ＣＡＮＣＥＬＬＥＤ is
  // JS-not-cancelled, and SQL IN-insensitive cannot be trusted
  // to fold fullwidth case in every locale, so both ride.
  ...CANCELLED_NEGATORS.flatMap((negator) =>
    CANCELLED_STEMS.flatMap((stem) =>
      [' ', '-', '_', ''].flatMap((sep) => [
        toFullwidth(`${negator}${sep}${stem}`),
        toFullwidth(`${negator}${sep}${stem}`.toUpperCase()),
        // Fullwidth words with the ASCII separator kept
        // (ＮＯＴ_ＣＡＮＣＥＬＬＥＤ, RED 799 L6 named form).
        `${toFullwidth(negator)}${sep}${toFullwidth(stem)}`,
        `${toFullwidth(negator.toUpperCase())}${sep}${toFullwidth(stem.toUpperCase())}`,
      ]))),
  ...UNCANCELLED_FORMS.slice(0, 4).flatMap((form) => [toFullwidth(form), toFullwidth(form.toUpperCase())]),
  // Padded / trailing-punctuation spellings of the common
  // separators (RED 798 L2): ' NOT_CANCELLED ',
  // 'NOT_CANCELLED.' judge not-cancelled in JS (segments ignore
  // the padding), so SQL must rescue them too.
  ...CANCELLED_NEGATORS.flatMap((negator) =>
    CANCELLED_STEMS.flatMap((stem) =>
      [' ', '-', '_', ''].flatMap((sep) => {
        const base = `${negator}${sep}${stem}`
        return [` ${base}`, `${base} `, ` ${base} `, `${base}.`, `${base}!`, ` ${base}.`]
      }))),
  ...UNCANCELLED_FORMS.flatMap((form) => [` ${form}`, `${form} `, ` ${form} `, `${form}.`]),
  // Tab/newline-padded spellings (RED 799 L6): JS segments
  // ignore the padding, so '\tNOT_CANCELLED\n' must rescue.
  ...CANCELLED_NEGATORS.flatMap((negator) =>
    CANCELLED_STEMS.flatMap((stem) =>
      [' ', '-', '_', ''].flatMap((sep) => {
        const base = `${negator}${sep}${stem}`
        return ['\t', '\n'].flatMap((lead) => [`${lead}${base}`, `${base}${lead}`, ...['\t', '\n'].map((trail) => `${lead}${base}${trail}`)])
      }))),
  ...UNCANCELLED_FORMS.flatMap((form) => [`\t${form}`, `${form}\n`, `\t${form}\n`]),
  // RED 800 L-b widened classes, common separators only:
  // VT/FF/NBSP/CR padding (lead, trail, both), double-space /
  // double-tab lead and trail, trailing , : ; !! and
  // bracketed whole-status forms. Combinations of padding
  // with punctuation/brackets are the declared remainder.
  ...CANCELLED_NEGATORS.flatMap((negator) =>
    CANCELLED_STEMS.flatMap((stem) =>
      [' ', '-', '_', ''].flatMap((sep) => {
        const base = `${negator}${sep}${stem}`
        return [
          ...['\v', '\f', '\u00a0', '\r'].flatMap((pad) => [`${pad}${base}`, `${base}${pad}`, `${pad}${base}${pad}`]),
          `  ${base}`, `${base}  `, `\t\t${base}`, `${base}\t\t`,
          `${base},`, `${base}:`, `${base};`, `${base}!!`,
          `(${base})`, `[${base}]`,
        ]
      }))),
  ...UNCANCELLED_FORMS.flatMap((form) => [
    ...['\v', '\f', '\u00a0', '\r'].flatMap((pad) => [`${pad}${form}`, `${form}${pad}`, `${pad}${form}${pad}`]),
    `  ${form}`, `${form}  `, `${form},`, `${form}:`, `${form};`, `${form}!!`,
    `(${form})`, `[${form}]`,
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
 * Generated allowlist spellings (RED 800 L-a): the rescue is
 * not exact-string only. Each allowlisted status rescues in
 * every separator form (FINAL-CALL, FINAL CALL, FINAL.CALL,
 * joined, double separators, ...), with the same padding
 * class as the negations (FINAL_CALL␣, ␣FINAL_CALL, tab/VT/
 * FF/NBSP/CR, double space) and the same trailing-
 * punctuation / bracketed class (LAST_CHANCE!) on the common
 * separators (underscore/space/hyphen), exactly as the
 * negations. Padding combined with punctuation, padded
 * exotic-separator forms, and unlisted c+a+n+l compounds
 * remain the declared SQL-only fail-closed remainder.
 */
export const NON_CANCELLED_ALLOWLIST_SPELLINGS: string[] = [...new Set(
  NON_CANCELLED_STATUS_ALLOWLIST.flatMap((status) => {
    const words = status.toLowerCase().split('_')
    const bases = ['_', '-', ' ', '', '.', '/', '|', ':', ';', '\t', '__', '--', ' - ']
      .map((sep) => words.join(sep))
    const common = ['_', '-', ' '].map((sep) => words.join(sep))
    return [...bases, ...common.flatMap((base) => [
      ...[' ', '\t', '\n', '\r', '\v', '\f', '\u00a0'].flatMap((pad) => [`${pad}${base}`, `${base}${pad}`, `${pad}${base}${pad}`]),
      `  ${base}`, `${base}  `,
      `\t${base}\n`, `\n${base}\t`,
      `${base}.`, `${base}!`, `${base},`, `${base}:`, `${base};`, `${base}!!`,
      `(${base})`, `[${base}]`,
    ])]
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
export const NOT_CANCELLED_STATUS_WHERE = {
  OR: [
    {
      NOT: {
        AND: CANCELLED_SQL_REQUIRED_LETTERS.map((letter) => ({
          OR: CANCELLED_SQL_LETTER_VARIANTS[letter].map((variant) => ({
            status: { contains: variant, mode: 'insensitive' as const },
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

/** The positive arm, for consumers that select cancelled rows. */
export const CANCELLED_STATUS_WHERE = { NOT: NOT_CANCELLED_STATUS_WHERE }
