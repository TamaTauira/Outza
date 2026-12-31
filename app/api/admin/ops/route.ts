import { NextResponse } from 'next/server'
import { getSessionUser, unauthorized, forbidden } from '@/lib/session'
import { loadOpsPage } from '@/lib/ops/admin-data'
import { saveRuleConfig, undoDecision } from '@/lib/ops/decide'
import { decideDigestItemInAdmin } from '@/lib/ops/decide-item'
import { RULE_KEYS, type Thresholds } from '@/lib/ops/types'
import { adminOpsBody, adminOpsQuery, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

async function admin() {
  const me = await getSessionUser()
  if (!me) return { error: unauthorized() }
  if (me.role !== 'ADMIN') return { error: forbidden() }
  return { me }
}

export async function GET(req: Request) {
  const a = await admin()
  if (a.error) return a.error
  const parsed = parseSchema(adminOpsQuery, { decided: new URL(req.url).searchParams.get('decided') ?? undefined })
  return NextResponse.json(await loadOpsPage(new Date(), parsed.ok ? (parsed.data.decided ?? null) : null))
}

export async function POST(req: Request) {
  const a = await admin()
  if (a.error) return a.error
  const parsed = parseSchema(adminOpsBody, await req.json().catch(() => ({})))
  if (!parsed.ok) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const body = parsed.data
  if (body.action === 'decide' && typeof body.id === 'string' && (body.decision === 'approve' || body.decision === 'decline')) {
    try {
      const result = await decideDigestItemInAdmin(body.id, body.decision, `admin:${a.me.id}`)
      if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 409 })
      return NextResponse.json({ ok: true, page: await loadOpsPage(new Date(), body.id) })
    } catch {
      return NextResponse.json({ error: 'Could not save that decision. Reload and check whether it went through before trying again.' }, { status: 500 })
    }
  }
  if (body.action === 'undo' && typeof body.id === 'string') {
    const result = await undoDecision(body.id, `admin:${a.me.id}`)
    if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 400 })
    return NextResponse.json({ ok: true, page: await loadOpsPage() })
  }
  if (body.action === 'settings') {
    const key = typeof body.key === 'string' ? body.key : ''
    if (key === 'thresholds' && body.thresholds && typeof body.thresholds === 'object') {
      // Schema-picked thresholds: only the four known keys, finite numbers.
      const thresholds = Object.fromEntries(
        Object.entries(body.thresholds).filter(([, v]) => typeof v === 'number'),
      ) as Partial<Thresholds>
      await saveRuleConfig({ key: 'thresholds', thresholds })
    } else if ((RULE_KEYS as readonly string[]).includes(key) && typeof body.enabled === 'boolean') {
      await saveRuleConfig({ key, enabled: body.enabled })
    } else {
      return NextResponse.json({ error: 'Choose a rule or a threshold.' }, { status: 400 })
    }
    return NextResponse.json({ ok: true, page: await loadOpsPage() })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
