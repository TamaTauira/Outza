/**
 * Cancelled-status judgement — ONE definition (RED 797 M-a).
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
 * SQL shape: exact-equals rescue for the generated negated
 * spellings, otherwise NOT-contains over compact stem fragments
 * ('canc' covers cancelled/canceled/cancellation and accented
 * cancélled; 'celled'/'elled' cover zero-width splits at any
 * position; fullwidth fragments cover ＣＡＮＣＥＬＬＥＤ).
 * Declared residuals, fail-closed in SQL only: negated forms
 * with separator runs outside the generated set (triple spaces,
 * mixed separators), zero-width/accented negations, and
 * non-stem statuses containing a fragment (e.g. CANCER) are
 * excluded by SQL discovery while JS does not label them
 * cancelled. No residual lets a JS-cancelled row through SQL.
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
]

/** Compact contains fragments covering every stem spelling. */
export const CANCELLED_SQL_FRAGMENTS = [
  'canc', 'celled',
  toFullwidth('canc'), toFullwidth('celled'),
] as const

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
 * carries no stem fragment at all.
 */
export const NOT_CANCELLED_STATUS_WHERE = {
  OR: [
    {
      NOT: {
        OR: CANCELLED_SQL_FRAGMENTS.map((fragment) => ({
          status: { contains: fragment, mode: 'insensitive' as const },
        })),
      },
    },
    // One IN arm, not ~100 equals arms: this where rides every
    // board/Ask query and per-row OR evaluation timed out live
    // search (RED 797 M-b measurement). Second, so ordinary
    // rows short-circuit on the fragment arm.
    { status: { in: NEGATED_CANCELLED_SPELLINGS, mode: 'insensitive' as const } },
  ],
}

/** The positive arm, for consumers that select cancelled rows. */
export const CANCELLED_STATUS_WHERE = { NOT: NOT_CANCELLED_STATUS_WHERE }
