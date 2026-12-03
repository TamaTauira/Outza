import { dayLabel } from '@/lib/board'

/**
 * The Ask fidelity line (P5 / audit H12, copy part). When a supplied
 * keyword matched nothing and Ask answers with the closest listings it
 * does have, the sheet says so in plain words, under the intent chips:
 *
 *   "No jazz in Sydney & the NSW Coast tomorrow night — closest live
 *    music is below."
 *
 * Pattern: No <keyword> in <board city label> <daypart> — closest
 * <matched category> is below. Every interpolated piece must be true of
 * the answer actually shown: the keyword is the matcher's own miss
 * (lib/ai-search-rank's keywordMiss), the city label is the board's
 * display name, the daypart derives from the parsed date span, and the
 * category is the category the answer was matched under.
 */

type TimeOfDay = 'morning' | 'afternoon' | 'evening' | 'any'

export interface FidelityWhenInput {
  dateFrom: string
  dateTo: string
  timeOfDay: TimeOfDay
  soon: boolean
}

function addDaysKey(key: string, days: number): string {
  const d = new Date(`${key}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function weekdayLong(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-AU', { weekday: 'long', timeZone: 'UTC' })
}

/**
 * The daypart phrase for the parsed span, in the site's own relative
 * words. "tonight" is an evening start today — never the calendar date
 * alone (the rule lib/daypart exists to hold). A named-month or
 * multi-week span falls back to the explicit from/to dates rather than
 * a relative word that would not be true of the whole span.
 */
export function fidelityWhen(f: FidelityWhenInput, today: string | null): string {
  if (f.soon) return 'in the next few hours'
  const part = f.timeOfDay === 'evening' ? ' night' : f.timeOfDay === 'morning' ? ' morning' : f.timeOfDay === 'afternoon' ? ' afternoon' : ''
  if (f.dateFrom === f.dateTo) {
    if (today && f.dateFrom === today) {
      if (f.timeOfDay === 'evening') return 'tonight'
      if (f.timeOfDay === 'morning') return 'this morning'
      if (f.timeOfDay === 'afternoon') return 'this afternoon'
      return 'today'
    }
    if (today && f.dateFrom === addDaysKey(today, 1)) return `tomorrow${part}`
    return `on ${weekdayLong(f.dateFrom)}${part}`
  }
  // The coming Saturday–Sunday pair is "this weekend" (the parser's own
  // span for the phrase). A pair further out, or any longer span, keeps
  // the explicit dates.
  if (today) {
    const from = new Date(`${f.dateFrom}T00:00:00Z`)
    const spanDays = Math.round((Date.parse(`${f.dateTo}T00:00:00Z`) - Date.parse(`${f.dateFrom}T00:00:00Z`)) / 86400000)
    if (from.getUTCDay() === 6 && spanDays === 1 && f.dateTo >= today && f.dateFrom <= addDaysKey(today, 7)) return 'this weekend'
  }
  return `from ${dayLabel(f.dateFrom, today, 'short')} to ${dayLabel(f.dateTo, today, 'short')}`
}

/** How a matched category is spoken in the line: Music is "live music" on this site; other categories speak their own name, lowercased. */
export function fidelityCategoryPhrase(category: string): string {
  if (category === 'Music') return 'live music'
  return category.toLowerCase()
}

export function fidelityLine(input: FidelityWhenInput & { keyword: string; cityLabel: string; category: string; today: string | null }): string {
  const when = fidelityWhen(input, input.today)
  const closest = input.category
    ? `closest ${fidelityCategoryPhrase(input.category)} is below.`
    : 'the closest matches are below.'
  return `No ${input.keyword} in ${input.cityLabel} ${when} — ${closest}`
}
