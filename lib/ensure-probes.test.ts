import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// F-13 stage-2 probe-only retirement pins: these five modules used to
// run lazy DDL at first use, which forced the runtime database role
// to hold DDL rights. They now only probe. If DDL creeps back into
// any of them, this test fails before the runtime role silently
// needs its rights back.
const MODULES: { path: string; probe: RegExp }[] = [
  { path: './ops/ensure.ts', probe: /SELECT 1 FROM "OpsDecision" LIMIT 1/ },
  { path: './job-watermark.ts', probe: /information_schema\.columns/ },
  { path: './ops/source-pause.ts', probe: /SELECT 1 FROM "SourceHealthState" LIMIT 1/ },
  { path: './guest-upload-token.ts', probe: /SELECT 1 FROM "GuestImageUploadToken" LIMIT 1/ },
  { path: './upload-rate-limit.ts', probe: /SELECT 1 FROM "UploadRateLimit" LIMIT 1/ },
]

for (const { path, probe } of MODULES) {
  test(`${path} probes only: no DDL remains`, () => {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8')
    assert.ok(!/\bCREATE\b/.test(source), `${path} must not contain CREATE`)
    assert.ok(!/\bALTER\b/.test(source), `${path} must not contain ALTER`)
    assert.ok(!/\bDROP\b/.test(source), `${path} must not contain DROP`)
    assert.match(source, probe, `${path} must keep its existence probe`)
  })
}

test('job-watermark probes each cursor column by name', () => {
  const source = readFileSync(new URL('./job-watermark.ts', import.meta.url), 'utf8')
  for (const column of ['cursorPage', 'cursorPageSize', 'sweepId']) {
    assert.ok(source.includes(`'${column}'`), `column probe for ${column} must stay`)
  }
})

test('the provisioning SQL file covers the retired DDL and is idempotent', () => {
  const sql = readFileSync(new URL('../prisma/sql/20261231_ensure_aux_tables.sql', import.meta.url), 'utf8')
  assert.match(sql, /CREATE TABLE IF NOT EXISTS "GuestImageUploadToken"/)
  assert.match(sql, /CREATE TABLE IF NOT EXISTS "UploadRateLimit"/)
  assert.match(sql, /ADD COLUMN IF NOT EXISTS "sweepId"/)
  assert.match(sql, /ADD COLUMN IF NOT EXISTS "cursorPage"/)
  assert.match(sql, /ADD COLUMN IF NOT EXISTS "cursorPageSize"/)
  assert.ok(!/CREATE TABLE (?!IF NOT EXISTS)/.test(sql), 'every table creation must be idempotent')
  assert.ok(!/ADD COLUMN (?!IF NOT EXISTS)/.test(sql), 'every column addition must be idempotent')
})

test('aux SQL is standalone-safe, ordered, non-destructive and safe before merge', () => {
  const sql = readFileSync(new URL('../prisma/sql/20261231_ensure_aux_tables.sql', import.meta.url), 'utf8')
  // Standalone guard: JobWatermark is created if missing before the alters.
  assert.match(sql, /CREATE TABLE IF NOT EXISTS "JobWatermark"/)
  assert.ok(
    sql.indexOf('CREATE TABLE IF NOT EXISTS "JobWatermark"') < sql.indexOf('ALTER TABLE "JobWatermark"'),
    'JobWatermark create must precede its alters',
  )
  // Header orders the full set and states pre-merge safety.
  const order = ['20261104_job_watermark.sql', '20261124_ops.sql', '20261124_source_health.sql', '20261231_ensure_aux_tables.sql']
  const positions = order.map((name) => sql.indexOf(name))
  assert.ok(positions.every((pos) => pos !== -1), 'header must name every file in the set')
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'header must list the files in run order')
  assert.match(sql, /SAFE TO RUN BEFORE MERGE/)
  // Nothing destructive, ever.
  assert.ok(!/\b(DROP|DELETE|TRUNCATE)\b/i.test(sql), 'aux SQL must contain no destructive statement')
})
