import { NextResponse } from 'next/server'
import { getSessionUser, unauthorized } from '@/lib/session'
import { missingTable } from '@/lib/sponsorship-store'
import { outstandingFor, recordAcceptance } from '@/lib/terms-accept'
import { LEGAL_ACCEPT_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const CONTEXTS = new Set(['login', 'signup', 'checkout'])

export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const capped = await readJsonBodyCapped(req, LEGAL_ACCEPT_BODY_MAX_BYTES)
  if (!capped.ok && !capped.empty) {
    // An unreadable body records nothing: acceptance is a legal
    // act, and an oversized/malformed request must not be recorded
    // as one under a defaulted context.
    return NextResponse.json(
      { error: capped.tooLarge ? 'That request is too large.' : 'Invalid request.' },
      { status: capped.tooLarge ? 413 : 400 },
    )
  }
  const body = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as { context?: unknown }
  const context = CONTEXTS.has(body.context as string) ? (body.context as string) : 'login'
  try {
    const missing = await outstandingFor(me.id, me.role)
    await recordAcceptance(me.id, missing, context)
    return NextResponse.json({ ok: true, accepted: missing })
  } catch (error) {
    if (missingTable(error)) {
      return NextResponse.json({ error: 'Terms acceptance cannot be stored until the update is applied.' }, { status: 503 })
    }
    throw error
  }
}
