import { prisma } from '@/lib/db'

let ready: Promise<void> | null = null

const OPS_TABLES = ['OpsDecision', 'OpsSetting', 'OpsDigestItem', 'OpsDigestToken'] as const

/**
 * Probe-only since the F-13 stage-2 retirement (31 Dec 2026): the ops
 * tables exist in production (provisioned by
 * prisma/sql/20261124_ops.sql and, until now, by lazy DDL here), so
 * this only verifies they are there. The runtime database role must
 * not need DDL rights. A missing table is a loud throw naming the
 * table and the SQL file that provisions it — never a silent
 * recreation, and never a half-working ops surface.
 */
export function ensureOpsTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      for (const table of OPS_TABLES) {
        try {
          // Table names are fixed literals from OPS_TABLES above, never
          // caller input; each probe is a plain existence check.
          if (table === 'OpsDecision') await prisma.$queryRaw`SELECT 1 FROM "OpsDecision" LIMIT 1`
          else if (table === 'OpsSetting') await prisma.$queryRaw`SELECT 1 FROM "OpsSetting" LIMIT 1`
          else if (table === 'OpsDigestItem') await prisma.$queryRaw`SELECT 1 FROM "OpsDigestItem" LIMIT 1`
          else await prisma.$queryRaw`SELECT 1 FROM "OpsDigestToken" LIMIT 1`
        } catch (err) {
          throw new Error(
            `[ops] required table "${table}" is missing or unreadable. ` +
            'Provision it as the database owner (prisma/sql/20261124_ops.sql, ' +
            'after a snapshot); the app no longer creates tables at runtime. ' +
            `Probe error: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
      }
    })().catch((err) => {
      ready = null
      throw err
    })
  }
  return ready
}
