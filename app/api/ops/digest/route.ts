import { consumeDigestLink, digestConfirmPage, digestDecidedPath, digestResultPage, verifyDigestLink } from '@/lib/ops/digest-link'
import { applyDigestDecision } from '@/lib/ops/decide-item'
import { prismaDigestStore } from '@/lib/ops/digest-store'
import { ensureOpsTables } from '@/lib/ops/ensure'
import { getSessionUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

function text(result: Parameters<typeof digestResultPage>[0], status = 200) {
  return new Response(digestResultPage(result), { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

function html(body: string, status = 200) {
  // The confirmation page carries the single-use token in its form, so its
  // response is no-store (verification finding N-3 follow-up).
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex', 'cache-control': 'no-store' } })
}

/**
 * Confirm-then-apply for the weekly email's approve/decline links (F-05).
 *
 * GET only VERIFIES the token (signature, expiry, stored-hash match,
 * still unused, item still OPEN) and renders a confirmation page naming
 * the action and the item. It consumes nothing and applies nothing, so a
 * mail scanner or link prefetcher following the link cannot decide the
 * item — and cannot burn the token either.
 *
 * POST performs the decision: the same single-use consume path as before
 * (atomic claim on the token and a conditional OPEN → decided claim on
 * the item). The token is read from the confirmation form's body; a
 * ?token= query value is also accepted on POST, because the POST itself
 * is the deliberate apply step and the single-use claims are unchanged.
 * An applied decision lands on the Operations queue with the item marked
 * as decided; signed out, the same destination rides through login.
 */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token') ?? ''
  if (!token) return text({ status: 'invalid' }, 400)
  try {
    await ensureOpsTables()
  } catch {
    return text({ status: 'invalid' }, 500)
  }
  const verified = await verifyDigestLink({ token, store: prismaDigestStore() })
  if (verified.status === 'ready') {
    return html(digestConfirmPage({ action: verified.action, item: verified.item, token }))
  }
  const status = verified.status === 'used' ? 409 : 400
  return text(verified, status)
}

export async function POST(req: Request) {
  const form = await req.formData().catch(() => null)
  const fromForm = form ? String(form.get('token') ?? '') : ''
  const token = fromForm || new URL(req.url).searchParams.get('token') || ''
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

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
