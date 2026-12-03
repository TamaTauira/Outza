/**
 * Fails CI when test-state copy regresses onto promoter surfaces
 * (Ruthless Audit v3, finding C5: the live promoter dashboard labelled its
 * paid tier "Go Pro (test mode, no charge)").
 *
 * Scope — promoter-facing source only:
 *   app/promoter/**, app/promoters/**, app/pricing/**
 *   components/promoter-*.tsx (dashboard shell, terms check, sales header)
 *   lib/payments-mode.ts and lib/promotion-end.ts — the shared promoter
 *   copy modules every promoter surface renders from.
 *
 * Out of scope, deliberately:
 *   - *.test.* files, e2e/ and this script itself: test code may name the
 *     strings it guards against.
 *   - Admin/internal modules such as lib/promoter-report.ts: there "QA"
 *     names the internal QA test accounts (a legitimate domain term, e.g.
 *     isQaAccountEmail in lib/qa-account.ts), not customer-facing copy.
 *
 * Patterns match rendered phrases, not identifiers or data values, so
 * legitimate code does not trip the check: paymentMode === 'test', the
 * PaymentsMode 'test' state and keys such as testBanner contain no banned
 * phrase. "QA" is matched uppercase-only, as the jargon marker.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const failures: string[] = []

const PATTERNS: { re: RegExp; label: string }[] = [
  { re: /test mode/i, label: '"test mode"' },
  { re: /\bQA\b/, label: '"QA"' },
  { re: /fixture/i, label: '"fixture"' },
  { re: /lorem/i, label: '"lorem"' },
]

const SCOPED_DIRS = ['app/promoter', 'app/promoters', 'app/pricing']
const SCOPED_FILES = ['lib/payments-mode.ts', 'lib/promotion-end.ts']

function walk(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === '.git') continue
    const abs = path.join(dir, name)
    if (statSync(abs).isDirectory()) walk(abs, out)
    else if (/\.(tsx|ts|css)$/.test(name) && !/\.test\.(tsx|ts)$/.test(name)) out.push(abs)
  }
  return out
}

function relOf(abs: string) {
  return path.relative(root, abs).split(path.sep).join('/')
}

const files: string[] = []
for (const dir of SCOPED_DIRS) {
  const abs = path.join(root, dir)
  if (existsSync(abs)) walk(abs, files)
}
for (const name of readdirSync(path.join(root, 'components'))) {
  if (/^promoter-.*\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) files.push(path.join(root, 'components', name))
}
for (const rel of SCOPED_FILES) {
  const abs = path.join(root, rel)
  if (existsSync(abs)) files.push(abs)
}

for (const abs of files) {
  const rel = relOf(abs)
  const lines = readFileSync(abs, 'utf8').split('\n')
  lines.forEach((line, i) => {
    for (const { re, label } of PATTERNS) {
      if (re.test(line)) failures.push(`${rel}:${i + 1} promoter copy contains ${label}`)
    }
  })
}

if (failures.length) {
  console.error(failures.join('\n'))
  console.error(`\n${failures.length} promoter copy check failure(s)`)
  process.exit(1)
}
console.log('promoter copy check ok')
