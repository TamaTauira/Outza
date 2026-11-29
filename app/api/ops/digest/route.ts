import { consumeDigestLink, digestDecidedPath, digestResultPage } from '@/lib/ops/digest-link'
import { applyDigestDecision } from '@/lib/ops/decide-item'
import { prismaDigestStore } from '@/lib/ops/digest-store'
import { ensureOpsTables } from '@/lib/ops/ensure'
import { getSessionUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

function text(result: Parameters<typeof digestResultPage>[0], status = 200) {
  return new Response(digestResultPage(result), { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

/**
 * One-click approve or decline from the weekly email. Each link works once.
 * An applied decision lands on the Operations queue with the item marked as
 * decided, so the owner keeps working there instead of returning to the
 * email. Signed out, the same destination rides through the login page.
 */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token') ?? ''
  if (!token) return text({ status: 'invalid' }, 400)
  try {
    await ensureOpsTables()
  } catch {
    return text({ status: 'invalid' }, 500)
  }
  const result = await consumeDigestLink({
    token,
    store: prismaDigestStore(),
    apply: (item, action) => applyDigestDecision(item, action, 'owner-digest'),
  })
  if (result.status === 'applied') {
    const decided = digestDecidedPath(result.item.id)
    const me = await getSessionUser().catch(() => null)
    const target = me ? decided : `/login?next=${encodeURIComponent(decided)}`
    return Response.redirect(new URL(target, req.url), 302)
  }
  const status = result.status === 'used' ? 409 : 400
  return text(result, status)
}
