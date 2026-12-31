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
 * circled forms. Every stem
 * (cancelled/canceled/cancellation) carries all four letters,
 * and no obfuscation in the corpus classes — zero-width
 * insertion (letters stay plain), accent replacement,
 * fullwidth replacement, mixed, applied simultaneously at up
 * to three (or any number of) positions — can remove a letter
 * from its variant set, so no such spelling passes SQL.
 * Ordinary statuses cannot match: SCHEDULED/RESCHEDULED carry
 * no a/n, POSTPONED no c/a/l, SOLD_OUT no c/a/n, ON_SALE no c.
 * The negated spellings rescue by exact IN (one arm, second,
 * so ordinary rows short-circuit on the letter arm), including
 * space-padded and trailing-punctuation forms of the common
 * separators (RED 798 L2).
 *
 * Declared residuals, accurate as of RED 798:
 *  - Fail-closed in SQL only (SQL hides, JS does not label
 *    cancelled): any non-stem status containing c+a+n+l in
 *    variant forms (e.g. 'CANCELLATION_PENDING' is JS-cancelled
 *    anyway; 'CLINICAL'/'CANAL_LOCK' style compounds hide);
 *    negated forms with separator runs outside the generated
 *    set (triple spaces, mixed separators), zero-width or
 *    accented negations, and padded negations of the exotic
 *    separators (only space/_/-/joined spellings carry padded
 *    variants).
 *  - Fail-open in SQL only: a JS-cancelled spelling whose c, a,
 *    n or l appears ONLY in an exotic NFKC fold outside the
 *    variant lists (mathematical 𝑎, superscript, squared
 *    forms) passes the SQL arm; every surface that shapes rows
 *    in JS still holds it, and the corpus test pins the
 *    boundary. No zero-width/accent/fullwidth/mixed spelling,
 *    at any obfuscation count, is in this class.
 */
export const CANCELLED_STEMS = ['cancelled', 'canceled', 'cancellation'] as const
export const CANCELLED_NEGATORS = ['not', 'never'] as const
export const CANCELLED_SEPARATORS = [' ', '  ', '\t', '-', '_', '.', '/', '|', ':', '', '\u00a0'] as const
export const UNCANCELLED_FORMS = [
  'uncancelled', 'uncanceled', 'un-cancelled', 'un-canceled',
  'un_cancelled', 'un_canceled', 'un cancelled', 'un canceled',
] as const

const toFullwidth = (value: string) =>
  value.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).replace(/ /g, '\u3000')

/** Every generated whole-status negated spelling (lowercase;
 * SQL equals is case-insensitive, JS normalises case). */
export const NEGATED_CANCELLED_SPELLINGS: string[] = [
  ...CANCELLED_NEGATORS.flatMap((negator) =>
    CANCELLED_STEMS.flatMap((stem) =>
      CANCELLED_SEPARATORS.map((sep) => `${negator}${sep}${stem}`))),
  ...UNCANCELLED_FORMS,
  // Fullwidth spellings of the common separators.
  ...CANCELLED_NEGATORS.flatMap((negator) =>
    CANCELLED_STEMS.flatMap((stem) =>
      [' ', '-', '_', ''].map((sep) => toFullwidth(`${negator}${sep}${stem}`)))),
  ...UNCANCELLED_FORMS.slice(0, 4).map(toFullwidth),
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
]

/**
 * Letter variants for the SQL conjunction (RED 798 M1): plain
 * first (ordinary rows short-circuit), then fullwidth,
 * precomposed accents that NFKD-decompose to the letter, and
 * circled folds. Generated per required letter
 * so the corpus test can prove every variant JS-folds back.
 */
export const CANCELLED_SQL_LETTER_VARIANTS: Record<string, string[]> = {
  c: ['c', 'ｃ', 'Ｃ', 'ç', 'ć', 'ĉ', 'ċ', 'č', 'ⓒ', 'Ⓒ'],
  a: ['a', 'ａ', 'Ａ', 'á', 'à', 'â', 'ä', 'ã', 'å', 'ā', 'ă', 'ą', 'ǎ', 'ⓐ', 'Ⓐ'],
  n: ['n', 'ｎ', 'Ｎ', 'ñ', 'ń', 'ņ', 'ň', 'ⓝ', 'Ⓝ'],
  l: ['l', 'ｌ', 'Ｌ', 'ĺ', 'ļ', 'ľ', 'ⓛ', 'Ⓛ'],
}
/** The letters every cancelled stem carries. */
// n first: most ordinary statuses carry no n, so the AND
// short-circuits on the cheapest failing letter.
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
    // search (RED 797 M-b measurement). Second, so ordinary
    // rows short-circuit on the letter arm; the IN list is only
    // evaluated for rows carrying c+a+n+l.
    { status: { in: NEGATED_CANCELLED_SPELLINGS, mode: 'insensitive' as const } },
  ],
}

/** The positive arm, for consumers that select cancelled rows. */
export const CANCELLED_STATUS_WHERE = { NOT: NOT_CANCELLED_STATUS_WHERE }
