/**
 * Regenerates prisma/sql/20270101_held_back_title_flag.sql from
 * HELD_BACK_TITLE_ARMS (lib/community-shared.ts) and the
 * cancelled-status lists (lib/status-judgement.ts). Run after
 * any arm/list change, then re-run the SQL snapshot-first
 * (columns, triggers, backfill, verify mismatch = 0) BEFORE
 * merging code that relies on the new judgement — merge is
 * deploy. lib/held-back-flag.test.ts fails CI if the committed
 * SQL and the arm lists drift apart.
 *
 * Exact runner (tsx is a devDependency; the tsconfig flag
 * resolves the @/ aliases community-shared imports):
 *   npx tsx --tsconfig tsconfig.test.json scripts/generate-held-back-trigger.ts
 */
import { writeFileSync } from 'node:fs'
import { heldBackTitleFlagSql } from '../lib/held-back-flag-sql'

const path = new URL('../prisma/sql/20270101_held_back_title_flag.sql', import.meta.url)
writeFileSync(path, heldBackTitleFlagSql())
console.log(`wrote ${path.pathname}`)
