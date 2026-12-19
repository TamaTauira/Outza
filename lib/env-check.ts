/**
 * Boot-time validation of security-critical environment variables (F-18).
 *
 * Phase 1 found no env-validation module: a missing secret degraded
 * silently instead of failing loudly — the F-01 class, where the ops
 * signing key quietly fell back to CRON_SECRET. Job 1 removed that
 * fallback and documented every name in .env.example; this module is the
 * other half: at boot, in a real production runtime, the names below
 * must be present and non-trivial, or the process refuses to start.
 *
 * The required set is deliberately small and every entry is justified
 * in the module-classification note (security-hardening-phase1,
 * job-f18-env-classification.md). Deliberately NOT required:
 *  - CLIENT_ERROR_TOKEN — absent in production today (the F-12 blocker);
 *    requiring it would break boot for a known, tracked gap.
 *  - STRIPE_* — absent by design while payments are dormant
 *    (lib/payments-mode.ts); requiring them would force fake keys.
 *  - INTEL_ENC_KEY, COMMUNITY_CODE_PEPPER, OWNERSHIP_CODE_PEPPER — each
 *    has a documented fallback to the auth secret, which IS required
 *    below, so their absence cannot silently reach a public constant
 *    while the auth secret is present and strong.
 *  - RESEND_WEBHOOK_SECRET — the webhook already fails closed at use
 *    when unconfigured; mail sending is legitimately off in some
 *    configurations, so this stays contextual, not a boot requirement.
 *  - NEXT_PUBLIC_SITE_URL — absence falls back to the canonical origin
 *    constant in lib/canonical-host.js; no security behaviour changes.
 *
 * Gating: the hard failure applies only when VERCEL_ENV is exactly
 * 'production' — Vercel sets that solely for production deployments
 * (previews are 'preview'; CI and local runs leave it unset). Everywhere
 * else the check logs a warning and never throws, so CI, preview and
 * local development cannot be broken by it.
 *
 * Error and log output names variables ONLY — never values, never
 * prefixes of values. The shared-value check compares values internally
 * and likewise reports names only.
 *
 * Keep this module import-free and side-effect-free, like
 * lib/scheduler-gate.ts: instrumentation.ts is loaded for every
 * runtime, the edge bundle included, and importing this module must
 * never pull in Node-only or secret-bearing code. The functions are
 * pure apart from assertCriticalEnv's throw/log.
 */

/** Minimal length floor for secret-class names — the floor Job 1
 *  established in lib/cron-auth.ts and lib/ops/tokens.ts. */
export const SECRET_MIN_LENGTH = 16

export type EnvMap = Record<string, string | undefined>

export interface EnvCheckResult {
  /** Required names (or name groups) absent or empty. */
  missing: string[]
  /** Present but below the length floor for secret-class names. */
  weak: string[]
  /** Pairs of distinct-purpose secrets sharing one value, reported as
   *  'NAME_A+NAME_B' — names only, never the value. */
  shared: string[]
}

/** Names that must be present in production. DATABASE_URL is the data
 *  plane itself: without it every guarded read/write fails or, worse,
 *  a future fallback could point the app at the wrong database. It is
 *  presence-checked (any non-empty value); the secret floor below does
 *  not apply to it. */
export const REQUIRED_PRESENT: readonly string[] = ['DATABASE_URL']

/** Secret-class names that must be present AND at least
 *  SECRET_MIN_LENGTH characters in production:
 *  - CRON_SECRET gates every cron route (lib/cron-auth.ts already
 *    refuses secrets under the floor at use; boot is defence-in-depth).
 *  - OPS_DIGEST_SECRET is the sole HMAC key for ops decision tokens
 *    since the F-01 split (lib/ops/tokens.ts throws at use when it is
 *    under the floor; boot is defence-in-depth, and production presence
 *    was verified before this check shipped). */
export const REQUIRED_SECRETS: readonly string[] = ['CRON_SECRET', 'OPS_DIGEST_SECRET']

/** Alternative names for one secret: Auth.js reads AUTH_SECRET and its
 *  NEXTAUTH_SECRET predecessor interchangeably, and the codebase does
 *  the same (auth.ts, lib/intel/google.ts, lib/community.ts). Either
 *  one satisfies the requirement; when both are missing the group is
 *  reported as 'AUTH_SECRET/NEXTAUTH_SECRET'. This secret signs the
 *  session JWTs — without it there is no authenticated surface at all. */
