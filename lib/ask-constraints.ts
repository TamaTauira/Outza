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

  const ask: string[] = []
  if (f.category) ask.push(categoryPhrase(f.category))
  else if (misses.includes('daypart')) ask.push('an evening listing')
  if (f.suburb) ask.push(`in ${f.suburb}`)
  if (when) ask.push(when)
  const askText = ask.length ? `No ${ask.join(' ')}` : 'No exact match for that ask'

  const facts: string[] = []
  const first = shown[0]
  if (misses.includes('category') && first?.category) facts.push(`${categoryPhrase(first.category)} listings`)
  if (misses.includes('suburb') && first?.suburb) facts.push(`in ${first.suburb}`)
  if (misses.includes('daypart') && first && startMinutes(first.time) !== null) facts.push(`from ${timeLabel(first.time)}`)
  const prices = shown.map(rowLowestPrice).filter((p): p is number => p !== null)
  if (misses.includes('budget') && prices.length) {
    const min = Math.min(...prices)
    facts.push(min === 0 ? 'from free' : `from $${min}`)
  }
  const closest = facts.length ? `closest matches are ${facts.join(' ')}.` : 'the closest matches are below.'
  return `${askText} — ${closest}`
}
