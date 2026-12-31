import { prisma } from '@/lib/db'

const jobs = {
  quality: 'quality-pass',
  images: 'image-pass',
  localImport: 'local-import',
  discover: 'image-discover',
  moshtix: 'moshtix-refresh',
  humanitix: 'humanitix-refresh',
  eventbrite: 'eventbrite-refresh',
  scheduleScan: 'schedule-scan',
  opsResolve: 'ops-resolve',
} as const

export type JobName = keyof typeof jobs

let ready: Promise<void> | null = null

/**
 * Probe-only since the F-13 stage-2 retirement (31 Dec 2026): the
 * table and its cursor columns exist in production (provisioned by
 * prisma/sql/20261104_job_watermark.sql plus the sweepId column, and
 * until now by lazy DDL here), so this only verifies they are there.
 * The runtime database role must not need DDL rights. A missing
 * table or column is a loud throw naming what is missing and the SQL
 * file that provisions it.
 */
function ensureTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      try {
        await prisma.$queryRaw`SELECT 1 FROM "JobWatermark" LIMIT 1`
      } catch (err) {
        throw new Error(
          '[job-watermark] required table "JobWatermark" is missing or unreadable. ' +
          'Provision it as the database owner (prisma/sql/20261104_job_watermark.sql and ' +
          'prisma/sql/20261231_ensure_aux_tables.sql, after a snapshot); the app no ' +
          `longer creates tables at runtime. Probe error: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
      for (const column of ['cursorPage', 'cursorPageSize', 'sweepId'] as const) {
        const rows = await prisma.$queryRaw<{ column_name: string }[]>`
          SELECT column_name FROM information_schema.columns
          WHERE table_name = 'JobWatermark' AND column_name = ${column}
          LIMIT 1
        `
        if (!rows.length) {
          throw new Error(
            `[job-watermark] required column "JobWatermark"."${column}" is missing. ` +
            'Provision it as the database owner (prisma/sql/20261231_ensure_aux_tables.sql, ' +
            'after a snapshot); the app no longer alters tables at runtime.',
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

export type JobMark = { at: Date; page: number; pageSize: number; sweepId: string | null }

async function readMark(job: JobName): Promise<JobMark | null> {
  await ensureTable()
  const rows = await prisma.$queryRaw<{ cursorAt: Date; cursorPage: number | null; cursorPageSize: number | null; sweepId: string | null }[]>`
    SELECT "cursorAt", "cursorPage", "cursorPageSize", "sweepId" FROM "JobWatermark" WHERE "job" = ${jobs[job]} LIMIT 1
  `
  const at = rows[0]?.cursorAt
  if (!at) return null
  const page = rows[0]?.cursorPage
  const pageSize = rows[0]?.cursorPageSize
  const sweepId = rows[0]?.sweepId
  return {
    at: new Date(at),
    page: page != null && page > 0 ? page : 0,
    pageSize: pageSize != null && pageSize > 0 ? pageSize : 0,
    sweepId: sweepId && /^[a-z0-9]+$/i.test(sweepId) ? sweepId.toLowerCase() : null,
  }
}

/** When the job last finished a pass. Null means it has not completed one yet. */
export async function readJobCursor(job: JobName): Promise<Date | null> {
  return (await readMark(job))?.at ?? null
}

/** Cursor time plus an optional page, for a feed that cannot finish in one invocation. */
export async function readJobMark(job: JobName): Promise<JobMark | null> {
  return readMark(job)
}

/** Remember a cursor. Pass the time the pass started so rows written during it are read next time. An empty sweep id clears one. */
export async function writeJobCursor(job: JobName, cursorAt: Date, page = 0, pageSize = 0, sweepId: string | null = null): Promise<void> {
  await ensureTable()
  const storedPage = Number.isFinite(page) ? Math.max(0, Math.floor(page)) : 0
  const storedSize = Number.isFinite(pageSize) ? Math.max(0, Math.floor(pageSize)) : 0
  const storedSweep = sweepId && /^[a-z0-9]+$/i.test(sweepId) ? sweepId.toLowerCase().slice(0, 40) : ''
  await prisma.$executeRaw`
    INSERT INTO "JobWatermark" ("job", "cursorAt", "cursorPage", "cursorPageSize", "sweepId", "updatedAt")
    VALUES (${jobs[job]}, ${cursorAt}, ${storedPage}, ${storedSize}, ${storedSweep}, NOW())
    ON CONFLICT ("job") DO UPDATE SET "cursorAt" = ${cursorAt}, "cursorPage" = ${storedPage}, "cursorPageSize" = ${storedSize}, "sweepId" = ${storedSweep}, "updatedAt" = NOW()
  `
}

function heartbeatJob(name: string): string {
  return `hb:${name.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40)}`
}

/** Marks a cron as finished. The owner-alerts watchdog reads these. */
export async function writeHeartbeat(name: string, at = new Date()): Promise<void> {
  await ensureTable()
  const job = heartbeatJob(name)
  await prisma.$executeRaw`
    INSERT INTO "JobWatermark" ("job", "cursorAt", "cursorPage", "cursorPageSize", "sweepId", "updatedAt")
    VALUES (${job}, ${at}, 0, 0, '', NOW())
    ON CONFLICT ("job") DO UPDATE SET "cursorAt" = ${at}, "updatedAt" = NOW()
  `
}

export async function readHeartbeats(): Promise<{ name: string; at: Date }[]> {
  await ensureTable()
  const rows = await prisma.$queryRaw<{ job: string; cursorAt: Date }[]>`
    SELECT "job", "cursorAt" FROM "JobWatermark" WHERE "job" LIKE 'hb:%'
  `
  return rows.map((row) => ({ name: row.job.slice(3), at: new Date(row.cursorAt) }))
}

/** Prisma filter for rows touched after the cursor. Empty when this is the first pass. */
export function changedSince(cursor: Date | null): { updatedAt: { gt: Date } } | Record<string, never> {
  return cursor ? { updatedAt: { gt: cursor } } : {}
}
