import { isPaidListing } from '@/lib/quality'
import type { AiFilters } from '@/lib/ai-search-parse'
import { areaGroupForPlace, CATEGORIES, matchesAreaGroup, type BoardAreaGroup } from '@/lib/categories'
import { boardCitiesFor, boardCityForPlace, CITY_NAMES } from '@/lib/cities'
import { foldSearchText, hasLgbtiText, isLgbtiTerm, NON_PLURAL_WORDS } from '@/lib/search-fold'

export const ASK_LIMIT = 8

export interface AskRow {
  id: string
  title: string
  description?: string | null
  date: Date | string
  time: string | null
  venueName: string
  venueAddress?: string | null
  suburb: string | null
  city: string
  category: string
  subTags?: string[] | null
  isFree: boolean
  price: string | null
  priceMin: number | null
  /** Stored flag. Ask treats it as a wider net, not a requirement, when the query inferred LGBTIQ+. */
  isLGBTI?: boolean
  views?: number
  _count?: { savedBy: number; attendees: number }
}

function dayKey(date: Date | string): string {
  if (typeof date === 'string') return date.slice(0, 10)
  return date.toISOString().slice(0, 10)
}

function fold(value: string | null | undefined): string {
  return foldSearchText(value)
}

/** Combined Music tags keyed by each single word a person types for them. */
const COMBINED_GENRE_TAGS: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {}
  for (const tag of CATEGORIES.find((c) => c.name === 'Music')?.subTags ?? []) {
    const parts = tag.toLowerCase().split(/[\s/&]+/).filter(Boolean)
    if (parts.length < 2) continue
    for (const part of parts) (out[part] ??= []).push(tag)
  }
  return out
})()

/** Singular/plural and the Market vs Markets tag the catalogue actually stores. */
export function tagForms(word: string): string[] {
  const stem = word.toLowerCase()
  const forms = new Set<string>([stem, stem[0].toUpperCase() + stem.slice(1)])
  // A non-plural word ("blues") gains no de-pluralised form: that form is
  // a different word ("blue"), and no tag is filed under it.
  if (!NON_PLURAL_WORDS.has(stem)) {
    if (stem.endsWith('s')) forms.add(stem.slice(0, -1))
    else forms.add(`${stem}s`)
  }
  // The catalogue files some genres under combined tags ("Folk/Acoustic",
  // "Electronic/EDM", "Hip Hop", "World Music"). A person types one side
  // of the combination; the stored tag is the whole combination. Without
  // the full tag among the forms, neither the SQL hasSome arm nor tagHit
  // can ever reach a listing filed under it unless its prose happens to
  // repeat the typed word. Music's tags only: descriptive two-word tags
  // elsewhere ("Food Fair", "Wine Tasting") are not genres, and expanding
  // them would make ordinary words like "food" and "wine" behave as
  // catalogue topics, which the topic-word tests pin against.
  for (const tag of COMBINED_GENRE_TAGS[stem] ?? []) forms.add(tag)
  if (stem === 'market' || stem === 'markets') {
    forms.add('Market')
    forms.add('Markets')
  }
  // The catalogue files films under "Film"; the word people type is "movie".
  if (stem === 'movie' || stem === 'movies') {
    forms.add('film')
    forms.add('Film')
  }
  for (const form of [...forms]) {
    if (form.length > 1) forms.add(form[0].toUpperCase() + form.slice(1).toLowerCase())
  }
  return [...forms]
}

function placeBlob(row: AskRow): string {
  return fold([row.suburb, row.venueName, row.venueAddress].filter(Boolean).join(' '))
}

function titleBlob(row: AskRow): string {
  return fold(row.title)
}

function tagBlob(row: AskRow): string {
  return fold((row.subTags ?? []).join(' '))
}

type Strength = 'title' | 'description' | 'place' | 'tag' | 'partial' | 'lgbti' | 'none'

