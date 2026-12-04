/**
 * The Ask constraint check (audit v4 C3). Before an answer renders,
 * every constraint the person actually stated — category, suburb,
 * daypart, budget — must either be satisfied by at least one shown
 * row or be named as a miss in the fidelity line. The old answer
 * could miss all four and say nothing (or worse, claim the opposite:
 * a 4:00pm stop described as an "evening listing").
 *
 * Pure and client-safe: it reads only the parsed filters and the rows
 * about to be shown, and every fact in the line it builds comes from
 * a shown row — the closest suburb named is a shown row's suburb,
 * the "from" price is a shown row's own lowest price. Nothing is
 * fabricated; if nothing matches, the line says so and the rows are
 * labelled closest matches by the line itself.
 */

export interface ConstraintFilters {
  category: string
  suburb: string
  timeOfDay: 'morning' | 'afternoon' | 'evening' | 'any'
  maxPrice: number | null
  isFree: boolean
}

export interface ConstraintRow {
  category: string
  suburb?: string | null
  venueName?: string | null
  time?: string | null
  isFree: boolean
  priceMin?: number | null
  price?: string | null
}

export type ConstraintName = 'category' | 'suburb' | 'daypart' | 'budget'

/** Night starts at 5pm — the same boundary the search route filters on. */
export const EVENING_START_MIN = 17 * 60

