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

/** A domain safe to interpolate into a candidate-row `endsWith`
 *  lookup: plain hostname labels only. Anything else — LIKE
 *  wildcards (`%`, `_`), backslashes, empty labels (a trailing dot),
 *  a missing dot — is rejected rather than escaped, because whether
 *  the ORM escapes wildcards in `endsWith` is not something a public
 *  endpoint should depend on. A rejected domain yields no candidate
 *  rows; the atomic identity counter in lib/report-rate-limit is
 *  the enforcing bound for those identities, so nothing is unbound. */
const SAFE_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

export function isSafeEmailDomain(domain: string): boolean {
  return domain.length <= 253 && SAFE_DOMAIN.test(domain)
}

/** Domains whose stored addresses could normalise to the same
 *  identity as `normalised` — for candidate-row lookups that then
 *  filter by normaliseEmailIdentity. Gmail identities can be stored
 *  under either domain; every other identity only under its own.
 *  Unsafe domains (see isSafeEmailDomain) yield no candidates. */
export function emailIdentityCandidateDomains(normalised: string): string[] {
  const domain = normalised.slice(normalised.lastIndexOf('@') + 1).toLowerCase()
  if (!isSafeEmailDomain(domain)) return []
  if (domain === 'gmail.com') return ['gmail.com', 'googlemail.com']
  return [domain]
}

/** One stored report's reporter fields, as the hold counters read them. */
export type ReporterIdentityRow = { userId?: string | null; email?: string | null }

/**
 * The distinct-reporter key for one report: the account when the
 * reporter was signed in, else the normalised inbox identity of the
 * address they typed, else null (anonymous — no identity to count).
 * Namespaced so an account id can never collide with an email.
 * Variants of one inbox (`victim@x`, `victim+1@x`, `VICTIM@x`,
 * Gmail dot/googlemail spellings) are one reporter, so nobody can
 * trip a community hold alone by re-typing their address.
 */
export function reporterIdentityKey(report: ReporterIdentityRow): string | null {
  if (report.userId) return `user:${report.userId}`
  const email = normaliseEmailIdentity(report.email)
  return email ? `email:${email}` : null
}

/** How many distinct identified reporters a set of reports came from. */
export function distinctReporterCount(reports: readonly ReporterIdentityRow[]): number {
  const keys = new Set<string>()
  for (const report of reports) {
    const key = reporterIdentityKey(report)
    if (key) keys.add(key)
  }
  return keys.size
}