/** Whole words only, so "market" matches Markets but not Haymarket, and "gay" does not match Gaylard. */
function hasWord(blob: string, word: string): boolean {
  const forms = new Set([word])
  if (!NON_PLURAL_WORDS.has(word)) {
    if (word.length > 3 && word.endsWith('s')) forms.add(word.slice(0, -1))
    else forms.add(`${word}s`)
  }
  return blob.split(' ').some((token) => forms.has(token))
}

function tagHit(row: AskRow, word: string): boolean {
  return tagForms(word).some((form) => (row.subTags ?? []).some((tag) => tag.toLowerCase() === form.toLowerCase()))
}

function wordInRow(row: AskRow, blobs: string[], word: string): boolean {
  return blobs.some((blob) => hasWord(blob, word)) || tagHit(row, word)
}

/**
 * Title and description are both real matches. A queer synonym in the title counts
 * for any of gay / queer / lgbt / pride / lgbtiq. The stored flag only adds rows.
 */
function strengthFor(row: AskRow, keywords: string[], widen: boolean): Strength {
  if (!keywords.length && !widen) return 'title'
  const title = titleBlob(row)
  const description = fold(row.description)
  const place = placeBlob(row)
  const tags = tagBlob(row)
  const blobs = [title, description, place, tags]
  const required = keywords.filter((word) => !isLgbtiTerm(word))
  if (required.length) {
    const matched = required.filter((word) => wordInRow(row, blobs, word)).length
    if (matched < required.length) {
      // A relaxed pass (one keyword in SQL) hands back rows that match only some of
      // the person's words. Those are partial matches — ranked by how many words
      // hit — not full matches, and not nothing.
      if (required.length >= 2 && matched > 0) return 'partial'
      return 'none'
    }
  }

  const inTitle = (word: string) => (isLgbtiTerm(word) ? hasLgbtiText(title) : hasWord(title, word))
  if (keywords.length && keywords.every(inTitle) && required.every((word) => hasWord(title, word))) return 'title'
  if (widen && hasLgbtiText(title) && required.every((word) => hasWord(title, word))) return 'title'

  const inDescription = (word: string) => (isLgbtiTerm(word) ? hasLgbtiText(description) : hasWord(description, word))
  if (keywords.length && keywords.every((word) => inDescription(word) || hasWord(title, word)) && required.every((word) => hasWord(title, word) || hasWord(description, word))) return 'description'
  if (widen && hasLgbtiText(description) && required.every((word) => hasWord(title, word) || hasWord(description, word))) return 'description'

  if (keywords.length && keywords.every((word) => hasWord(place, word) || (isLgbtiTerm(word) && hasLgbtiText(place)))) return 'place'
  if (keywords.length && keywords.every((word) => hasWord(tags, word) || tagHit(row, word) || (isLgbtiTerm(word) && hasLgbtiText(tags)))) return 'tag'
  if (widen && row.isLGBTI) return 'lgbti'
  return 'none'
}

/** How many of the person's topic words a row matches at all (any field or tag). */
export function matchedWordCount(row: AskRow, required: string[]): number {
  if (!required.length) return 0
  const blobs = [titleBlob(row), fold(row.description), placeBlob(row), tagBlob(row)]
  return required.filter((word) => wordInRow(row, blobs, word)).length
}

/**
 * True when a row whole-word matches every non-LGBTI keyword somewhere —
 * the ranker's own test, exported so SQL retrieval can be held to it.
 * The SQL `contains` scan alone lets "Marketing" impersonate "market":
 * business courses passed the strict AND on substrings and consumed the
 * candidate budget while the topic's own rows were never fetched.
 */
export function rowMatchesWords(row: AskRow, keywords: string[]): boolean {
  const required = keywords.map((word) => word.toLowerCase()).filter((word) => !isLgbtiTerm(word))
  if (!required.length) return true
  return matchedWordCount(row, required) === required.length
}

