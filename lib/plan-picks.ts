/** Ready-made day plans offered inside the hero search bar. Client-safe. */

export type PlanPick = {
  slug: string
  /** Chip label. */
  label: string
  /** Text written into the search bar when the chip is chosen. */
  fill: string
}

export const PLAN_PICKS: PlanPick[] = [
  { slug: 'saturday-date-night', label: 'Saturday date night', fill: 'Saturday date night' },
  { slug: 'family-sunday', label: 'Family Sunday', fill: 'Family Sunday' },
  { slug: 'free-afternoon', label: 'Free afternoon', fill: 'Free afternoon' },
  { slug: 'family-sunday', label: 'Family day out', fill: 'Family day out' },
]

const ALIASES: Record<string, string[]> = {
  // 'saturday night' alone is NOT an alias (audit v4 C3): it is a
  // daypart phrase, not a plan. "cheap live music this Saturday night
  // near Newtown" contains it and was hijacked into this canned plan,
  // which never heard the category, suburb, daypart or budget the
  // person actually asked for.
  'saturday-date-night': ['saturday date night', 'date night', 'plan my saturday', 'plan saturday'],
  'family-sunday': ['family sunday', 'family sunday under 50', 'family day', 'family day out', 'plan my sunday', 'plan sunday'],
  'free-afternoon': ['free afternoon', 'a free afternoon', 'free arvo'],
}

function norm(value: string): string {
  return value.toLowerCase().replace(/\$/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Words that may surround a plan's own name without changing what was
 * asked ("plan my Saturday", "date night in the city"). Anything else
 * in the sentence — a category, a place, a price, "cheap", "near" —
 * is a constraint the canned plan cannot honour, and its presence
 * must keep the query on the search path where constraints are
 * parsed and filtered (audit v4 C3).
 */
const PLAN_FILLER = new Set(['plan', 'my', 'a', 'an', 'the', 'in', 'city', 'please', 'for', 'me', 'this'])

/** Extra words a pick's own offer already states, so a query repeating them is still the pick's own ask. */
const PICK_WORDS: Record<string, string[]> = {
  'family-sunday': ['under', '50'],
}

/**
 * Matches a typed plan to one quick pick. A pick may only claim a
 * plan-shaped ask: every word of the query must be covered by the
 * pick's own names/aliases, the filler set, or words the pick itself
 * states — and at least two words must actually match the name.
 * Short, unrelated, or constraint-carrying text stays unmatched.
 */
export function matchPlanPick(text: string): PlanPick | null {
  const q = norm(text)
  if (q.length < 3) return null
  const qWords = q.split(' ').filter(Boolean)
  if (qWords.length < 2) return null
  for (const pick of PLAN_PICKS) {
    const names = [pick.label, pick.fill, pick.slug.replace(/-/g, ' '), ...(ALIASES[pick.slug] ?? [])].map(norm).filter(Boolean)
    const extras = new Set([...PLAN_FILLER, ...(PICK_WORDS[pick.slug] ?? [])])
    for (const name of names) {
      const nameWords = new Set(name.split(' ').filter(Boolean))
      const matched = qWords.filter((w) => nameWords.has(w)).length
      if (matched < 2) continue
      if (qWords.every((w) => nameWords.has(w) || extras.has(w))) return pick
    }
  }
  return null
}

export type PlanViewStop =
  | {
      kind: 'event'
      event: {
        id: string
        title: string
        date: string
        time: string | null
        venueName: string
        suburb?: string | null
        category: string
        isFree: boolean
        price?: string | null
        priceMin?: number | null
        priceMax?: number | null
      }
    }
  | { kind: 'tip'; tip: 'dining' | 'transport'; text: string; href: string }

export type PlanViewLeg = { fromId: string; toId: string; kind: string; text: string; href: string }

export type PlanView = {
  slug: string
  title: string
  blurb: string
  city: string
  date: string | null
  href: string
  stops: PlanViewStop[]
  legs: PlanViewLeg[]
}
