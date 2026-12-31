import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Typecheck gate (RED 792 H1, hardened RED 793 H1):
// - Signatures carry source-line context (hash of the trimmed
//   line the diagnostic points at), so swapping one error for a
//   different error with the same file/code/message cannot pass.
//   Legacy 3-part baseline entries still match by prefix during
//   migration, but the ratchet below is judged on prefixes, so
//   migration can never grow the baseline.
// - Ratchet monotonic vs main: the baseline in this tree must
//   not exceed main's baseline in total or per file|code|message
//   prefix. In CI the base baseline is read from git
//   (origin/main for PRs, HEAD^ for pushes to main); if CI
//   cannot read it, the gate fails rather than skipping.
// - Global/config diagnostics (no file location), unparseable
//   error lines, and a tsc crash (non-zero exit with no
//   parseable diagnostics) all fail.
// - Stale baseline entries fail: prune them in the same change.
// - First-party JS is checked too (tsconfig.checkjs.json:
//   lib/canonical-host.js, lib/content-security.js,
//   next.config.js, postcss.config.js; public vendored JS is
//   out of scope).
const baseline = JSON.parse(readFileSync(new URL('./typecheck-baseline.json', import.meta.url), 'utf8')) as string[]

const CONTEXT_SUFFIX = /\|[0-9a-f]{12}$/
function prefixOf(entry: string): string {
  // Messages themselves contain '|' (union types); only a
  // trailing 12-hex context hash marks a contextual entry.
  return entry.replace(CONTEXT_SUFFIX, '')
}

function countsByPrefix(entries: string[]): Map<string, number> {
  // Ratchet key is file|code: a message drift (type shape
  // changed by the same fix) may migrate an entry, but the
  // count per file|code and the total may never grow.
  const counts = new Map<string, number>()
  for (const e of entries) {
    const key = prefixOf(e).split('|').slice(0, 2).join('|')
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

function baseBaseline(): string[] | null {
  // Shallow CI checkout: fetch main's tip so its baseline is
  // readable without a workflow fetch-depth change.
  if (process.env.CI && process.env.GITHUB_EVENT_NAME !== 'push') {
    try {
      execFileSync('git', ['fetch', '--depth=1', 'origin', 'main'], { stdio: 'ignore' })
    } catch { /* fall through to refs; CI fails closed below */ }
  }
  if (process.env.CI && process.env.GITHUB_EVENT_NAME === 'push') {
    // Shallow push checkout: HEAD's first parent is the prior
    // main; fetch it by sha so its baseline is readable.
    try {
      const parents = execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { encoding: 'utf8' })
        .trim().split(/\s+/)
      if (parents[1]) execFileSync('git', ['fetch', '--depth=1', 'origin', parents[1]], { stdio: 'ignore' })
    } catch { /* fall through to refs; CI fails closed below */ }
  }
  const refs = process.env.GITHUB_EVENT_NAME === 'push'
    ? ['FETCH_HEAD', 'HEAD^', 'origin/main^']
    : ['FETCH_HEAD', 'origin/main', 'main']
  for (const ref of refs) {
    try {
      const raw = execFileSync('git', ['show', `${ref}:scripts/typecheck-baseline.json`], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      })
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) return parsed as string[]
    } catch { /* try next ref */ }
  }
  return null
}

const base = baseBaseline()
if (base === null) {
  if (process.env.CI) {
    console.error('typecheck: cannot read main baseline from git in CI — ratchet unverifiable, failing closed')
    process.exit(1)
  }
  console.error('typecheck: no git base baseline locally — ratchet skipped outside CI')
} else {
  const mine = countsByPrefix(baseline)
  const theirs = countsByPrefix(base)
  const grown: string[] = []
  for (const [prefix, n] of mine) {
    const allowed = theirs.get(prefix) ?? 0
    if (n > allowed) grown.push(`${prefix} (${allowed} on main -> ${n} here)`)
  }
  if (baseline.length > base.length) grown.push(`total (${base.length} on main -> ${baseline.length} here)`)
  if (grown.length) {
    console.error('typecheck: baseline grew vs main — the ratchet only moves down:')
    for (const g of grown) console.error('  ' + g)
    process.exit(1)
  }
}

