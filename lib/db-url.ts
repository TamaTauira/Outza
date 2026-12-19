/**
 * Serverless functions should talk to Neon through the pooled endpoint.
 * A direct connection from each Fluid instance exhausts the small compute
 * and pays a fresh TLS handshake on every cold start.
 *
 * `connection_limit` sizes Prisma's pool inside one process, not Neon's
 * compute. Fluid serves concurrent requests on that process, so a limit of 1
 * queues event-page reads behind the refresh and they fail with P2024 once
 * `pool_timeout` elapses. The pooler is what keeps those clients off the
 * 0.25 CU direct session limit.
 */
export const INTERACTIVE_CONNECTION_LIMIT = 10
/** Quality-pass batches and the image pass stay within this so the job client cannot P2024 itself. */
export const JOB_CONNECTION_LIMIT = 8
export const POOL_TIMEOUT_SECONDS = 15

/**
 * The database-side statement_timeout, set on the application role by
 * prisma/sql/20261129_role_statement_timeout.sql — deliberately NOT a URL
 * parameter. The client races in lib/db-guard.ts are Promise races: a query
 * that loses keeps running on a backend until it finishes, and under load
 * those orphans saturate the shared compute. A server-side cap is the only
 * thing that reclaims the backend, and through Neon's PgBouncer (transaction
 * mode) a role default is the only way to set one: a bare `statement_timeout`
 * URL parameter is discarded by Prisma, the same value inside the URL
 * `options` parameter is forwarded in the startup packet and PgBouncer
 * refuses the login ("unsupported startup parameter in options"), and a
 * session SET does not survive transaction pooling. 30s sits just above the
 * largest statement budget in the codebase (the totals warm's 25s,
 * TOTALS_WARM_STATEMENT_TIMEOUT_MS in lib/seo-server.ts) so the cap only
 * ever fires on a statement that has already outlived every client race.
 * Both clients authenticate as the one role, so the cap covers interactive
 * sessions too; every designed web statement budget is 15s or less.
 */
export const SERVER_STATEMENT_TIMEOUT_MS = 30_000

export type PooledUrlOptions = {
  connectionLimit?: number
  poolTimeoutSeconds?: number
}

function setParam(url: string, key: string, value: string): string {
  const pattern = new RegExp(`([?&])${key}=[^&]*`)
  if (pattern.test(url)) return url.replace(pattern, `$1${key}=${value}`)
  return `${url}${url.includes('?') ? '&' : '?'}${key}=${value}`
}

export function pooledDatabaseUrl(raw: string | undefined, opts: PooledUrlOptions = {}): string | undefined {
  if (!raw || !raw.includes('.neon.tech')) return raw
  let next = raw
  if (!next.includes('-pooler')) {
    next = next.replace(/@([^/?]+)\.neon.tech/, (_match, host: string) => {
      const endpoint = host.split('.')[0]
      if (!endpoint || endpoint.endsWith('-pooler')) return `@${host}.neon.tech`
      return `@${host.replace(endpoint, `${endpoint}-pooler`)}.neon.tech`
    })
  }
  // PgBouncer rejects channel_binding=require, which direct Neon strings often set.
  next = next.replace(/([?&])channel_binding=[^&]*/g, '$1').replace(/&&+/g, '&').replace(/\?&/g, '?').replace(/[?&]$/, '')
  // A statement_timeout must never travel in this URL (see
  // SERVER_STATEMENT_TIMEOUT_MS above): forwarded inside `options` it makes
  // PgBouncer refuse every pooled login. Strip both forms so a DATABASE_URL
  // that grows one cannot take both pools down; the cap lives on the role.
  next = next.replace(/([?&])(?:options|statement_timeout)=[^&]*/g, '$1').replace(/&&+/g, '&').replace(/\?&/g, '?').replace(/[?&]$/, '')
  for (const [key, value] of [['pgbouncer', 'true'], ['connect_timeout', '15']] as const) {
    if (!new RegExp(`[?&]${key}=`).test(next)) next += `${next.includes('?') ? '&' : '?'}${key}=${value}`
  }
  // Always overwrite. A baked-in connection_limit=1 is what starves Fluid.
  next = setParam(next, 'connection_limit', String(opts.connectionLimit ?? INTERACTIVE_CONNECTION_LIMIT))
  next = setParam(next, 'pool_timeout', String(opts.poolTimeoutSeconds ?? POOL_TIMEOUT_SECONDS))
  if (!/[?&]sslmode=/.test(next)) next += `${next.includes('?') ? '&' : '?'}sslmode=require`
  return next
}

/**
 * F-13 / B-1 stage 1 (Job 13): which URL the app's primary clients
 * connect with. When DATABASE_URL_RUNTIME is set (non-empty after
 * trimming), it wins; otherwise DATABASE_URL is returned untouched —
 * the exact value, so with the variable unset the primary connection
 * is byte-for-byte what it was before the role split existed.
 *
 * DATABASE_URL_RUNTIME is the inert enablement for the least-privilege
 * runtime role (prisma/sql/20261219_runtime_role.sql, prepared not
 * run; design in the Phase 2 workspace doc job13-rls-design.md). The
 * pooled-URL rewriting above applies to whichever URL is chosen, so a
 * runtime URL gets the same pooler treatment. This helper never sees
 * the read-only ops path: lib/ops/summary.ts keeps its own
 * DATABASE_URL_READONLY-first selection.
 */
export function primaryDatabaseUrl(env: {
  DATABASE_URL_RUNTIME?: string | undefined
  DATABASE_URL?: string | undefined
}): string | undefined {
  const runtime = env.DATABASE_URL_RUNTIME?.trim()
  return runtime ? runtime : env.DATABASE_URL
}
