import { CITIES, CITY_LABELS } from '@/lib/cities'

/**
 * Hardened validation for the digest's AI-written preview line (the preheader).
 *
 * The preview is generated from ingested third-party event data, so a poisoned
 * listing can steer it (Phase 1 report F-20 / A-8). Until now it was only
 * checked for banned claims and sponsored titles (in copy.ts, which still owns
 * those checks). A preview that fails here is rejected by copy.ts and the
 * hand-written fallback pool is used for that subject style instead — the bad
 * line is never sent and nothing throws.
 *
 * Reject rules, on top of copy.ts's existing banned-word / sponsored checks:
 *  - placeholder syntax: any `{` or `}` (e.g. a literal `{city}` the model
 *    copied from the fallback templates instead of writing real copy), the
 *    full-width brace forms (folded to `{}` by NFKC before the check), and
 *    the common non-brace placeholder spellings of a plausible template
 *    key — `[city]`, `%city%`, `<city>`, and likewise for the other
 *    fallback-pool key `title` and the other event/listing/digest template
 *    fields (`venue`, `event`, `date`, `suburb`, `name`, …);
 *  - subject echo: the preview repeats the subject line it ships with —
 *    normalised (case/punctuation-insensitive) equality, containment either
 *    way of a 12+ character normalised line, or >= 60% shared significant
 *    words (the same threshold tooSimilar() uses for subject freshness);
 *  - wrong city: the preview names a catalogue city (CITIES / CITY_LABELS in
 *    lib/cities) other than the digest's own city, by any name that
 *    lib/cities' CityDef.match vocabulary uses for it — plain name, public
 *    label, or an alternate/Indigenous name (Naarm, Meanjin, Boorloo,
 *    Tarntanya, Nipaluna, Garramilla, Fremantle, …), plus Sydney's region
 *    fragment "NSW Coast" on its own. Matching runs on text that is
 *    NFKC-normalised, confusable-folded (Cyrillic/Greek/Armenian look-alikes
 *    for Latin letters fold to the Latin letter) and diacritic-stripped
 *    (NFD-decomposed, combining marks removed, so "Mélbourne" normalises to
 *    "melbourne"), and a space-squashed form is also
 *    tested, so a name split by punctuation or spacing ("Mel-bourne",
 *    "Mel Bourne") still matches. The digest's own city — by plain name,
 *    public label or alias — is fine, as are non-catalogue places in its
 *    region (Newcastle rides the Sydney board and is not a catalogue city)
 *    and longer words that merely contain a city name (Perthville,
 *    Darwinism).
 */

/**
 * Cyrillic, Greek and Armenian letters that look like (or sound out) Latin
 * letters, folded to the Latin letter before matching so a confusable
 * spelling of a city name ("Mеlbourne" with a Cyrillic е) cannot slip past
 * the plain-name check. Keys are lowercase; the input is lowercased before
 * folding. The map carries at least one source for every Latin letter a
 * catalogue city name or alias uses: a b c d e f g h i j k l m n o p r s t
 * u v w x y.
 */
const CONFUSABLES: Record<string, string> = {
  'а': 'a', 'в': 'b', 'с': 'c', 'ԁ': 'd', 'е': 'e', 'һ': 'h', 'н': 'h',
  'і': 'i', 'ј': 'j', 'к': 'k', 'м': 'm', 'о': 'o', 'р': 'p', 'ѕ': 's',
  'т': 't', 'х': 'x', 'у': 'y', 'я': 'r',
  'α': 'a', 'ε': 'e', 'γ': 'g', 'η': 'n', 'ι': 'i', 'κ': 'k', 'λ': 'l',
  'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'φ': 'f', 'χ': 'x', 'ω': 'w',
  'ɡ': 'g', 'ӏ': 'l',
  'ս': 'u', 'ր': 'r', 'օ': 'o',
}
const foldConfusables = (s: string) => s.replace(/[а-яԁα-ωɡӏա-ֆ]/g, (ch) => CONFUSABLES[ch] ?? ch)

/**
 * Unicode-normalise, fold confusables, strip diacritics, then strip to
 * [a-z0-9 ]. Order: NFKC first (folds full-width forms like ｛｝ to {} and
 * compatibility characters to their plain forms), then the confusable fold
 * (its keys are the post-NFKC lowercase forms), then NFD decomposition with
 * the combining marks (U+0300–U+036F) removed, so an accented spelling of a
 * city name ("Mélbourne", "Melbourné") normalises to the plain name and is
 * caught by the city check. The strip is internal to matching only — the
 * caller's string is never modified or shipped in normalised form.
 */
