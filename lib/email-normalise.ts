/**
 * Inbox identity for an email address: the address variants that
 * deliver to the same inbox collapse to one identity, so a bound
 * keyed on it cannot be walked around with plus-tags or Gmail dots.
 *
 * - Trimmed and lowercased.
 * - The plus-tag (`victim+anything@…`) is stripped for every domain:
 *   sub-addressing delivers to the base inbox on the major providers,
 *   and treating it as one identity only ever tightens a bound.
 * - For gmail.com / googlemail.com, dots in the local part are
 *   removed and the domain canonicalised to gmail.com (Gmail ignores
 *   both). Dots are kept for other domains, where they can be
 *   significant.
 *
 * This is an identity for rate-limit / dedupe / suppression checks
 * only — mail is still sent to the address as supplied, and the
 * address stored on a report is unchanged.
 */
export function normaliseEmailIdentity(email: string | null | undefined): string {
  const value = String(email ?? '').trim().toLowerCase()
  const at = value.lastIndexOf('@')
  if (at <= 0 || at === value.length - 1) return value
  let local = value.slice(0, at)
  let domain = value.slice(at + 1)
  const plus = local.indexOf('+')
  if (plus !== -1) local = local.slice(0, plus)
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '')
    domain = 'gmail.com'
  }
  if (!local) return value
  return `${local}@${domain}`
}

/** Domains whose stored addresses could normalise to the same
 *  identity as `normalised` — for candidate-row lookups that then
 *  filter by normaliseEmailIdentity. Gmail identities can be stored
 *  under either domain; every other identity only under its own. */
export function emailIdentityCandidateDomains(normalised: string): string[] {
  const domain = normalised.slice(normalised.lastIndexOf('@') + 1)
  if (domain === 'gmail.com') return ['gmail.com', 'googlemail.com']
  return domain ? [domain] : []
}
