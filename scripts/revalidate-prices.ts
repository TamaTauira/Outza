/**
 * One-off re-validation of stored prices against the publishable bound
 * (DATA diagnosis Fix P1; owner thresholds approved 2026-11-29: flag over
 * $1,000, suppress over $2,500 per ticket).
 *
 * Rows stored before the bound existed can still carry an out-of-bound
 * range in their price columns. Display already suppresses them
 * (resolveStoredPrice), so this pass is storage hygiene, not a display
 * fix: for every upcoming row whose stored price resolves as suppressed,
 * it clears price / priceMin / priceMax — the event then reads exactly
 * like a fresh suppressed ingest ("See website", ticket link untouched,
 * never a clamped or invented number) — and leaves a PRICE_SUPPRESSED
 * row in QualityAudit as the record. Rows in the $1,000–$2,500 flag band
 * are counted and sampled, never written.
 *
 * PREPARED, NOT YET RUN. Do not run apply mode against production until
 * a Neon snapshot exists and the report has been accepted in chat (the
 * standing production-DB rule). See docs/ops.md.
 *
 *   PRICE_REVALIDATE=report npx tsx scripts/revalidate-prices.ts
 *   PRICE_REVALIDATE=apply PRICE_REVALIDATE_PROD=1 npx tsx scripts/revalidate-prices.ts
 */
import { prisma } from '../lib/prisma'
import { resolveStoredPrice } from '../lib/price'

const PROD_BRANCH = 'br-polished-brook-a7bed0u2'
const PAGE = 200
const SAMPLE = 20

function mode(): 'report' | 'apply' {
  const url = process.env.DATABASE_URL ?? ''
  if (!url) {
    console.error('DATABASE_URL is not set.')
    process.exit(1)
  }
  const m = process.env.PRICE_REVALIDATE
  if (m !== 'report' && m !== 'apply') {
    console.error('Refusing to run. Set PRICE_REVALIDATE=report (read-only) or PRICE_REVALIDATE=apply. See docs/ops.md.')
    process.exit(1)
  }
  const prod = url.includes(PROD_BRANCH) || url.includes('polished-brook')
  if (prod && m === 'apply' && process.env.PRICE_REVALIDATE_PROD !== '1') {
    console.error('Refusing to write production. Take a Neon snapshot first, then set PRICE_REVALIDATE_PROD=1.')
    process.exit(1)
  }
  if (prod) console.log(m === 'apply' ? 'Writing production (snapshot-armed).' : 'Reading production. This process will not write.')
  return m
}

async function main() {
  const runMode = mode()
  const now = new Date()
  let cursor: string | undefined
  let scanned = 0
  let suppressed = 0
  let flagged = 0
  const bySource = new Map<string, number>()
  const samples: string[] = []
  for (;;) {
    const rows = await prisma.event.findMany({
      where: {
        deletedAt: null,
        date: { gte: now },
        OR: [{ price: { not: null } }, { priceMin: { not: null } }, { priceMax: { not: null } }],
      },
      select: { id: true, title: true, source: true, price: true, priceMin: true, priceMax: true, isFree: true },
      orderBy: { id: 'asc' },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })
    if (!rows.length) break
    for (const row of rows) {
      scanned += 1
      const resolved = resolveStoredPrice(row.isFree, row.price, row.priceMin, row.priceMax)
      if (resolved.suppressed) {
        suppressed += 1
        bySource.set(row.source, (bySource.get(row.source) ?? 0) + 1)
        if (samples.length < SAMPLE) {
          samples.push(`${row.title} — stored ${row.price ?? '(columns only)'} [${row.priceMin ?? '–'}..${row.priceMax ?? '–'}] (${row.source})`)
        }
        if (runMode === 'apply') {
          await prisma.event.update({
            where: { id: row.id },
            data: { price: null, priceMin: null, priceMax: null, isFree: false },
          })
          await prisma.qualityAudit.create({
            data: {
              eventId: row.id,
              action: 'PRICE_SUPPRESSED',
              status: null,
              detail: `Stored price ${row.price ?? '(columns only)'} (min ${row.priceMin ?? '–'}, max ${row.priceMax ?? '–'}) breached the $2,500 publishable bound; price fields cleared by scripts/revalidate-prices.ts. The listing now shows "See website".`.slice(0, 2000),
            },
          })
        }
      } else if (resolved.kind === 'paid' && resolved.flagged) {
        flagged += 1
      }
    }
    cursor = rows[rows.length - 1].id
    if (rows.length < PAGE) break
  }
  console.log(`[price-revalidate] mode=${runMode} scanned=${scanned} suppressed=${suppressed} flagged=${flagged}`)
  for (const [source, count] of [...bySource.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  suppressed ${source}: ${count}`)
  }
  for (const sample of samples) console.log(`  - ${sample}`)
  console.log(runMode === 'apply' ? 'Apply finished. Stored prices over the bound are cleared.' : 'Report finished. No rows were updated.')
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
