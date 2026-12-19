import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

// F-13 / B-1 stage 1 wiring pin: lib/db.ts must route its primary
// connection through primaryDatabaseUrl (lib/db-url.ts), so the
// DATABASE_URL_RUNTIME preference cannot silently rot back to a direct
// DATABASE_URL read. Behavioural coverage of the selection itself lives
// in lib/db-url.test.ts; this pin only proves the wiring, in the style
// of lib/health.test.ts's route pins.
test('lib/db.ts builds its clients from primaryDatabaseUrl(process.env)', () => {
  const dbUrl = new URL('./db.ts', import.meta.url)
  assert.ok(existsSync(dbUrl), 'lib/db.ts must exist')
  const db = readFileSync(dbUrl, 'utf8')
  assert.ok(db.includes('primaryDatabaseUrl'), 'lib/db.ts must use the primaryDatabaseUrl helper')
  assert.ok(
    db.includes('pooledDatabaseUrl(primaryDatabaseUrl(process.env)'),
    'the pooled primary URL must come from primaryDatabaseUrl(process.env)',
  )
  assert.ok(
    !db.includes('pooledDatabaseUrl(process.env.DATABASE_URL'),
    'lib/db.ts must not pass DATABASE_URL to the pool rewriter directly any more',
  )
  // The datasource override stays the schema's real datasource name
  // (prisma/schema.prisma declares `datasource db`).
  assert.ok(db.includes('datasources: { db: { url } }'), 'the Prisma datasource override must stay keyed `db`')
})

test('the read-only ops path keeps its own selection and is not routed through the runtime URL', () => {
  const summaryUrl = new URL('./ops/summary.ts', import.meta.url)
  assert.ok(existsSync(summaryUrl), 'lib/ops/summary.ts must exist')
  const summary = readFileSync(summaryUrl, 'utf8')
  assert.ok(summary.includes('DATABASE_URL_READONLY'), 'the ops summary must keep preferring DATABASE_URL_READONLY')
  assert.ok(!summary.includes('DATABASE_URL_RUNTIME'), 'the ops summary must not consult DATABASE_URL_RUNTIME')
  assert.ok(!summary.includes('primaryDatabaseUrl'), 'the ops summary must not use the primary-URL helper')
})