const norm = (s: string) =>
  foldConfusables(s.normalize('NFKC').toLowerCase())
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const words = (s: string) => new Set(norm(s).split(' ').filter((w) => w.length > 2))
const containsPhrase = (normText: string, normPhrase: string) => !!normPhrase && ` ${normText} `.includes(` ${normPhrase} `)
const squash = (normText: string) => normText.replace(/ /g, '')

/**
 * True when a space-squashed phrase is spelled out by two or more consecutive
 * whole tokens of the normalised text ("mel" + "bourne" -> "melbourne").
 * Requiring whole tokens keeps longer words that merely contain a city name
 * (Perthville, Darwinism) from matching.
 */
function tokensSpellPhrase(normText: string, squashedPhrase: string): boolean {
  if (!squashedPhrase) return false
  const tokens = normText.split(' ').filter(Boolean)
  for (let i = 0; i < tokens.length; i++) {
    let joined = ''
    for (let j = i; j < tokens.length && joined.length < squashedPhrase.length; j++) {
      joined += tokens[j]
      if (j > i && joined === squashedPhrase) return true
    }
  }
  return false
}

/** True when the normalised text names the normalised phrase, whole-phrase or split across tokens. */
const mentionsPhrase = (normText: string, normPhrase: string) =>
  containsPhrase(normText, normPhrase) || tokensSpellPhrase(normText, squash(normPhrase))

/**
 * Template keys whose non-brace spellings (`[key]`, `%key%`, `<key>`) count
 * as placeholder syntax. `city` and `title` are the keys the hand-written
 * fallback pool actually fills in (see FALLBACK_POOL in copy.ts); `when`,
 * `tags`, `recurring` and `id` are the keys of the fact object copy.ts feeds
 * the model; the rest are the other plausible template keys a poisoned or
 * confused model could copy into a preview line — the fields of an
 * event/listing/digest template (verification finding N-2 named `[venue]`,
 * `%event%`, `<date>`, `[suburb]` escaping when only the two real keys were
 * enumerated). Plural spellings are listed alongside their singulars, and
 * hasPlaceholderSyntax also accepts key paths joined by `.` / `_` / `-`
 * (`[event.title]`, `[venue-name]`). Ordinary bracketed words that are not
 * template keys (e.g. `[live]`) are still not placeholders.
 */
const PLACEHOLDER_KEYS = [
  'city', 'title', 'when', 'tags', 'tag', 'recurring', 'id',
  'venue', 'event', 'date', 'suburb', 'name', 'day', 'time', 'location',
  'area', 'region', 'neighbourhood', 'neighborhood', 'category', 'price',
  'artist', 'performer', 'headline', 'subject', 'preview', 'description',
  'address', 'month', 'year', 'listing', 'place',
  'first_name', 'first-name', 'link', 'url', 'image', 'genre', 'summary',
  'organiser', 'organizer', 'lineup', 'line-up', 'line_up', 'weekend', 'edition',
  'cities', 'titles', 'venues', 'events', 'dates', 'suburbs', 'names',
  'days', 'times', 'locations', 'areas', 'regions', 'categories', 'prices',
  'artists', 'performers', 'headlines', 'subjects', 'previews',
  'descriptions', 'addresses', 'months', 'years', 'listings', 'places',
  'genres', 'images', 'links', 'summaries', 'organisers', 'organizers',
  'lineups', 'weekends', 'editions', 'neighbourhoods', 'neighborhoods',
  'urls', 'ids', 'first_names',
]

/** True when the text carries placeholder syntax: `{…}` braces (ASCII or full-width) or a `[key]` / `%key%` / `<key>` spelling of a known template key (or a `.`/`_`/`-`-joined path of keys). */
export function hasPlaceholderSyntax(text: string): boolean {
  // NFKC folds the full-width braces ｛ ｝ (U+FF5B/U+FF5D) to { } before the check.
  const folded = text.normalize('NFKC')
  if (/[{}]/.test(folded)) return true
  const keys = PLACEHOLDER_KEYS.join('|')
  const keyPath = `(?:${keys})(?:\\s*[._-]\\s*(?:${keys}))*`
  return new RegExp(`(?:\\[\\s*${keyPath}\\s*\\]|%\\s*${keyPath}\\s*%|<\\s*${keyPath}\\s*>)`, 'i').test(folded)
}