/**
 * Whether a rescued row earns its place in the results. The broadened
 * pass and the keyword-free fallback exist to rescue a sentence whose
 * strict AND failed; a row that matched only one generic word of three
 * is not a rescue, it is noise wearing a near-miss note — "underwater
 * basket weaving" returned arts listings whose descriptions happen to
 * say "weaving". So a rescued row must cover the ask: when the sentence
 * has a topic word, the row must match one — in its text or tags, or by
 * being filed under that category (a Wellness row need not repeat the
 * word "wellness" to be about wellness). When the sentence has no topic
 * word, the row must match a fair share of it — half its words, rounded
 * up: one word of two is a near-miss ("food and wine" answers with
 * food-only and wine-only rows), one word of three is a coincidence.
 * The strict pass is untouched (its rows matched every word by
 * definition), and an LGBTIQ+ ask keeps the rows its flag admitted —
 * the flag is that leg of the ask, the way the widen clause treats it
 * everywhere else.
 */
export function broadenedRowQualifies(row: AskRow, keywords: string[], lgbtiq: boolean): boolean {
  const required = keywords.map((word) => word.toLowerCase()).filter((word) => !isLgbtiTerm(word))
  if (!required.length) return true
  if (lgbtiq && row.isLGBTI) return true
  const topics = required.filter((word) => isTopicWord(word))
  if (topics.length) {
    if (topics.some((word) => word === row.category.toLowerCase())) return true
    return matchedWordCount(row, topics) >= 1
  }
  return matchedWordCount(row, required) >= Math.ceil(required.length / 2)
}

const TOPIC_TAGS = new Set(CATEGORIES.flatMap((c) => c.subTags.map((t) => t.toLowerCase())))

/**
 * A word that names something the catalogue files events under — a
 * subTag (market, yoga, comedy, classical) or a category. Topic words
 * are what a sentence is *about*; the sentence's other content words
 * (lunch, dinner, class) are not, and the two must not be weighted —
 * or rescued — as if they were interchangeable.
 */
export function isTopicWord(word: string): boolean {
  const w = word.toLowerCase()
  if (CATEGORIES.some((c) => c.name.toLowerCase() === w)) return true
  return tagForms(w).some((form) => TOPIC_TAGS.has(form.toLowerCase()))
}

/**
 * Partial-match credit in word units: a matched topic word counts two,
 * a matched generic word one. A markets ask broadened to an OR pool
 * therefore ranks its markets (topic) above rows that only matched the
 * sentence's second, generic word (lunch) — by score, not by luck.
 */
function matchedWordUnits(row: AskRow, required: string[]): number {
  if (!required.length) return 0
  const blobs = [titleBlob(row), fold(row.description), placeBlob(row), tagBlob(row)]
  return required.reduce((units, word) => units + (wordInRow(row, blobs, word) ? (isTopicWord(word) ? 2 : 1) : 0), 0)
}

function inRange(row: AskRow, filters: Pick<AiFilters, 'dateFrom' | 'dateTo' | 'city' | 'suburb' | 'isFree'>, focusGroup?: BoardAreaGroup): boolean {
  const day = dayKey(row.date)
  if (day < filters.dateFrom || day > filters.dateTo) return false
  // A region board's rows file under its member cities too (Newcastle files
  // under its own name on the Sydney board), so the test is membership in
  // the board's city set — the same set the route's SQL clause reads — not
  // equality with the board's own name.
  if (filters.city && !boardCitiesFor(filters.city).includes(row.city)) return false
  if (filters.suburb) {
    if (focusGroup) {
      // A folded-in place focus (Newcastle, Wollongong) is an area, not text
      // to scan for: membership follows the board's area group — filed city
      // or suburb — the predicate shapeBoard applies. A contains scan for
      // the place's name would drop the area's own suburbs (Hamilton,
      // Dapto), whose listings never have to say the place's name.
      if (!matchesAreaGroup(row, filters.city, focusGroup)) return false
    } else {
      const want = filters.suburb.toLowerCase()
      const blob = placeBlob(row)
      if (!blob.includes(want)) return false
    }
  }
  if (filters.isFree && isPaidListing(row)) return false
  return true
}

