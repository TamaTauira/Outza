/**
 * Display shaping for VibePeep Local surfaces (B9 / R-36, R-64).
 *
 * Local listings arrive from organisers and public imports, so their stored
 * titles sometimes shout ("FREE monthly community MEDITATION") in a way the
 * board's displayTitle leaves alone — it only re-cases a title whose every
 * letter is uppercase, and even there it flattens acronyms ("RSPCA NSW
 * ADOPTION DAY" → "Rspca Nsw…"). On Local surfaces a shouted title is
 * re-cased — when every letter is caps, or when at least half of its words
 * (3+ letters) are shouted — and known acronyms and institutions are
 * then restored from the original, where they appeared in caps. Short
 * acronyms (NSW, SES, DJ) never counted toward the shout threshold, and
 * after the red-team round they are never flattened by it either.
 * Stored data is never changed — this is display only, like displayTitle.
 */
import { displayTitle } from '@/lib/display-public'

/** All-caps tokens that are names, not shouting: restored verbatim after any re-case. */
const ACRONYMS = new Set([
  'NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'SES', 'TAFE', 'UNSW', 'NAIDOC',
  'ANZAC', 'RSPCA', 'CWA', 'BBQ', 'AEDT', 'AEST', 'IKEA', 'LGBTQIA', 'ANZ', 'NRL', 'AFL',
  'ABC', 'SBS', 'DJ', 'MC', 'DIY', 'FAQ', 'BYO', 'RSL', 'PCYC', 'YMCA', 'USA', 'UK',
  // Universities and national institutions — the community-listing population.
  'CSIRO', 'UTS', 'ANU', 'RMIT', 'QUT', 'ECU', 'UWA', 'UQ', 'USC', 'UNE', 'CSU', 'ACU', 'JCU', 'UTAS',
  'WSU', 'UOW', 'UON', 'SCU', 'CQU', 'UNESCO', 'UNICEF', 'ACOSS',
  // Community-sector and identity initialisms that present in caps.
  'NDIS', 'LGBT', 'LGBTI', 'LGBTQ',
  // Motoring, venues, services and roles that present in caps.
  'NRMA', 'RACQ', 'RACT', 'RACV', 'RAC', 'SCG', 'MCG', 'CEO', 'NBN', 'ATO', 'GP',
])

/**
 * Four-letter everyday words that are safe to re-case. Together with the
 * lists above this is the mixed path's account of a title's caps tokens:
 * any short caps token nobody can account for blocks the re-case entirely
 * (see localDisplayTitle), so an unlisted institution is never flattened —
 * its title simply stays as stored, exactly as the platform leaves it.
 */
const SHOUT_WORDS = new Set([
  'OPEN', 'FREE', 'SALE', 'EXPO', 'INFO', 'HUGE', 'MEGA', 'BOOK', 'FOOD', 'LIVE',
  'BAND', 'SHOW', 'TOUR', 'FAIR', 'FETE', 'CARS', 'TOYS', 'KIDS', 'PETS', 'ARTS',
  'CRAFT', 'YOGA', 'SWAP', 'MEET', 'WALK', 'DOGS', 'CATS', 'JAZZ', 'FILM', 'PLAY',
  'SING', 'SWIM', 'CAMP', 'RIDE', 'BAKE', 'COOK', 'FIRE', 'STAR', 'MOON', 'ROCK',
  'FEST', 'BALL', 'RACE', 'WEEK', 'YEAR', 'HALL', 'PARK', 'CLUB', 'OVAL',
])

/** Names whose casing is neither sentence case nor all caps. */
const SPECIAL_CASE = new Map([['MYGOV', 'myGov']])

/** Function words that are shouted, not acronyms, even at two or three letters. */
const SHORT_STOP = new Set(['THE', 'AND', 'FOR', 'BUT', 'NOT', 'IN', 'ON', 'AT', 'TO', 'BY', 'OF', 'OR', 'AN', 'AS', 'IF', 'SO', 'NO', 'ARE', 'WE', 'US', 'IT', 'HE'])

