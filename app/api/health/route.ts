import { NextResponse } from 'next/server'
import { probeDatabase } from '@/lib/health'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

/**
 * Platform health check: proves the process is up and the database
 * answers. The body is a status word only — no environment values, no
 * connection strings, no error detail.
 */
export async function GET() {
  const healthy = await probeDatabase(() => prisma.$queryRaw`SELECT 1`)
  return NextResponse.json(
    { status: healthy ? 'healthy' : 'unhealthy' },
    { status: healthy ? 200 : 503 },
  )
}
