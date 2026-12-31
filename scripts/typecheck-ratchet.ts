import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Typecheck ratchet logic (RED 795 H1), split from the gate so
 * the push-path provenance rules are behaviourally testable
 * against real git repositories.
 */

export const CONTEXT_SUFFIX = /\|[0-9a-f]{12}$/

export function prefixOf(entry: string): string {
  return entry.replace(CONTEXT_SUFFIX, '')
}

/** Ratchet key is the whole file|code|message prefix: a
 * message swap is growth, never a free migration. */
export function countsByPrefix(entries: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const e of entries) {
    const key = prefixOf(e)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

export function ratchetGrowth(mine: string[], base: string[]): string[] {
  const grown: string[] = []
  const theirs = countsByPrefix(base)
  for (const [prefix, n] of countsByPrefix(mine)) {
    const allowed = theirs.get(prefix) ?? 0
    if (n > allowed) grown.push(`${prefix} (${allowed} on main -> ${n} here)`)
  }
  if (mine.length > base.length) grown.push(`total (${base.length} on main -> ${mine.length} here)`)
  return grown
}

export type GitRunner = (args: string[]) => string

const SHA = /^[0-9a-f]{40}$/

/** Pre-push base for a push event: the payload's `before` sha,
 * however many commits the push carried. Zero/missing is no
 * base — never HEAD^, which is inside a multi-commit push. */
export function prePushBase(payload: unknown): string | null {
  const before = (payload as { before?: unknown } | null)?.before
  return typeof before === 'string' && SHA.test(before) && !/^0+$/.test(before) ? before : null
}

function parseBaseline(raw: string): string[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) && parsed.every((e) => typeof e === 'string') ? parsed as string[] : null
  } catch { return null }
}

/**
 * Read the base baseline with FETCH_HEAD provenance:
 * - CI push: fetch the payload's pre-push sha, verify
 *   FETCH_HEAD is exactly that sha, read from it.
 * - CI other events: fetch main into origin/main with an
 *   explicit refspec, verify FETCH_HEAD equals origin/main.
 * - A failed fetch fails closed (null): a stale FETCH_HEAD
 *   from checkout or an earlier step is never consulted.
 * - Outside CI: origin/main or main if present, else null.
 */
export function fetchBaseBaseline(opts: {
  ci: boolean
  eventName?: string
  eventPath?: string
  git: GitRunner
  readEvent?: (path: string) => string
}): string[] | null {
  const { git } = opts
  const show = (ref: string) => parseBaseline(git(['show', `${ref}:scripts/typecheck-baseline.json`]))
  if (!opts.ci) {
    for (const ref of ['origin/main', 'main']) {
      try { const base = show(ref); if (base) return base } catch { /* next */ }
    }
    return null
  }
  try {
    if (opts.eventName === 'push') {
      const payload = JSON.parse((opts.readEvent ?? ((p: string) => readFileSync(p, 'utf8')))(opts.eventPath ?? '')) as unknown
      const before = prePushBase(payload)
      if (!before) return null
      git(['fetch', '--depth=1', 'origin', before])
      const fetchHead = git(['rev-parse', 'FETCH_HEAD']).trim()
      if (fetchHead !== before) return null
      return show('FETCH_HEAD')
    }
    git(['fetch', '--depth=1', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
    const fetchHead = git(['rev-parse', 'FETCH_HEAD']).trim()
    const originMain = git(['rev-parse', 'origin/main']).trim()
    if (!SHA.test(fetchHead) || fetchHead !== originMain) return null
    return show('origin/main')
  } catch {
    return null
  }
}

/** Every first-party JS file checkJs must discover: app/lib/
 * components/scripts/src and the repo root, never public/
 * vendored JS, node_modules or build output. */
export function discoverFirstPartyJs(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string, rel: string) => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (['node_modules', '.next', '.build', 'public', '.git'].includes(entry.name)) continue
        walk(join(dir, entry.name), childRel)
      } else if (/\.(js|mjs|cjs)$/.test(entry.name)) found.push(childRel)
    }
  }
  for (const top of ['app', 'lib', 'components', 'scripts', 'src']) walk(join(root, top), top)
  let rootEntries: import('node:fs').Dirent[]
  try { rootEntries = readdirSync(root, { withFileTypes: true }) } catch { rootEntries = [] }
  for (const entry of rootEntries) {
    if (entry.isFile() && /\.(js|mjs|cjs)$/.test(entry.name)) found.push(entry.name)
  }
  return found.sort()
}
