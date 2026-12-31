import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

// Typecheck gate (RED 792 H1): tsc --noEmit runs in the unit
// chain so an undefined identifier (the judgeCollectionSnapshots
// class) can never ship again. The repo carries latent type
// errors from before the gate existed; they are baselined by
// file+code+message (line numbers excluded, so unrelated edits
// do not churn the baseline) and the gate fails on any NEW
// error. Fixing a baselined error: remove its line from
// scripts/typecheck-baseline.json in the same change.
const baseline = JSON.parse(readFileSync(new URL('./typecheck-baseline.json', import.meta.url), 'utf8')) as string[]
let output = ''
try {
  output = execFileSync('npx', ['tsc', '--noEmit', '--pretty', 'false'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
} catch (err) {
  output = String((err as { stdout?: string }).stdout ?? '')
  if (!output) throw err
}
const errors: string[] = []
for (const line of output.split('\n')) {
  const m = line.match(/^(.+?)\(\d+,\d+\): error (TS\d+): (.*)$/)
  if (m) errors.push(`${m[1]}|${m[2]}|${m[3]}`)
}
const remaining = new Map<string, number>()
for (const e of baseline) remaining.set(e, (remaining.get(e) ?? 0) + 1)
const fresh: string[] = []
for (const e of errors) {
  const n = remaining.get(e) ?? 0
  if (n > 0) remaining.set(e, n - 1)
  else fresh.push(e)
}
if (fresh.length) {
  console.error(`typecheck: ${fresh.length} new error(s) not in scripts/typecheck-baseline.json:`)
  for (const e of fresh) console.error('  ' + e.split('|').join(' '))
  process.exit(1)
}
const stale = [...remaining.values()].reduce((a, b) => a + b, 0)
console.log(`typecheck: no new errors (${errors.length} baselined latent errors remain${stale ? `, ${stale} baseline line(s) now stale — prune them` : ''})`)