/** True when the preview duplicates or echoes the subject line (normalised comparison; see header). */
export function previewEchoesSubject(preview: string, subject: string): boolean {
  const p = norm(preview)
  const s = norm(subject)
  if (!p || !s) return false
  if (p === s) return true
  const [shorter, longer] = p.length <= s.length ? [p, s] : [s, p]
  if (shorter.length >= 12 && longer.includes(shorter)) return true
  const wp = words(p)
  const ws = words(s)
  if (!wp.size || !ws.size) return false
  const shared = [...wp].filter((w) => ws.has(w)).length
  return shared / Math.min(wp.size, ws.size) >= 0.6
}

/**
 * The names a catalogue city answers to, derived from the same vocabulary
 * lib/cities uses to file listings: the alternatives of the city's
 * CityDef.match pattern (plain name plus alternate/Indigenous names such as
 * naarm, meanjin, boorloo, fremantle, tarntanya, nipaluna, garramilla), so
 * this list cannot drift from lib/cities' own. Regex fragments in a pattern
 * alternative (e.g. Canberra's `austl\.?\s*cap\.?\s*terr`) are flattened to
 * their literal spelling before normalising.
 */
function matchAliases(def: (typeof CITIES)[number]): string[] {
  return def.match.source
    .split('|')
    .map((alt) => alt.replace(/\\s[*+]/g, ' ').replace(/\\(.)/g, '$1').replace(/[.?*+^${}()[\]\\]/g, ''))
}

/** Extra region fragments that name a city on their own, beyond its name/label/match vocabulary. */
const EXTRA_CITY_PHRASES: Record<string, string[]> = {
  // Sydney's board is "Sydney & the NSW Coast"; the region fragment alone
  // still names Sydney's board in another city's digest.
  Sydney: ['NSW Coast'],
}

/** Every normalised phrase that names this catalogue city: plain name, public label, match-vocabulary aliases, extras. */
function cityPhrases(def: (typeof CITIES)[number]): string[] {
  const raw = [def.name, CITY_LABELS[def.name]?.label ?? '', ...matchAliases(def), ...(EXTRA_CITY_PHRASES[def.name] ?? [])]
  return [...new Set(raw.map(norm).filter(Boolean))]
}

/** The catalogue entry a digest city string refers to, by plain name, public label or alias; null when it names none. */
function ownCityDef(city: string) {
  const c = norm(city)
  if (!c) return null
  return CITIES.find((def) => cityPhrases(def).some((phrase) => c === phrase || containsPhrase(c, phrase))) ?? null
}

/** The catalogue city a preview wrongly names for this digest, or null when it names none / only its own. */
export function wrongCityMention(preview: string, city: string): string | null {
  const p = norm(preview)
  if (!p) return null
  const own = ownCityDef(city)
  for (const def of CITIES) {
    if (own && def.name === own.name) continue
    if (cityPhrases(def).some((phrase) => mentionsPhrase(p, phrase))) return def.name
  }
  return null
}

/**
 * True when an AI subject line itself carries no placeholder syntax and names
 * no wrong city for this digest. The preview's echo check does not apply to
 * the subject — it IS the subject — but a poisoned option must not be able to
 * smuggle `{city}` or another city's name past the preview checks by putting
 * them in the subject instead (copy.ts applies this to the pick; see
 * firstGoodPreviewOption, which enforces it for every option too).
 */
export function subjectPassesHardRules(subject: string, city: string): boolean {
  const t = subject.trim()
  if (!t) return false
  return !hasPlaceholderSyntax(t) && !wrongCityMention(t, city)
}

/**
 * True when an AI preview line may ship for an issue with this subject and city.
 * An empty preview carries no poisoned content and the existing path already
 * tolerates one, so it passes; copy.ts's banned-word and sponsored-title
 * checks still apply on top of this.
 */
export function goodPreview(preview: string, ctx: { subject: string; city: string }): boolean {
  const t = preview.trim()
  if (!t) return true
  return !hasPlaceholderSyntax(t) && !previewEchoesSubject(t, ctx.subject) && !wrongCityMention(t, ctx.city)
}

/**
 * The first AI subject option whose preview passes goodPreview() for the
 * issue's city, whose subject passes subjectPassesHardRules() for it, and
 * which passes the caller's remaining checks (e.g. copy.ts's subject,
 * banned-word and sponsored-title rules). Null when no option passes — the
 * caller then falls back to the safe hand-written pool for that style.
 */
export function firstGoodPreviewOption<T extends { subject: string; preview?: unknown }>(
  options: readonly T[],
  city: string,
  alsoOk: (option: T) => boolean = () => true,
): T | null {
  return options.find((o) => subjectPassesHardRules(o.subject, city) && goodPreview(String(o.preview ?? ''), { subject: o.subject, city }) && alsoOk(o)) ?? null
}
