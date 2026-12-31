import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CONTEXT_SUFFIX, discoverFirstPartyJs, fetchBaseBaseline, ratchetGrowth } from './typecheck-ratchet'

// Typecheck gate (RED 792 H1, hardened RED 793 H1):
// - Signatures carry source-line context (hash of the trimmed
//   line the diagnostic points at), so swapping one error for a
//   different error with the same file/code/message cannot pass.
//   Legacy 3-part entries expired (RED 795 H1): every entry
//   carries its context signature, and the ratchet key is the
//   whole signature, context hash included (RED 796 M3).
// - Ratchet monotonic vs main: the baseline in this tree must
//   not exceed main's baseline in total or per whole
//   signature (context hash included). In CI the base baseline is read from git with
//   FETCH_HEAD provenance (origin/main for PRs, the push
//   payload's pre-push sha for pushes, however many commits
//   they carried); a failed fetch fails closed — a stale
//   FETCH_HEAD is never consulted.
// - Global/config diagnostics (no file location), unparseable
//   error lines, and a tsc crash (non-zero exit with no
//   parseable diagnostics) all fail.
// - Stale baseline entries fail: prune them in the same change.
// - First-party JS is discovered and checked too (every
//   .js/.mjs/.cjs under app/lib/components/scripts/src, public/
//   first-party JS incl. public/sw.js, and the root; only the
//   named vendored public JS is out of scope).
const baseline = JSON.parse(readFileSync(new URL('./typecheck-baseline.json', import.meta.url), 'utf8')) as string[]

function baseBaseline(): string[] | null {
  return fetchBaseBaseline({
    ci: !!process.env.CI,
    eventName: process.env.GITHUB_EVENT_NAME,
    eventPath: process.env.GITHUB_EVENT_PATH,
    git: (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }),
  })
}

const base = baseBaseline()
if (base === null) {
  if (process.env.CI) {
    console.error('typecheck: cannot read main baseline from git in CI — ratchet unverifiable, failing closed')
    process.exit(1)
  }
  console.error('typecheck: no git base baseline locally — ratchet skipped outside CI')
} else {
  const grown = ratchetGrowth(baseline, base)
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
const discoveredJs = discoverFirstPartyJs(process.cwd())
if (!discoveredJs.length) problems.push('checkJs: no first-party JS discovered — discovery broken, failing closed')
runTsc([
  '--allowJs', '--checkJs', '--noEmit', '--strict', '--target', 'es2022',
  '--module', 'esnext', '--moduleResolution', 'bundler', '--esModuleInterop',
  '--skipLibCheck', '--types', 'node', ...discoveredJs,
], 'checkJs')

if (problems.length) {
  console.error('typecheck: gate problems:')
  for (const p of problems) console.error('  ' + p)
  process.exit(1)
}

const exact = new Map<string, number>()
const legacyEntries = baseline.filter((entry) => !CONTEXT_SUFFIX.test(entry))
if (legacyEntries.length) {
  console.error(`typecheck: ${legacyEntries.length} legacy baseline entr${legacyEntries.length === 1 ? 'y' : 'ies'} without a context signature — migration expired, regenerate signatures:`)
  for (const entry of legacyEntries) console.error('  ' + entry)
  // Migration aid: print every current diagnostic signature so
  // the baseline can be regenerated from this run alone.
  console.error('current diagnostic signatures:')
  for (const d of diagnostics) console.error('  ' + d.signature)
  process.exit(1)
}
for (const entry of baseline) exact.set(entry, (exact.get(entry) ?? 0) + 1)
const fresh: Diagnostic[] = []
for (const d of diagnostics) {
  const nExact = exact.get(d.signature) ?? 0
  if (nExact > 0) { exact.set(d.signature, nExact - 1); continue }
  fresh.push(d)
}
if (fresh.length) {
  console.error(`typecheck: ${fresh.length} new error(s) not in scripts/typecheck-baseline.json:`)
  for (const d of fresh) console.error('  ' + d.display)
  console.error('signatures (for baseline migration, subject to the ratchet):')
  for (const d of fresh) console.error('  ' + d.signature)
  process.exit(1)
}
const stale = [...exact.entries()].filter(([, n]) => n > 0)
const staleCount = stale.reduce((a, [, n]) => a + n, 0)
if (staleCount > 0) {
  console.error(`typecheck: ${staleCount} stale baseline entr${staleCount === 1 ? 'y' : 'ies'} — prune scripts/typecheck-baseline.json in the same change:`)
  for (const [entry, n] of stale) console.error(`  ${entry} x${n}`)
  process.exit(1)
}
console.log(`typecheck: no new errors (${diagnostics.length} baselined latent errors remain, ratchet vs main held)`)
