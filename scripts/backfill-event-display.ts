/**
 * Resize upcoming event images to the same 480/960/1440 AVIF and WebP files
 * ingest writes, on the same object store. The original imageUrl is never
 * changed or removed.
 *
 * Default is a count. Nothing is downloaded or written.
 *
 *   DATABASE_URL=... npx tsx scripts/backfill-event-display.ts
 *
 * Apply, in batches of 50. Stop it and run it again: finished rows are skipped.
 * Take a Neon snapshot first. This needs the same store env ingest uses.
 * AWS_BUCKET_NAME is required. Also set AWS_REGION for AWS S3, or
 * AWS_ENDPOINT_URL_S3 (S3_ENDPOINT is the fallback name) for an S3-compatible
 * store such as Cloudflare R2. AWS_FOLDER_PREFIX should end with a slash.
 * Set S3_PUBLIC_BASE_URL (no trailing slash) when objects are served from a
 * public origin other than amazonaws.com. Apply prints the target bucket and
 * the endpoint host. It never prints credentials.
 *
 *   DATABASE_URL=... \
 *   AWS_BUCKET_NAME=... \
 *   AWS_REGION=... \
 *   AWS_FOLDER_PREFIX=... \
 *   AWS_ACCESS_KEY_ID=... \
 *   AWS_SECRET_ACCESS_KEY=... \
 *   npx tsx scripts/backfill-event-display.ts --apply
 *
 * For Cloudflare R2, set AWS_ENDPOINT_URL_S3 and S3_PUBLIC_BASE_URL. AWS_REGION
 * may be omitted; the client then uses auto.
 *
 * Optional: --batch 50 (1–200).
 * Times are Australia/Sydney.
 *
 * The counting and batching live in lib/images/display-backfill-run.ts,
 * shared with the /api/cron/backfill-display route; this script is the
 * command-line front end and prints the same lines it always has.
 */
import { storageApplyTarget } from '../lib/aws-config'
import { prisma } from '../lib/prisma'
import { HOME_PASSTHROUGH_HANDLE, parseBackfillArgs } from '../lib/images/display-backfill'
import { backfillReport, runBackfillBatch } from '../lib/images/display-backfill-run'

function sydneyNow(): string {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date())
}

function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function report(today: Date) {
  const result = await backfillReport(today)
  console.log(`Event image derivative report (${sydneyNow()})`)
  console.log('Count only. No downloads, no uploads, no row updates.')
  console.log(`Rows still to resize: ${result.queued}`)
  console.log(`Distinct original URLs: ${result.distinctUrls}`)
  console.log(`Home Humanitix PNG rows still missing a derivative: ${result.passthrough} (${HOME_PASSTHROUGH_HANDLE})`)
  console.log(`Estimated files: ${result.estimateFiles} (up to 3 widths × AVIF + WebP)`)
  console.log(`Estimated storage: ${mb(result.estimateBytes)} (${result.estimateBytes} bytes)`)
  console.log('Add --apply to write derivatives in batches of 50. The original image URL is kept.')
}

async function apply(today: Date, batch: number) {
  const target = storageApplyTarget()
  if (!target.ok) {
    console.error(target.message)
    process.exit(1)
  }
  console.log(`Target bucket: ${target.bucket}`)
  console.log(`Endpoint host: ${target.endpointHost}`)
  let stored = 0
  let skipped = 0
  let failed = 0
  let batches = 0
  let remaining = 0
  const failedIds: string[] = []
  for (;;) {
    const result = await runBackfillBatch(today, batch, undefined, {
      onBatchStart: (count) => {
        batches += 1
        console.log(`Batch ${batches}: ${count} rows (${sydneyNow()})`)
      },
      onOutcome: (row) => {
        console.log(`  ${row.id} ${row.outcome} ${row.host}`)
      },
    })
    if (!result.ok) {
      console.error(result.message)
      process.exit(1)
    }
    remaining = result.remaining ?? remaining
    if (!result.processed) break
    stored += result.stored
    skipped += result.skipped
    failed += result.failed
    failedIds.push(...result.failedIds)
    if (result.aborted) {
      console.log(`Batch stopped early: ${result.aborted}. Unstarted rows stay queued; run it again to continue.`)
      break
    }
  }
  console.log(`Backfill finished (${sydneyNow()})`)
  console.log(`Batches: ${batches}`)
  console.log(`Stored: ${stored}`)
  console.log(`Skipped: ${skipped}`)
  console.log(`Failed: ${failed}`)
  console.log(`Still queued: ${remaining}`)
  if (failedIds.length) console.log(`Failed ids: ${failedIds.join(', ')}`)
  console.log('Original image URLs were not changed.')
}

async function main() {
  const args = parseBackfillArgs(process.argv.slice(2))
  if (!process.env.DATABASE_URL) {
    console.error('Set DATABASE_URL. Without --apply this only counts.')
    process.exit(1)
  }
  const today = new Date()
  if (!args.apply) {
    await report(today)
    return
  }
  await apply(today, args.batch)
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {})
  })
