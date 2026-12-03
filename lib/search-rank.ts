import { tagForms } from '@/lib/ai-search-rank'

/**
 * How many rows of a /search result the page shows before "Show more",
 * and how many the ranked fetch gathers at once. The fetch bound is
 * the board's own exact-set scale (lib/board-feed's
 * BOARD_EXACT_RAW_THRESHOLD is the same 2000): a search scope whose
 * shaped set fits under it is ranked whole, so the slices a visitor
 * pages through are slices of one fixed list. The stated total never
 * comes from this module — it is lib/count-truth's, via
 * lib/search-feed's searchStatedTotal, over the feed's full set.
 */
export const SEARCH_PAGE_SIZE = 40
export const SEARCH_FETCH_LIMIT = 2000

/** The row fields a match judgement reads — the board feed's own arms. */
export interface SearchMatchEvent {
  title: string
  venueName?: string | null
  venueAddress?: string | null
  suburb?: string | null
  category: string
  subTags?: string[] | null
}

export interface SearchMatchQuery {
  /** The feed's search string (the board args' `search`): the person's words, joined. */
  search: string
  /** The one category the query resolved to, or '' when it resolved to none or several. */
  category: string
}

/**
 * The words the board feed matches on, derived exactly as boardWhere
 * derives them from the same string (split, trim, longer than one
 * character, at most six) — the classification below must judge the
 * same words the feed matched, or it would call rows loose that the
 * feed never admitted on a tag, and the reverse.
 */
export function searchMatchWords(search: string): string[] {
  return search.split(/\s+/).map((w) => w.trim()).filter((w) => w.length > 1).slice(0, 6)
}

/** A word evidenced by the row's own text fields — boardWhere's text arms. */
function textHit(event: SearchMatchEvent, word: string): boolean {
  const w = word.toLowerCase()
  return [event.title, event.venueName, event.suburb, event.venueAddress]
    .some((field) => !!field && field.toLowerCase().includes(w))
}

export type SearchMatchClass = 'strong' | 'loose'

/**
 * How one result earned its place (audit v3 N8). Strong: the exact
 * phrase is in the title; or every word is evidenced by the row's own
 * text; or the row sits in the category the person asked for with at
 * least one word of text evidence beside it; or the query carried no
 * words at all, so the category/filter set is the whole ask and
 * nothing in it is "loose". Loose: the row is in the set, but at least
 * one word was carried only by a catalogue tag and none of the strong
 * shapes holds — the preschool concert whose title never says "jazz"
 * and is here because it is filed under the Jazz tag. The category
 * gate alone does not rescue a row: the feed already restricts the
 * set to the parsed category, so within it the tag-only rows are
 * exactly the over-promise the audit named.
 */
export function classifySearchEvent(event: SearchMatchEvent, query: SearchMatchQuery): SearchMatchClass {
  const words = searchMatchWords(query.search)
  if (!words.length) return 'strong'
  const phrase = query.search.trim().toLowerCase()
  if (phrase && (event.title ?? '').toLowerCase().includes(phrase)) return 'strong'
  let textWords = 0
  for (const word of words) if (textHit(event, word)) textWords++
  if (textWords === words.length) return 'strong'
  if (query.category && event.category === query.category && textWords > 0) return 'strong'
  // A row the feed admitted matched every word somewhere — its text
  // fields or boardWhere's tag arm (subTags holding one of the word's
  // tagForms). A word with no text evidence here was carried by the
  // tag arm alone, which is what makes the row loose.
  return 'loose'
}

/** The tag that carried the loose rows, named for the group label. */
function looseTagFor(loose: readonly SearchMatchEvent[], query: SearchMatchQuery): string {
  const forms = new Set<string>()
  for (const word of searchMatchWords(query.search)) for (const form of tagForms(word)) forms.add(form)
  const counts = new Map<string, number>()
  for (const event of loose) {
    for (const tag of event.subTags ?? []) {
      if (forms.has(tag)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  let best = ''
  let bestCount = 0
  for (const [tag, count] of counts) {
    if (count > bestCount) { best = tag; bestCount = count }
  }
  return best || query.category
}

export interface RankedSearch<T> {
  /** Strong rows first, then loose rows; the feed's order stands inside each class. */
  ranked: T[]
  /** Index into `ranked` where the loose group starts, or null when there is no labelled group. */
  looseStart: number | null
  /** The matched tag the loose group is labelled with ("More tagged …"). */
  looseTag: string
}

/**
 * One stable partition of the result set: exact-phrase and category
 * matches above loose tag matches, with no reordering inside either
 * class, so paging through the list (the page's first slice, then
 * "Show more" slices of this same array) can never re-rank between
 * pages. The loose group is labelled only when it follows a strong
 * group — a set that is all loose is just the list, and a set with no
 * loose rows has nothing to label.
 */
export function rankSearchEvents<T extends SearchMatchEvent>(events: readonly T[], query: SearchMatchQuery): RankedSearch<T> {
  const strong: T[] = []
  const loose: T[] = []
  for (const event of events) {
    (classifySearchEvent(event, query) === 'loose' ? loose : strong).push(event)
  }
  if (!strong.length || !loose.length) return { ranked: [...strong, ...loose], looseStart: null, looseTag: '' }
  return { ranked: [...strong, ...loose], looseStart: strong.length, looseTag: looseTagFor(loose, query) }
}