export function startMinutes(time?: string | null): number | null {
  const m = time?.match(/^(\d{1,2}):(\d{2})/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** A row's own lowest price: free is 0, an unknown price is null and can never satisfy a budget. */
export function rowLowestPrice(row: ConstraintRow): number | null {
  if (row.isFree) return 0
  if (typeof row.priceMin === 'number') return row.priceMin
  const m = row.price?.match(/\$\s*(\d+(?:\.\d+)?)/)
  return m ? Number(m[1]) : null
}

function rowInSuburb(row: ConstraintRow, suburb: string): boolean {
  const want = suburb.trim().toLowerCase()
  if (!want) return false
  if ((row.suburb ?? '').trim().toLowerCase() === want) return true
  // The venue-name fallback is only for rows whose suburb is unknown.
  // A row that DOES carry a suburb is where its suburb says it is:
  // a CBD venue named "Newtown Social Club" is not in Newtown, and
  // letting the name satisfy the ask silenced a real suburb miss
  // (audit v4 C3, red round 1).
  if ((row.suburb ?? '').trim()) return false
  return (row.venueName ?? '').toLowerCase().includes(want)
}

/**
 * Which stated constraints no shown row satisfies. An empty shown
 * set reports no misses — the empty state already says nothing
 * matched; this check exists for answers that show rows anyway.
 */
export function constraintMisses(f: ConstraintFilters, shown: ConstraintRow[]): ConstraintName[] {
  if (!shown.length) return []
  const misses: ConstraintName[] = []
  if (f.category && !shown.some((r) => r.category === f.category)) misses.push('category')
  if (f.suburb && !shown.some((r) => rowInSuburb(r, f.suburb))) misses.push('suburb')
  if (f.timeOfDay === 'evening' && !shown.some((r) => {
    const mins = startMinutes(r.time)
    return mins !== null && mins >= EVENING_START_MIN
  })) misses.push('daypart')
  const cap = f.isFree ? 0 : f.maxPrice
  if (cap != null && !shown.some((r) => {
    const p = rowLowestPrice(r)
    return p !== null && p <= cap
  })) misses.push('budget')
  return misses
}

function categoryPhrase(category: string): string {
  if (category === 'Music') return 'live music'
  return category.toLowerCase()
}

const COUNT_WORDS = ['', 'one', 'two', 'three', 'four']

/** Does any shown row start inside the stated daypart? Evening is the
 * miss-check's own boundary; morning and afternoon get their plain
 * meanings so the all-hit line below never claims a daypart no shown
 * row starts in. */
function daypartSatisfied(f: ConstraintFilters, shown: ConstraintRow[]): boolean {
  if (f.timeOfDay === 'any') return true
  return shown.some((r) => {
    const mins = startMinutes(r.time)
    if (mins === null) return false
    if (f.timeOfDay === 'evening') return mins >= EVENING_START_MIN
    if (f.timeOfDay === 'morning') return mins < 12 * 60
    return mins >= 12 * 60 && mins < EVENING_START_MIN
  })
}

/**
 * The fidelity line for an answer that satisfies EVERY stated
 * constraint (audit v5 N5 — the all-hit state B3's miss line never
 * had): the sheet said "Couldn't nail every word" over answers that
 * missed nothing, so the line now says so truthfully and enumerates
 * what was satisfied, built from the parse itself — the category in
 * its spoken phrase, the suburb as asked, the daypart in the caller's
 * own `when` wording for the parsed span, and the budget as its cap.
 * The count is the number of phrases, never hard-coded.
 *
 * Returns null when nothing was stated, when the shown set is empty,
 * or when any stated constraint is unsatisfied — a miss is the miss
 * line's job (constraintMissLine), and this line must never claim a
 * box the rows don't tick. The daypart verification is deliberately
 * stricter than the miss check's: a morning ask answered only with
 * evening rows earns neither line rather than a false "all ticked".
 */
export function constraintHitLine(
  f: ConstraintFilters,
  shown: ConstraintRow[],
  when: string,
): string | null {
  if (!shown.length) return null
  if (constraintMisses(f, shown).length) return null
  if (!daypartSatisfied(f, shown)) return null

  const phrases: string[] = []
  if (f.category) phrases.push(categoryPhrase(f.category))
  if (f.suburb) phrases.push(f.suburb)
  if (f.timeOfDay !== 'any') {
    // The caller's phrase for the parsed span ("on Saturday night",
    // "tonight", "tomorrow morning") names the daypart as asked; the
    // enumeration drops the leading "on" so it reads as a box ticked.
    const daypart = when.replace(/^on /, '').trim()
    phrases.push(daypart || f.timeOfDay)
  }
  const cap = f.isFree ? 0 : f.maxPrice
  if (cap != null) phrases.push(cap === 0 ? 'free' : `under $${cap}`)
  if (!phrases.length) return null
  if (phrases.length === 1) return `One box ticked: ${phrases[0]}.`
  return `All ${COUNT_WORDS[phrases.length] ?? phrases.length} boxes ticked: ${phrases.join(', ')}.`
}

function timeLabel(time?: string | null): string {
  const mins = startMinutes(time)
  if (mins === null) return ''
  const h24 = Math.floor(mins / 60)
  const mm = mins % 60
  const suffix = h24 >= 12 ? 'pm' : 'am'
  const h = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h}:${String(mm).padStart(2, '0')}${suffix}`
}

/**
 * The fidelity line for a constraint miss, in the audit's own shape:
 *
 *   "No live music in Newtown on Saturday night — closest matches
 *    are in the CBD from $20."
 *
 * `when` is the caller's daypart phrase for the parsed span (the
 * fidelityWhen wording), so the line never invents a relative day
 * the span doesn't support. Shown facts are included only for the
 * dimensions actually missed, and only when a shown row carries them.
 */
export function constraintMissLine(
  f: ConstraintFilters,
  shown: ConstraintRow[],
  when: string,
): string | null {
  const misses = constraintMisses(f, shown)
  if (!misses.length) return null

  // The denial is built ONLY from the missed dimensions (audit v4
  // C3, red round 1): the first version denied every stated
  // constraint, so a budget-only miss read "No live music in
  // Newtown on Saturday night" over a row that was live music, in
  // Newtown, at 19:00. The stated suburb and the `when` phrase still
  // appear — as the scope of the denial ("Nothing under $30 in
  // Newtown…"), never as extra things being denied.
  const cap = f.isFree ? 0 : f.maxPrice
  let askText: string
  if (misses.includes('category') && f.category) askText = `No ${categoryPhrase(f.category)}`
  else if (misses.includes('budget')) askText = cap === 0 ? 'Nothing free' : `Nothing under $${cap}`
  else if (misses.includes('daypart')) askText = 'No evening listings'
  else askText = 'No listings'
  if (f.suburb) askText += ` in ${f.suburb}`
  if (when) askText += ` ${when}`

  const facts: string[] = []
  const first = shown[0]
  if (misses.includes('category') && first?.category) facts.push(`${categoryPhrase(first.category)} listings`)
  // The suburb fact comes from the first shown row that HAS a suburb,
  // not from shown[0] alone — a null suburb on the first row used to
  // drop the fact even when a later row carried one.
  const suburbRow = shown.find((r) => (r.suburb ?? '').trim())
  if (misses.includes('suburb') && suburbRow?.suburb) facts.push(`in ${suburbRow.suburb}`)
  // A "from" time claim is the EARLIEST shown start, not the first
  // row's: rows at 16:00 and 09:00 both miss evening, and the line
  // must not say "from 4:00pm" over a 9:00am row.
  const starts = shown.map((r) => startMinutes(r.time)).filter((m): m is number => m !== null)
  if (misses.includes('daypart') && starts.length) {
    const earliest = Math.min(...starts)
    const hh = String(Math.floor(earliest / 60)).padStart(2, '0')
    const mm = String(earliest % 60).padStart(2, '0')
    facts.push(`from ${timeLabel(`${hh}:${mm}`)}`)
  }
  const prices = shown.map(rowLowestPrice).filter((p): p is number => p !== null)
  if (misses.includes('budget') && prices.length) {
    const min = Math.min(...prices)
    facts.push(min === 0 ? 'from free' : `from $${min}`)
  }
  const closest = facts.length ? `closest matches are ${facts.join(' ')}.` : 'the closest matches are below.'
  return `${askText} — ${closest}`
}