/** Everyday short words that get shouted for emphasis — not acronyms either. */
const COMMON_SHORT = new Set(['DAY', 'ALL', 'FUN', 'SUN', 'SAT', 'TOP', 'BIG', 'NEW', 'HOT', 'CAR', 'DOG', 'CAT', 'PET', 'BOY', 'MAN', 'KID', 'ART', 'EAT', 'RUN', 'GYM', 'BAR', 'PUB', 'SKY', 'SEA', 'BAY', 'RED', 'ONE', 'TWO', 'BUS', 'TOY', 'POP', 'CUP', 'TEA', 'GO', 'UP', 'OUT', 'NOW', 'TRY', 'WIN', 'BUY', 'HUB', 'SPA', 'INN', 'ZOO'])

const recase = (text: string) => text
  .toLowerCase()
  .replace(/(^|[\s(/-])([a-z])/g, (_m, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`)

/** Put back the acronyms the original title carried in caps. */
function restoreAcronyms(text: string, original: string, mixed: boolean): string {
  const capsInOriginal = new Set((original.match(/[A-Za-z]+/g) ?? []).filter((w) => w === w.toUpperCase()).map((w) => w.toUpperCase()))
  let out = text.replace(/[A-Za-z]+/g, (word) => {
    const upper = word.toUpperCase()
    if (!capsInOriginal.has(upper)) return word
    if (SPECIAL_CASE.has(upper)) return SPECIAL_CASE.get(upper)!
    if (ACRONYMS.has(upper)) return upper
    // Mc names: MCCARTHY was a name, not a shout — put the Mc back.
    if (upper.startsWith('MC') && upper.length > 3) return `Mc${word.charAt(2).toUpperCase()}${word.slice(3).toLowerCase()}`
    // In a mixed-case title a short all-caps token is usually a deliberate
    // choice — an acronym or initialism (SES, GP, DJ) — not a shouted
    // word, so it survives even when it is not on the list. The exceptions
    // are function words and everyday short words, which are emphasis.
    // (Two letters minimum: a lone letter is a possessive, not an acronym.)
    if (mixed && word.length >= 2 && word.length <= 3 && !SHORT_STOP.has(upper) && !COMMON_SHORT.has(upper)) return upper
    return word
  })
  // Apostrophe names: O'BRIEN, D'ANGELO, L'AMOUR were names too, not
  // shouts — restore the X'Name form (straight or curly apostrophe,
  // preserving the one the original used).
  for (const token of original.match(/\b[A-Za-z]['’][A-Z]{2,}\b/g) ?? []) {
    // I'LL and I'VE are contractions, not names — their tails stay low.
    const upperToken = token.toUpperCase().replace('’', "'")
    if (upperToken === "I'LL" || upperToken === "I'VE") continue
    const pre = token.charAt(0).toUpperCase()
    const apo = token.charAt(1)
    const name = token.slice(2)
    out = out.replace(new RegExp(`\\b${pre}['’]${name.toLowerCase()}\\b`, 'g'), `${pre}${apo}${name.charAt(0)}${name.slice(1).toLowerCase()}`)
  }
  // Ampersand brands (AT&T, H&M, R&B) were written in caps on purpose:
  // restore the whole token verbatim wherever the re-case flattened it.
  for (const token of original.match(/[A-Za-z]+(?:&[A-Za-z]+)+/g) ?? []) {
    if (token !== token.toUpperCase()) continue
    out = out.replace(new RegExp(token, 'gi'), token)
  }
  return out
}

/** What a Local surface should call this listing. */
export function localDisplayTitle(raw: string | null | undefined): string {
  const original = (raw ?? '').replace(/\s+/g, ' ').trim()
  const base = displayTitle(raw)
  const letters = original.replace(/[^A-Za-z]/g, '')
  const fullyCaps = letters.length >= 8 && letters === letters.toUpperCase()
  if (!fullyCaps) {
    // A token with deliberate internal casing — camelCase or a leading
    // lowercase letter (myGov, iPad, YouTube, MeditationHQ) — is a brand
    // or a name exactly as its owner wrote it. A re-case would flatten
    // it and no restore pass could know it back, so such a title is left
    // exactly as the platform's displayTitle leaves it. The same goes
    // for deliberate casing split by an apostrophe or an ampersand
    // (O'Brien, D'Angelo, L'Oreal, Toys'R'Us, AT&T): a capital letter
    // after an apostrophe in a not-all-caps word is the owner's casing,
    // where an ordinary possessive (Smith's) keeps its lowercase s.
    const tokens = original.match(/[A-Za-z]+/g) ?? []
    const deliberate = tokens.some((w) => w.length >= 2 && /[a-z]/.test(w) && /[A-Z]/.test(w) && !/^[A-Z][a-z]*$/.test(w))
      || /[A-Za-z]['’][A-Z]([a-z]|['’][A-Z])/.test(original)
      || /[A-Za-z]&[A-Za-z]/.test(original)
    if (deliberate) return base
    const words = base.split(/[^A-Za-z]+/).filter((w) => w.length >= 3)
    const shouted = words.filter((w) => w === w.toUpperCase() && /[A-Z]/.test(w))
    if (words.length >= 2 && shouted.length * 2 >= words.length) {
      // Fail safe: re-case only when every caps token in the title can be
      // accounted for — a restorable acronym, a known shout word, or a
      // long word (5+ letters, where unlisted acronyms are rare and the
      // common ones are listed). A short caps token nobody recognises is
      // probably the next institution's initialism; flattening it would
      // leave the title worse than stored, so the title is left exactly
      // as the platform's displayTitle leaves it.
      const capsTokens = tokens.filter((w) => w.length >= 2 && w === w.toUpperCase())
      const accounted = capsTokens.every((w) => ACRONYMS.has(w) || SPECIAL_CASE.has(w) || SHORT_STOP.has(w) || COMMON_SHORT.has(w) || SHOUT_WORDS.has(w) || w.length >= 5)
      if (accounted) return restoreAcronyms(recase(base), original, true)
    }
    // No re-case: the title is returned exactly as displayTitle returns
    // it — platform parity, never worse than stored.
    return base
  }
  // Fully caps: displayTitle did the re-case (and flattened any
  // acronyms); the restore pass puts the original's acronyms back.
  return restoreAcronyms(base, original, false)
}

const normName = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim()

const STREET_TAIL = /\d|\b(st|street|rd|road|ave|avenue|pde|parade|ln|lane|dr|drive|cres|court|ct|pl|place|tce|terrace|hwy|highway|blvd|way|cl|close|sq|square)\b/i

/**
 * The venue name inside a stored Local address ("Beare Park, 16 Esplanade"
 * → "Beare Park"). Only when the address actually splits into a name part
 * and a street part; a bare street address has no venue name in it.
 */
export function venueNameFromAddress(address: string | null | undefined): string | null {
  const text = (address ?? '').replace(/\s+/g, ' ').trim()
  const comma = text.indexOf(',')
  if (comma < 1) return null
  const head = text.slice(0, comma).trim()
  const tail = text.slice(comma + 1).trim()
  if (!head || !tail || !STREET_TAIL.test(tail)) return null
  return head
}

/** True when the listing's title is exactly its venue's name (a place listing itself, not an event at a place). */
export function titleIsVenueName(title: string | null | undefined, venueName: string | null | undefined): boolean {
  if (!title || !venueName) return false
  const t = normName(title)
  return t.length > 2 && t === normName(venueName)
}

/**
 * The one normaliser for series counting (R-64), shared by the feed route
 * and listing-load so both count the same rows as the same series:
 * case, spacing and punctuation variants of a title or address collapse
 * to one key.
 */
export const seriesKeyNorm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '')
