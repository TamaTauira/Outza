/**
 * Boot-time validation of security-critical environment variables (F-18).
 *
 * Phase 1 found no env-validation module: a missing secret degraded
 * silently instead of failing loudly — the F-01 class, where the ops
 * signing key quietly fell back to CRON_SECRET. Job 1 removed that
 * fallback and documented every name in .env.example; this module is the
 * other half: at boot, in a real production runtime, proven-critical
 * names must be present and non-trivial, or the process refuses to
 * start.
 *
 * Two tiers, drawn on a principled line (red review of the first
 * version of this module): boot-FATAL only for conditions whose
 * production pass is PROVEN; everything unproven is a loud production
 * WARNING (names only), never a throw, in all environments. The armed
 * throw path cannot be rehearsed anywhere — CI and preview both disarm
 * it by design — so arming it on an unproven condition risks failing
 * production cold starts on a deployment that reports READY, with no
 * prior environment able to catch it.
 *
 * PROVEN today:
 *  - DATABASE_URL present — the production site serves data.
 *  - CRON_SECRET present AND at least the floor — post-Job-1 crons have
 *    executed successfully through cronAuthorized, which refuses
 *    secrets under the floor.
 *  - OPS_DIGEST_SECRET present AND at least the floor — presence was
 *    verified (names only) via the Vercel connector, and one
 *    production deploy's warning logs (19 Dec 2026) showed no
 *    short-secret warning for it, meeting the promotion criteria
 *    below; its length was promoted from warning to fatal on
 *    31 Dec 2026.
 *  - At least one of AUTH_SECRET / NEXTAUTH_SECRET present, with the
 *    strongest present alias at least the floor — production sessions
 *    work, and the same 19 Dec 2026 production warning logs showed no
 *    weak-auth-group warning, so the group's length was promoted from
 *    warning to fatal on 31 Dec 2026.
 *
 * UNPROVEN, therefore warnings only for now:
 *  - Shared-value distinctness — nobody may read the values to check.
 *    Shared-value pairs stay warnings and never throw; that includes
 *    the AUTH_SECRET/NEXTAUTH_SECRET alias pair, which names one
 *    secret two ways and must never become fatal for agreeing.
 *  A warning-tier condition can be promoted to fatal in a later PR
 *  once verified: via one production deploy's warning logs showing it
 *  clean, or an operator-side length-only check. (That is the route
 *  the two length checks above took.)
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
 *    while the auth secret is present.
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
 * local development cannot be broken by it. Warnings are logged in
 * every environment: in production via console.error (the louder
 * channel, chosen over console.warn so an unproven-condition warning
 * is not lost in production log noise), elsewhere via console.warn,
 * matching this module's original warning behaviour.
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
  /** Boot-fatal findings: names (or name groups) whose production
   *  pass is proven, absent/empty or below the secret floor.
   *  Names only. */
  fatal: string[]
  /** Loud-warning findings: 'NAME_A+NAME_B' pairs for the one
   *  unproven condition left — distinct-purpose secrets sharing one
   *  value. Names only, never values. */
  warnings: string[]
}

/** Names whose PRESENCE is boot-fatal in production. DATABASE_URL is
 *  the data plane itself: without it every guarded read/write fails
 *  or, worse, a future fallback could point the app at the wrong
 *  database. It is presence-checked (any non-empty value); the secret
 *  floor does not apply to it. OPS_DIGEST_SECRET is the sole HMAC key
 *  for ops decision tokens since the F-01 split and its production
 *  presence and length are both fatal, but through REQUIRED_SECRETS
 *  below — it is deliberately not repeated here, so a missing value
 *  is named once in the fatal list, not twice. */
export const REQUIRED_PRESENT: readonly string[] = ['DATABASE_URL']

/** Secret-class names that must be present AND at least
 *  SECRET_MIN_LENGTH characters in production, boot-fatal on either
 *  failure. CRON_SECRET gates every cron route (lib/cron-auth.ts
 *  already refuses secrets under the floor at use; boot is
 *  defence-in-depth) and its production pass at the floor is proven
 *  by crons executing successfully through that use site.
 *  OPS_DIGEST_SECRET is the sole HMAC key for ops decision tokens
 *  since the F-01 split; its presence was verified before this check
 *  shipped and its length was proven by clean production warning
 *  logs on 19 Dec 2026, so both are fatal here. */
export const REQUIRED_SECRETS: readonly string[] = ['CRON_SECRET', 'OPS_DIGEST_SECRET']

/** Alternative names for one secret: Auth.js reads AUTH_SECRET and its
 *  NEXTAUTH_SECRET predecessor interchangeably, and the codebase does
 *  the same (auth.ts, lib/intel/google.ts, lib/community.ts). Either
 *  one satisfies the presence requirement; when both are missing the
 *  group is reported as 'AUTH_SECRET/NEXTAUTH_SECRET'. This secret
 *  signs the session JWTs — without it there is no authenticated
 *  surface at all. Presence of at least one alias is proven and
 *  therefore fatal; the group's LENGTH was promoted to fatal on
 *  31 Dec 2026 on the 19 Dec production-log evidence, assessed on
 *  the strongest present alias: the group is weak only if EVERY
 *  present alias is below the floor. */
export const AUTH_SECRET_NAMES: readonly string[] = ['AUTH_SECRET', 'NEXTAUTH_SECRET']

