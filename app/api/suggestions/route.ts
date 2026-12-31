import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser } from '@/lib/session'
import { PUBLIC_WINDOW_HOUR_MS, SUGGESTION_LIMIT_PER_HOUR, publicRateLimitResponse, takePublicIpLimit } from '@/lib/public-rate-limit'
import { parseSchema, suggestionsBody } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  // Per-IP limit (Phase 2 Job 4): public by design, but each call writes a
  // Suggestion row and nobody hand-types ten of these an hour
  // (lib/public-rate-limit).
  const limit = await takePublicIpLimit(req, 'suggestions', [{ limit: SUGGESTION_LIMIT_PER_HOUR, windowMs: PUBLIC_WINDOW_HOUR_MS, label: 'hour' }])
  if (!limit.allowed) return publicRateLimitResponse('You’ve sent a lot of suggestions in a short time. Please try again later.', limit.retryAfterSec)
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(suggestionsBody, rawBody)
  if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const b = parsedBody.data
  const message = String(b.message ?? '').trim().slice(0, 4000)
  if (message.length < 5) return NextResponse.json({ error: 'Please write a little more about your idea.' }, { status: 400 })
  const me = await getSessionUser().catch(() => null)
  const role = b.role === 'PROMOTER' ? 'PROMOTER' : 'CONSUMER'
  const name = String(b.name ?? me?.name ?? '').trim().slice(0, 100) || null
  const email = String(b.email ?? me?.email ?? '').trim().slice(0, 200) || null

  // No per-suggestion email: ideas go out in the owner's fortnightly summary (lib/owner-alerts.ts).
  await prisma.suggestion.create({ data: { userId: me?.id ?? null, name, email, role, message } })
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