/**
 * Title matches come first. A description match still counts when nothing in a
 * title says the word. An inferred LGBTIQ+ topic adds tagged listings behind
 * those title matches; it never removes a listing whose title or description hit.
 */
export function rankAskRows<T extends AskRow>(rows: T[], filters: Pick<AiFilters, 'keywords' | 'category' | 'subTag' | 'dateFrom' | 'dateTo' | 'city' | 'suburb' | 'isFree' | 'lgbtiq'>, limit = ASK_LIMIT): T[] {
  const keywords = filters.keywords.map((word) => word.toLowerCase())
  const required = keywords.filter((word) => !isLgbtiTerm(word))
  const widen = filters.lgbtiq || keywords.some((word) => isLgbtiTerm(word))
  // The area group a folded-in place focus names on this board, if any —
  // resolved exactly as the route resolves it for its SQL narrowing.
  const focusGroup = filters.city && filters.suburb && !CITY_NAMES.includes(filters.suburb) && boardCityForPlace(filters.suburb) === filters.city
    ? areaGroupForPlace(filters.city, filters.suburb)
    : undefined
  const pool = rows.filter((row) => inRange(row, filters, focusGroup))
  const scored = pool.map((row) => ({ row, strength: strengthFor(row, keywords, widen) }))
  const titles = scored.filter((item) => item.strength === 'title')
  const descriptions = scored.filter((item) => item.strength === 'description')
  const places = scored.filter((item) => item.strength === 'place')
  const tags = scored.filter((item) => item.strength === 'tag')
  const partials = scored.filter((item) => item.strength === 'partial')
  const flags = scored.filter((item) => item.strength === 'lgbti')
  // Filed under the genre the person named (the parser's subTag) is the
  // strongest fidelity signal a row can carry: the listing IS a jazz
  // night, not a gig whose prose happens to mention jazz. A filed row
  // that fully matches the person's words therefore joins the title
  // branches instead of being tiered out by them, and the genre boost
  // below lifts it over incidental prose mentions in the open branch.
  // Partial matches are excluded — a filed row missing some of the
  // person's words stays partial, behind every full match.
  const filed = scored.filter((item) => !!filters.subTag && item.strength !== 'partial' && item.strength !== 'none'
    && (item.row.subTags ?? []).some((tag) => tag.toLowerCase() === filters.subTag.toLowerCase()))
  const withFiled = (list: typeof scored) => [...filed, ...list.filter((item) => !filed.includes(item))]
  let chosen = titles
  if (!keywords.length && !widen) chosen = scored
  else if (titles.length && !widen) chosen = withFiled(titles)
  else if (titles.length) chosen = withFiled([...titles, ...descriptions, ...flags])
  // No title matched every word, so the full matches in the weaker tiers stand
  // first and partial matches (the relaxed pass's rows) fill in behind them.
  // A title-tier full match stays exact: "Queen Victoria Market" returns that
  // market, not every other row that happens to say "market".
  else chosen = [...descriptions, ...places, ...tags, ...partials, ...flags]
  const strengthScore: Record<Strength, number> = { title: 5, description: 3, place: 2, tag: 2, partial: 1, lgbti: 1, none: 0 }
  const ranked = chosen
    .map((item) => {
      const title = titleBlob(item.row)
      const hits = keywords.reduce((n, word) => n + (hasWord(title, word) ? 2 : 0), 0)
      const synonym = widen && hasLgbtiText(title) ? 1 : 0
      const categoryBoost = filters.category && item.row.category === filters.category ? 1 : 0
      const subTagBoost = filters.subTag && (item.row.subTags ?? []).includes(filters.subTag) ? 1 : 0
      // The genre boost proper: a filed row (see `filed` above) outranks
      // an incidental prose mention of the same word — description tier
      // (300) plus the tag evidence must not lose to a description that
      // merely says the genre's name. It never lifts a partial match:
      // partials are scored by matchedWordUnits alone, so a filed row
      // missing some of the person's words cannot jump a full match.
      const genreBoost = filters.subTag && item.strength !== 'partial' && item.strength !== 'none'
        && (item.row.subTags ?? []).some((tag) => tag.toLowerCase() === filters.subTag.toLowerCase()) ? 150 : 0
      // Topic weighting lives in matchedWordUnits alone (a topic word's
      // tag hit already counts there, via wordInRow). A second flat
      // boost for the same tag evidence double-counted it: a row
      // matching one topic word by tag alone outscored a row matching
      // two of the person's actual words, and on full matches it
      // reordered equal title hits by invisible tag metadata instead
      // of start time — an untagged 8am market lost to a tagged 10am
      // one. Markets' soft home is the unit weighting: in a broadened
      // pool a market row's topic units (2) beat a generic word's (1).
      const partialHits = item.strength === 'partial' ? matchedWordUnits(item.row, required) * 30 : 0
      const pop = (item.row._count?.savedBy ?? 0) + (item.row._count?.attendees ?? 0) + Math.min(item.row.views ?? 0, 50) / 50
      return { item, score: strengthScore[item.strength] * 100 + hits * 10 + synonym + categoryBoost + subTagBoost + genreBoost + partialHits + pop }
    })
    .sort((a, b) => b.score - a.score || dayKey(a.item.row.date).localeCompare(dayKey(b.item.row.date)) || (a.item.row.time ?? '').localeCompare(b.item.row.time ?? ''))
  return ranked.slice(0, limit).map((entry) => entry.item.row)
}

