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
const APP_INTERNAL_SEPARATORS = [' ', '-', '_', ':', '.', '/'] as const
/** Glued filler words: [testgig / [qagig are test rows, not words. */
export const BRACKET_GLUED_FILLERS = ['gig', 'event', 'show', 'night', 'listing'] as const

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
  for (const state of ['pending', 'unconfirmed']) {
    for (const sep of MODEL_SEPARATORS) arms.push(contains(`[model${sep}${state}`))
    arms.push(contains(`[model${state}`), contains(`[ model ${state}`),
      contains(toFullwidth(`[model ${state}`)))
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
const BRACKET_JS = new RegExp(
  String.raw`[\[(]\s*(?:(?:qa|test)(?:[^\p{L}\p{N}]|$)|test\d|(?:qa|test)(?:${FILLER_ALT})|model[^\p{L}\p{N}]?(?:pending|unconfirmed))`,
  'iu')
const BRACKET_APP_JS = new RegExp(
  String.raw`[\[(]\s*(?:app[^\p{L}\p{N}]test(?:[^\p{L}\p{N}]|$)|apptest(?:[^\p{L}\p{N}]|$))`,
  'iu')

/** JS judgement for the bracket grammar; a superset of the SQL arms. */
export function bracketMarkerHeldBack(
  title: string | null | undefined,
  options: { includeApp?: boolean } = {},
): boolean {
  const folded = (title ?? '').normalize('NFKC')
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
