/**
 * Read-only census of stored multi-day rows whose description states
 * per-day times. It does not update rows, send mail, or call the model.
 *
 * Each upcoming row stored as one span (endDate after date) is judged by
 * lib/description-schedule against its own description:
 *  - clearly wrong: the description states an exact per-day schedule the
 *    stored span flattens (ingest now splits these at the source, so a
 *    clearly-wrong row is one a sweep has not rewritten yet);
 *  - ambiguous: the description attempts a per-day schedule that cannot
 *    be reconciled exactly — a human decides, nothing is auto-fixed.
 *
 *   npx tsx scripts/census-schedule-conflicts.ts
 *
 * Production reads need CENSUS_ALLOW_PROD=1 in the environment, on top of
 * DATABASE_URL, so a stray run cannot point at the live branch by habit.
 */
import { prisma } from '@/lib/db'
import { classifyScheduleConflict } from '@/lib/description-schedule'
import { toSydneyParts } from '@/lib/event-store-parts'

const PROD_BRANCH = 'br-polished-brook-a7bed0u2'
const PAGE = 500
const SAMPLE = 20

function guard() {
  const url = process.env.DATABASE_URL ?? ''
  if (!url) {
    console.error('DATABASE_URL is not set. This census only reads, but it still needs a database to read.')
    process.exit(1)
  }
  if (url.includes(PROD_BRANCH) && process.env.CENSUS_ALLOW_PROD !== '1') {
    console.error('DATABASE_URL points at the production branch. Set CENSUS_ALLOW_PROD=1 to run this read-only census against it.')
    process.exit(1)
  }
}

async function main() {
  guard()
  const today = toSydneyParts(new Date(), 'Australia/Sydney').date
  let after: string | undefined
  let total = 0
  let clearlyWrong = 0
  let ambiguous = 0
  const wrongSample: Record<string, unknown>[] = []
  const ambiguousSample: Record<string, unknown>[] = []
  for (;;) {
    const rows = await prisma.event.findMany({
      where: {
        date: { gte: new Date(`${today}T00:00:00.000Z`) },
        endDate: { not: null },
        duplicateOfId: null,
        deletedAt: null,
        ...(after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: 'asc' },
      take: PAGE,
      select: { id: true, title: true, source: true, date: true, endDate: true, time: true, endTime: true, description: true },
    })
    if (!rows.length) break
    after = rows[rows.length - 1].id
    for (const row of rows) {
      const date = row.date.toISOString().slice(0, 10)
      const endDate = row.endDate ? row.endDate.toISOString().slice(0, 10) : null
      if (!endDate || endDate <= date) continue
      total++
      const conflict = classifyScheduleConflict(row.description, {
        startDate: date,
        startTime: row.time,
        endDate,
        endTime: row.endTime,
      })
      if (!conflict) continue
      if (conflict.kind === 'split') {
        clearlyWrong++
        if (wrongSample.length < SAMPLE) {
          wrongSample.push({ id: row.id, title: row.title, source: row.source, stored: `${date} ${row.time ?? ''} to ${endDate} ${row.endTime ?? ''}`, sessions: conflict.sessions })
        }
      } else {
        ambiguous++
        if (ambiguousSample.length < SAMPLE) {
          ambiguousSample.push({ id: row.id, title: row.title, source: row.source, stored: `${date} ${row.time ?? ''} to ${endDate} ${row.endTime ?? ''}` })
        }
      }
    }
    if (rows.length < PAGE) break
  }
  console.log(JSON.stringify({ today, totalMultiDay: total, clearlyWrong, ambiguous, clean: total - clearlyWrong - ambiguous, wrongSample, ambiguousSample }, null, 2))
  await prisma.$disconnect()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