/**
 * When every keyword together is too tight, the longest topic word is enough.
 * Four letters is the floor: "food" and "wine" are real topics, while a
 * three-letter needle ("art", "gig") substring-matches half the catalogue.
 */
export function relaxedKeywords(keywords: string[]): string[] | null {
  if (keywords.length < 2) return null
  const longest = [...keywords].sort((a, b) => b.length - a.length)[0]
  if (!longest || longest.length < 4) return null
  return [longest]
}

/**
 * The keyword the Ask fidelity line may honestly name (P5 / audit H12,
 * copy part): the first supplied topic keyword that matched NOTHING in
 * the rows actually being shown, or null when no such claim is true.
 *
 * The test is the ranker's own — a row matches a word when it whole-word
 * matches in title, description or place, or carries the word's tag
 * form (matchedWordCount). A description-tier match is a match: a gig
 * whose prose says "jazz" makes "No jazz in …" false, so the line stays
 * silent and the generic near-miss note covers the answer. The line is
 * therefore reserved for the answers the fallback passes produced —
 * rows that matched none of the person's words at all.
 *
 * Only topic words (isTopicWord — a catalogue subTag or category name)
 * can be named: a junk or glue word ("asdf", "lunch") failing is not a
 * fact worth a headline, and naming one would read as nonsense. LGBTI
 * terms are never candidates (rowMatchesWords excludes them for the
 * same reason: the flag, not the word, is that leg of the ask).
 * Read-only: this never changes what rankAskRows returns.
 */
export function keywordMiss<T extends AskRow>(rows: T[], filters: Pick<AiFilters, 'keywords' | 'lgbtiq'>): string | null {
  if (!rows.length) return null
  const pairs = filters.keywords
    .map((raw) => ({ raw, word: raw.toLowerCase() }))
    .filter(({ word }) => !isLgbtiTerm(word))
  if (!pairs.length) return null
  const candidate = pairs.find(({ word }) => isTopicWord(word))
  if (!candidate) return null
  // A row filed under the candidate's own category is about that word
  // whether or not its text repeats it — the same reading
  // broadenedRowQualifies gives category words ("a Wellness row need
  // not repeat the word 'wellness' to be about wellness"). Without
  // this, a category-only answer would print "No wellness in … —
  // closest wellness is below" over a list of wellness listings.
  if (rows.some((row) => row.category.toLowerCase() === candidate.word)) return null
  const required = pairs.map(({ word }) => word)
  if (rows.some((row) => matchedWordCount(row, required) > 0)) return null
  return candidate.raw
}