export const AUTH_SECRET_NAMES: readonly string[] = ['AUTH_SECRET', 'NEXTAUTH_SECRET']

/** Distinct-purpose secrets that must not share a value. The F-01
 *  lesson: when two controls read the same secret, one leak is two
 *  compromises. AUTH_SECRET/NEXTAUTH_SECRET are aliases for ONE
 *  purpose, so only the first present alias represents the group here.
 *  Peppers are included when set: they exist to be different keys. */
const DISTINCT_SECRET_GROUPS: readonly (readonly string[])[] = [
  ['CRON_SECRET'],
  ['OPS_DIGEST_SECRET'],
  AUTH_SECRET_NAMES,
  ['COMMUNITY_CODE_PEPPER'],
  ['OWNERSHIP_CODE_PEPPER'],
]

function present(env: EnvMap, name: string): string | undefined {
  const value = env[name]?.trim()
  return value ? value : undefined
}

function firstPresent(env: EnvMap, names: readonly string[]): { name: string; value: string } | undefined {
  for (const name of names) {
    const value = present(env, name)
    if (value) return { name, value }
  }
  return undefined
}

/** Pure validator: classify an env map, changing nothing. */
export function validateCriticalEnv(env: EnvMap): EnvCheckResult {
  const missing: string[] = []
  const weak: string[] = []
  const shared: string[] = []

  for (const name of REQUIRED_PRESENT) {
    if (!present(env, name)) missing.push(name)
  }

  for (const name of REQUIRED_SECRETS) {
    const value = present(env, name)
    if (!value) missing.push(name)
    else if (value.length < SECRET_MIN_LENGTH) weak.push(name)
  }

  const auth = firstPresent(env, AUTH_SECRET_NAMES)
  if (!auth) missing.push(AUTH_SECRET_NAMES.join('/'))
  else if (auth.value.length < SECRET_MIN_LENGTH) weak.push(auth.name)

  // Shared-value check: distinct-purpose secrets holding the same value
  // collapse the separation Job 1 created. Values are compared here and
  // never leave this function — only the pair of names is reported.
  const representatives: { name: string; value: string }[] = []
  for (const group of DISTINCT_SECRET_GROUPS) {
    const found = firstPresent(env, group)
    if (found && found.value.length >= SECRET_MIN_LENGTH) representatives.push(found)
  }
  for (let i = 0; i < representatives.length; i++) {
    for (let j = i + 1; j < representatives.length; j++) {
      if (representatives[i].value === representatives[j].value) {
        shared.push(`${representatives[i].name}+${representatives[j].name}`)
      }
    }
  }

  return { missing, weak, shared }
}

/** True only for a real production deployment. Vercel sets VERCEL_ENV
 *  to 'production' solely for production deployments; previews get
 *  'preview' and CI/local runs leave it unset. */
export function isProductionRuntime(env: EnvMap): boolean {
  return env.VERCEL_ENV === 'production'
}

function describe(result: EnvCheckResult): string {
  const parts: string[] = []
  if (result.missing.length) parts.push(`missing: ${result.missing.join(', ')}`)
  if (result.weak.length) parts.push(`below the ${SECRET_MIN_LENGTH}-character floor: ${result.weak.join(', ')}`)
  if (result.shared.length) parts.push(`distinct secrets sharing one value: ${result.shared.join(', ')}`)
  return parts.join('; ')
}

/**
 * Boot entry, called from instrumentation.ts register() on the nodejs
 * runtime. In production it throws — naming variables only — when the
 * critical set is missing, weak or shared. In every other environment
 * it logs a warning and never throws.
 */
export function assertCriticalEnv(env: EnvMap = process.env): EnvCheckResult {
  const result = validateCriticalEnv(env)
  if (!result.missing.length && !result.weak.length && !result.shared.length) return result
  const message = `Security-critical environment check failed — ${describe(result)}. Names only; values are never logged.`
  if (isProductionRuntime(env)) throw new Error(`[env-check] ${message}`)
  console.warn(`[env-check] ${message} (warning only outside production)`)
  return result
}
