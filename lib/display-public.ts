import { CATEGORIES } from '@/lib/categories'

const EMOJI = /[\p{Extended_Pictographic}\uFE0F\u200D]/gu

/** Public title. Stored titles stay as the feed sent them. */
// Leading source artefacts (C3): separators and slashes a feed glued to the
// front of a title ("//BJWC Art Gallery", "|| TITLE", "- Live Night").
// Legitimate leading punctuation is NOT in this set: inverted marks (¡, ¿),
// quotes, brackets and ellipses survive untouched — and so do # and *, which
// are real title characters in music names ("#1 Hits of the 90s", "*NSYNC").
const LEADING_ARTEFACTS = /^[\s/|\\\-–—•·~^_=+<>]+/u

export function displayTitle(raw: string | null | undefined): string {
  const original = (raw ?? '').replace(/\s+/g, ' ').trim()
  let title = original.replace(EMOJI, ' ').replace(/\s+/g, ' ').trim()
  // Source tags come off FIRST: removing one can expose a leading artefact
  // behind it ("[model pending] //BJWC Art Show"), and the strip below has
  // to see the title the tag was hiding.
  title = title.replace(/\[model (?:pending|unconfirmed)\]/gi, ' ').replace(/\s+/g, ' ').trim()
  title = title.replace(LEADING_ARTEFACTS, '').trim()
  // Internal separator artefacts (N2): a feed's spaced " // " segment
  // break is a dash, not slashes. Only the spaced form is touched —
  // "AC//DC" and any other unspaced "//" is real title text and survives.
  title = title.replace(/\s+\/\/+\s+/g, ' \u2014 ')
  // Bracketed all-caps openers (N2): "[UNHINGED] Fridays" is a source tag
  // shouting at the front of a real title. Normalise it — brackets off,
  // shout down — instead of shipping the raw tag. Mixed-case brackets
  // ("[Live] Jazz Night") and letter-free tags ("[18+] Late Show") are
  // real title text and survive untouched.
  title = title.replace(/^\[([^\[\]]+)\]\s+/u, (whole, inner: string) => {
    // Acronym guard (F4): a single spaceless token of ≤4 letters/digits
    // is a brand or acronym tag — "[KEXP]", "[BBC]", "[R&B]", "[DJ]",
    // "[AC/DC]" — and title-casing it ("Kexp", "Bbc", "R&b", "Dj",
    // "Ac/Dc") mangles a real name. The guard measures the letter/digit
    // count, not the raw character length, so punctuation inside the
    // token (the slash in "AC/DC") does not push it past the limit
    // (R2-F2). Leave it exactly as the source printed it. Longer tags
    // and spaced phrases ("[UNHINGED]", "[HIP HOP]", "[SOLD OUT]")
    // still normalise.
    if (!/\s/.test(inner) && inner.replace(/[^A-Za-z0-9]/g, '').length <= 4) return whole
    const letters = inner.replace(/[^\p{L}]/gu, '')
    if (letters.length < 2 || letters !== letters.toUpperCase()) return whole
    const word = inner.toLowerCase().replace(/(^|[\s(/\-\u2013\u2014])([\p{L}])/gu, (_m, lead, ch) => `${lead}${ch.toUpperCase()}`)
    return `${word} `
  })
  title = title.replace(/\s*\|\s*[^|]+$/u, '').trim()
  title = title.replace(/\s*[|–—-]\s*(?:\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\s+[A-Za-z]{3,9}(?:\s+\d{4})?)\s*$/u, '').trim()
  const letters = title.replace(/[^\p{L}]/gu, '')
  if (letters.length >= 8 && letters === letters.toUpperCase()) {
    title = title.toLowerCase().replace(/(^|[\s(/\-–—])([\p{L}])/gu, (_m, lead, letter) => `${lead}${letter.toUpperCase()}`)
  }
  if (title) return title
  // Nothing survived cleaning: fall back to the original only when it
  // carries a letter or digit of its own, never to pure artefact junk.
  return /[\p{L}\p{N}]/u.test(original) ? original : ''
}

/** Public price line. An unknown price points at the source instead of “Price TBA”. */
export function displayPriceValue(value: string, kind: 'free' | 'paid' | 'unknown'): string {
  if (kind === 'unknown' || /^price tba$/i.test(value.trim())) return 'Price at source'
  return value
}

export function runsUntilLabel(date?: string | null, endDate?: string | null): string | null {
  const start = (date ?? '').slice(0, 10)
  const end = (endDate ?? '').slice(0, 10)
  if (!start || !end || end <= start) return null
  const label = new Date(`${end}T12:00:00Z`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return `Runs until ${label}`
}

const PARENTS: [RegExp, string][] = [
  [/music|gig|concert|dj\b|band\b|jazz|festival/, 'Music'],
  [/art|theatre|theater|comedy|exhibition|dance|film|gallery|opera|circus/, 'Arts & Culture'],
  [/sport|football|rugby|cricket|tennis|run\b|marathon/, 'Sports'],
  [/food|drink|wine|beer|dining|market/, 'Food & Drink'],
  [/family|kid|child/, 'Family'],
  [/club|nightlife|party|bar\b/, 'Nightlife'],
  [/yoga|wellness|fitness|meditat/, 'Wellness'],
  [/conference|network|business|expo/, 'Business'],
  [/talk|tour|course|workshop|class\b/, 'Education'],
]

/** One of the public parent categories. A known name stays. Anything else is grouped for colour and the chip. */
export function parentCategory(raw: string | null | undefined): string {
  const name = (raw ?? '').trim()
  if (CATEGORIES.some((item) => item.name === name)) return name
  const text = name.toLowerCase()
  for (const [pattern, parent] of PARENTS) {
    if (pattern.test(text)) return parent
  }
  return name ? 'Community' : ''
}