function present(env: EnvMap, name: string): string | undefined {
  const value = env[name]?.trim()
  return value ? value : undefined
}

/** Pure validator: classify an env map into the fatal and warning
 *  tiers, changing nothing. */
export function validateCriticalEnv(env: EnvMap): EnvCheckResult {
  const fatal: string[] = []
  const warnings: string[] = []

  // Cloudflare staging (VIBEPEEP_ENV=staging, set only as a Worker
  // var in wrangler.jsonc) deliberately withholds DATABASE_URL: the
  // data plane there is the HYPERDRIVE binding, and honouring a
  // stray DATABASE_URL would be the hazard. Its absence is the
  // designed state, not a finding — flagging it every boot trained
  // readers to ignore this check. Production (Vercel) never sets
  // VIBEPEEP_ENV, so the proven fatal tier there is unchanged.
  const hyperdriveStaging = env.VIBEPEEP_ENV === 'staging'

  for (const name of REQUIRED_PRESENT) {
    if (name === 'DATABASE_URL' && hyperdriveStaging) continue
    if (!present(env, name)) fatal.push(name)
  }

  for (const name of REQUIRED_SECRETS) {
    const value = present(env, name)
    if (!value) fatal.push(name)
    else if (value.length < SECRET_MIN_LENGTH) fatal.push(name)
  }

  // Auth group: missing entirely is proven-fatal, and so is weakness
  // (promoted 31 Dec 2026 on the 19 Dec production-log evidence).
  // Weakness is assessed on the strongest present alias — the group
  // is fatal only when EVERY present alias is below the floor, so
  // one strong alias satisfies it.
  const authAliases = AUTH_SECRET_NAMES.map((name) => ({ name, value: present(env, name) })).filter(
    (entry): entry is { name: string; value: string } => entry.value !== undefined,
  )
  if (!authAliases.length) fatal.push(AUTH_SECRET_NAMES.join('/'))
  else if (authAliases.every((entry) => entry.value.length < SECRET_MIN_LENGTH)) {
    fatal.push(AUTH_SECRET_NAMES.join('/'))
  }

  // Shared-value check: distinct-purpose secrets holding the same value
  // collapse the separation Job 1 created. Unproven in production, so
  // pairs warn and never throw — including the alias-alias pair
  // (AUTH_SECRET+NEXTAUTH_SECRET), which must never become fatal. Values are compared here and never
  // leave this function — only the pair of names is reported.
  // AUTH_SECRET/NEXTAUTH_SECRET are aliases for ONE purpose, but each
  // present alias enters as its OWN representative: a share between
  // NEXTAUTH_SECRET and CRON_SECRET must be caught even when
  // AUTH_SECRET is also set and distinct. Peppers are included when
  // set: they exist to be different keys.
  const representatives: { name: string; value: string }[] = []
  const representativeNames: readonly string[] = [
    'CRON_SECRET',
    'OPS_DIGEST_SECRET',
    ...AUTH_SECRET_NAMES,
    'COMMUNITY_CODE_PEPPER',
    'OWNERSHIP_CODE_PEPPER',
  ]
  for (const name of representativeNames) {
    const value = present(env, name)
    if (value && value.length >= SECRET_MIN_LENGTH) representatives.push({ name, value })
  }
  for (let i = 0; i < representatives.length; i++) {
    for (let j = i + 1; j < representatives.length; j++) {
      if (representatives[i].value === representatives[j].value) {
        warnings.push(`${representatives[i].name}+${representatives[j].name}`)
      }
    }
  }

  return { fatal, warnings }
}

/** True only for a real production deployment. Vercel sets VERCEL_ENV
 *  to 'production' solely for production deployments; previews get
 *  'preview' and CI/local runs leave it unset. */
export function isProductionRuntime(env: EnvMap): boolean {
  return env.VERCEL_ENV === 'production'
}

function describeFatal(fatal: string[]): string {
  return `fatal: ${fatal.join(', ')}`
}

function describeWarnings(warnings: string[]): string {
  return `warnings: ${warnings.join(', ')}`
}

/**
 * Boot entry, called from instrumentation.ts register() on the nodejs
 * runtime. In production it throws — naming variables only — when a
 * PROVEN condition fails (the fatal tier). Warning-tier findings are
 * logged whenever present (console.error in production, console.warn
 * elsewhere) and never throw, in any environment. In every
 * non-production environment nothing throws.
 */
export function assertCriticalEnv(env: EnvMap = process.env): EnvCheckResult {
  const result = validateCriticalEnv(env)
  if (!result.fatal.length && !result.warnings.length) return result
  const suffix = 'Names only; values are never logged.'
  if (isProductionRuntime(env)) {
    if (result.warnings.length) {
      console.error(`[env-check] Security-critical environment check — ${describeWarnings(result.warnings)}. ${suffix}`)
    }
    if (result.fatal.length) {
      throw new Error(`[env-check] Security-critical environment check failed — ${describeFatal(result.fatal)}. ${suffix}`)
    }
    return result
  }
  const parts: string[] = []
  if (result.fatal.length) parts.push(describeFatal(result.fatal))
  if (result.warnings.length) parts.push(describeWarnings(result.warnings))
  console.warn(`[env-check] Security-critical environment check — ${parts.join('; ')}. ${suffix} (warning only outside production)`)
  return result
}
