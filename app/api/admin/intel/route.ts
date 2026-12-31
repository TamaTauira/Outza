import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getSessionUser, forbidden } from '@/lib/session'
import { ensureSources, runSource } from '@/lib/intel/ingest'
import { SOURCE_KEYS, type SourceKey } from '@/lib/intel/sources'
import { adminIntelBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'
// Chunked imports stop 60s before this limit so a slow cleanup can still save partial status.
export const maxDuration = 300

export async function GET() {
  const me = await getSessionUser()
  if (me?.role !== 'ADMIN') return forbidden()
  await ensureSources()
  const [sources, jobs] = await Promise.all([
    prisma.intelSource.findMany(),
    prisma.intelIngestJob.findMany({ orderBy: { startedAt: 'desc' }, take: 30 }),
  ])
  return NextResponse.json({ sources, jobs })
}

/** Run one source now: { source: 'abs_region' | ... } */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (me?.role !== 'ADMIN') return forbidden()
  const parsed = parseSchema(adminIntelBody, await req.json().catch(() => ({})))
  const source = parsed.ok ? parsed.data.source : undefined
  if (!source || !SOURCE_KEYS.includes(source as SourceKey)) return NextResponse.json({ error: 'Unknown source' }, { status: 400 })
  await prisma.intelAuditLog.create({ data: { userId: me.id, action: 'run_source', detail: source } }).catch(() => {})
  const r = await runSource(source as SourceKey, 'admin')
  return NextResponse.json(r)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
