/**
 * A same-site path safe to use after sign-in.
 * Rejects absolute URLs, protocol-relative URLs and backslash tricks.
 * Also rejects whitespace and control characters anywhere in the value:
 * WHATWG URL parsing strips tab/LF/CR before parsing, which would
 * otherwise collapse a value like slash-TAB-slash-slash-host into a
 * protocol-relative URL pointing off-site.
 */
/** Login reads `next`. Older invoice links used `callbackUrl` for the same return path. */
export function requestedNext(next: string | null | undefined, callbackUrl: string | null | undefined): string | null {
  const value = (next ?? '').trim() || (callbackUrl ?? '').trim()
  return value || null
}

export function safeNextPath(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback
  const value = raw.trim()
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || value.includes('://')) return fallback
  if (value.length > 300 || /[\u0000-\u0020\u007f]/.test(value)) return fallback
  return value
}

/**
 * Resolve '.' and '..' path segments (percent-encoded dots included) the
 * way WHATWG URL parsing does downstream, keeping any query/fragment
 * suffix untouched. Without this, a crafted '/x/../account' or
 * '/%2e/account' would disguise its real destination from the checks
 * below while the router still resolves it to /account.
 */
function resolveDotSegments(path: string): string {
  const suffixAt = path.search(/[?#]/)
  const head = suffixAt === -1 ? path : path.slice(0, suffixAt)
  const suffix = suffixAt === -1 ? '' : path.slice(suffixAt)
  const out: string[] = []
  for (const seg of head.split('/')) {
    const decoded = seg.replace(/%2e/gi, '.')
    if (decoded === '.') continue
    if (decoded === '..') { out.pop(); continue }
    out.push(seg)
  }
  const joined = out.join('/')
  return (joined.startsWith('/') ? joined : `/${joined}`) + suffix
}

/**
 * Where a completed join lands (audit v2 C2): the context that triggered
 * sign-up when one was carried in `next` — the page/save behind the join
 * wall — otherwise home for event-goers and the dashboard for promoters.
 * Never /account: a settings page is not a first reward.
 */
export function postJoinPath(raw: string | null | undefined, role: 'CONSUMER' | 'PROMOTER'): string {
  const fallback = role === 'PROMOTER' ? '/promoter' : '/'
  const value = resolveDotSegments(safeNextPath(raw, fallback))
  // A brand-new member never lands on the settings page — not even via a
  // stale `next=/account` carried in from an old link (audit v2 C2). The
  // comparison uses the path portion only, so neither a query nor a
  // fragment can slip the settings page past the guard.
  const pathOnly = value.split(/[?#]/)[0]
  if (pathOnly === '/account' || pathOnly.startsWith('/account/')) return fallback
  return value
}

/**
 * The join wall's return path (lib/saved.ts dispatches the page's path +
 * query): the full value when it is a safe in-app path, degrading to the
 * bare pathname when the full value is rejected — e.g. a long faceted
 * board URL past the length cap — so the wall never loses the page
 * itself. Anything unusable falls back to home.
 */
export function joinWallNext(raw: string | null | undefined): string {
  const full = safeNextPath(raw, '')
  if (full) return resolveDotSegments(full)
  const pathname = raw ? raw.split(/[?#]/)[0] : null
  const degraded = safeNextPath(pathname, '/')
  return degraded === '/' ? degraded : resolveDotSegments(degraded)
}
