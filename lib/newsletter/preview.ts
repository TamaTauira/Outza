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
 *    copied from the fallback templates instead of writing real copy);
 *  - subject echo: the preview repeats the subject line it ships with —
 *    normalised (case/punctuation-insensitive) equality, containment either
 *    way of a 12+ character normalised line, or >= 60% shared significant
 *    words (the same threshold tooSimilar() uses for subject freshness);
 *  - wrong city: the preview names a catalogue city (CITIES / CITY_LABELS in
 *    lib/cities) other than the digest's own city. The digest's own city —
 *    by plain name or public label, e.g. Sydney / "Sydney & the NSW Coast" —
 *    is fine, as are non-catalogue places in its region (Newcastle rides the
 *    Sydney board and is not a catalogue city).
 */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
const words = (s: string) => new Set(norm(s).split(' ').filter((w) => w.length > 2))
const containsPhrase = (normText: string, normPhrase: string) => !!normPhrase && ` ${normText} `.includes(` ${normPhrase} `)

/** True when the text carries `{…}` placeholder syntax (or a stray brace from one). */
export function hasPlaceholderSyntax(text: string): boolean {
  return /[{}]/.test(text)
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

/** The catalogue entry a digest city string refers to, by plain name or public label; null when it names none. */
function ownCityDef(city: string) {
  const c = norm(city)
  if (!c) return null
  return CITIES.find((def) => {
    const name = norm(def.name)
    const label = norm(CITY_LABELS[def.name]?.label ?? def.name)
    return c === name || c === label || containsPhrase(c, name)
  }) ?? null
}

/** The catalogue city a preview wrongly names for this digest, or null when it names none / only its own. */
export function wrongCityMention(preview: string, city: string): string | null {
  const p = norm(preview)
  if (!p) return null
  const own = ownCityDef(city)
  for (const def of CITIES) {
    if (own && def.name === own.name) continue
    const phrases = [norm(def.name), norm(CITY_LABELS[def.name]?.label ?? '')]
    if (phrases.some((phrase) => containsPhrase(p, phrase))) return def.name
  }
  return null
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
 * issue's city (and the caller's remaining checks, e.g. copy.ts's subject,
 * banned-word and sponsored-title rules). Null when no option passes — the
 * caller then falls back to the safe hand-written pool for that style.
 */
export function firstGoodPreviewOption<T extends { subject: string; preview?: unknown }>(
  options: readonly T[],
  city: string,
  alsoOk: (option: T) => boolean = () => true,
): T | null {
  return options.find((o) => goodPreview(String(o.preview ?? ''), { subject: o.subject, city }) && alsoOk(o)) ?? null
}