type Diagnostic = { signature: string; prefix: string; display: string }
const diagnostics: Diagnostic[] = []
const problems: string[] = []

function contextHash(file: string, line: number): string {
  try {
    const text = readFileSync(file, 'utf8').split('\n')[line - 1] ?? ''
    const normalised = text.trim().replace(/\s+/g, ' ')
    return createHash('sha256').update(normalised).digest('hex').slice(0, 12)
  } catch {
    return 'unreadable'
  }
}

function runTsc(args: string[], label: string): void {
  let output = ''
  let status = 0
  try {
    output = execFileSync('npx', ['tsc', ...args, '--pretty', 'false'], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    })
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number }
    output = String(e.stdout ?? '')
    status = e.status ?? 1
    if (e.stderr) problems.push(`${label}: tsc wrote to stderr: ${String(e.stderr).slice(0, 500)}`)
  }
  let parsed = 0
  for (const line of output.split('\n')) {
    if (!line.trim()) continue
    const located = line.match(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/)
    if (located) {
      parsed++
      const prefix = `${located[1]}|${located[4]}|${located[5]}`
      diagnostics.push({
        prefix,
        signature: `${prefix}|${contextHash(located[1], Number(located[2]))}`,
        display: line,
      })
      continue
    }
    const global = line.match(/^error (TS\d+): (.*)$/)
    if (global) {
      parsed++
      problems.push(`${label}: global/config diagnostic: ${line}`)
      continue
    }
    if (/error TS\d+/.test(line)) {
      problems.push(`${label}: unparseable diagnostic line: ${line}`)
      continue
    }
    if (/^\s/.test(line)) continue
    problems.push(`${label}: unexpected tsc output: ${line}`)
  }
  if (status !== 0 && parsed === 0) {
    problems.push(`${label}: tsc exited ${status} with no parseable diagnostics — crash, failing closed`)
  }
  if (status === 0 && parsed > 0) {
    problems.push(`${label}: tsc exited 0 but printed ${parsed} diagnostic(s)`)
  }
}

runTsc(['--noEmit'], 'tsconfig')
runTsc(['-p', 'tsconfig.checkjs.json'], 'checkJs')

if (problems.length) {
  console.error('typecheck: gate problems:')
  for (const p of problems) console.error('  ' + p)
  process.exit(1)
}

const exact = new Map<string, number>()
const legacy = new Map<string, number>()
for (const entry of baseline) {
  if (CONTEXT_SUFFIX.test(entry)) exact.set(entry, (exact.get(entry) ?? 0) + 1)
  else legacy.set(entry, (legacy.get(entry) ?? 0) + 1)
}
const fresh: Diagnostic[] = []
for (const d of diagnostics) {
  const nExact = exact.get(d.signature) ?? 0
  if (nExact > 0) { exact.set(d.signature, nExact - 1); continue }
  const nLegacy = legacy.get(d.prefix) ?? 0
  if (nLegacy > 0) { legacy.set(d.prefix, nLegacy - 1); continue }
  fresh.push(d)
}
if (fresh.length) {
  console.error(`typecheck: ${fresh.length} new error(s) not in scripts/typecheck-baseline.json:`)
  for (const d of fresh) console.error('  ' + d.display)
  console.error('signatures (for baseline migration, subject to the ratchet):')
  for (const d of fresh) console.error('  ' + d.signature)
  process.exit(1)
}
const stale = [...exact.entries(), ...legacy.entries()].filter(([, n]) => n > 0)
const staleCount = stale.reduce((a, [, n]) => a + n, 0)
if (staleCount > 0) {
  console.error(`typecheck: ${staleCount} stale baseline entr${staleCount === 1 ? 'y' : 'ies'} — prune scripts/typecheck-baseline.json in the same change:`)
  for (const [entry, n] of stale) console.error(`  ${entry} x${n}`)
  process.exit(1)
}
console.log(`typecheck: no new errors (${diagnostics.length} baselined latent errors remain, ratchet vs main held)`)
