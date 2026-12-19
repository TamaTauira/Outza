import { verifyDigestToken, tokenHash, type DigestAction } from '@/lib/ops/tokens'

export type StoredToken = {
  id: string
  tokenHash: string
  itemId: string
  action: DigestAction
  expiresAt: Date
  usedAt: Date | null
}

export type StoredDigestItem = {
  id: string
  status: string
  summary: string
  payload: Record<string, unknown> | null
  kind?: string
  targetType?: string
  targetId?: string
}

/** Where an applied email decision lands: the Operations queue, with that item marked as decided. */
export function digestDecidedPath(itemId: string): string {
  return `/admin/ops?decided=${encodeURIComponent(itemId)}`
}

export interface DigestStore {
  findToken(hash: string): Promise<StoredToken | null>
  findItem(id: string): Promise<StoredDigestItem | null>
  /** Marks this token used only when it is still unused. False means someone else won. */
  claimToken(id: string, at: Date): Promise<boolean>
  /** Puts a claimed token back if applying the decision failed. */
  releaseToken(id: string): Promise<void>
  markItemTokensUsed(itemId: string, at: Date): Promise<void>
  /**
   * The single claim both decision paths race on: a conditional write that
   * moves the item out of OPEN exactly once. Whoever wins applies the
   * decision; everyone else sees the item as already decided.
   */
  claimItem(id: string, status: 'APPROVED' | 'DECLINED', at: Date): Promise<boolean>
  /** Puts a claimed item back to OPEN if applying the decision failed. */
  releaseItem(id: string): Promise<void>
}

export type ConsumeResult =
  | { status: 'applied'; action: DigestAction; item: StoredDigestItem }
  | { status: 'used' | 'expired' | 'invalid' | 'unconfigured' }

export type VerifyResult =
  | { status: 'ready'; action: DigestAction; item: StoredDigestItem }
  | { status: 'used' | 'expired' | 'invalid' | 'unconfigured' }

/**
 * Verification WITHOUT consumption (F-05): checks the token signature and
 * expiry, the stored-hash match, that the token is still unused and that
 * the item is still OPEN — and claims nothing. A mail scanner or link
 * prefetcher that follows the emailed GET link runs only this, so the
 * token stays fully usable for the owner's real click-through to the
 * confirmation form. Only consumeDigestLink (the POST) claims and applies.
 */
export async function verifyDigestLink(opts: {
  token: string
  now?: number
  store: DigestStore
}): Promise<VerifyResult> {
  const now = opts.now ?? Date.now()
  const checked = verifyDigestToken(opts.token, now)
  if (!checked.ok) return { status: checked.reason }
  const row = await opts.store.findToken(tokenHash(opts.token))
  if (!row || row.itemId !== checked.payload.itemId || row.action !== checked.payload.action) return { status: 'invalid' }
  if (row.usedAt) return { status: 'used' }
  if (row.expiresAt.getTime() < now) return { status: 'expired' }
  const item = await opts.store.findItem(row.itemId)
  if (!item || item.status !== 'OPEN') return { status: 'used' }
  return { status: 'ready', action: checked.payload.action, item }
}

export async function consumeDigestLink(opts: {
  token: string
  now?: number
  store: DigestStore
  apply: (item: StoredDigestItem, action: DigestAction) => Promise<void>
}): Promise<ConsumeResult> {
  const now = opts.now ?? Date.now()
  const verified = await verifyDigestLink({ token: opts.token, now, store: opts.store })
  if (verified.status !== 'ready') return { status: verified.status }
  const { item } = verified
  // verifyDigestLink just read this row; re-reading for the claim keeps the
  // consume path self-contained. The atomic claims below are what make the
  // decision single-use — a token or item claimed since the verify loses.
  const row = await opts.store.findToken(tokenHash(opts.token))
  if (!row) return { status: 'invalid' }
  const won = await opts.store.claimToken(row.id, new Date(now))
  if (!won) return { status: 'used' }
  // Claim the item itself before applying — the same conditional write the
  // admin screen races on — so an email click and an admin click (or the
  // approve and decline links for one item) can never both apply.
  const claimed = await opts.store.claimItem(item.id, verified.action === 'approve' ? 'APPROVED' : 'DECLINED', new Date(now))
  if (!claimed) {
    await opts.store.releaseToken(row.id)
    return { status: 'used' }
  }
  try {
    await opts.apply(item, verified.action)
  } catch (err) {
    await opts.store.releaseItem(item.id)
    await opts.store.releaseToken(row.id)
    throw err
  }
  // Best effort, after the decision has landed: the item is decided either
  // way (a spent item rejects its links), so a failure here must not put
  // the item back to OPEN and invite a second apply.
  await opts.store.markItemTokensUsed(item.id, new Date(now)).catch((err) => {
    console.error('[ops] digest decision applied but tokens could not be spent', item.id, err)
  })
  return { status: 'applied', action: verified.action, item }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] ?? c))
}

/**
 * The confirmation page a GET on a digest link renders (F-05): it states,
 * in plain text, the action and the item it will decide, and applies
 * nothing. Only the form's POST (consumeDigestLink) decides. Mirrors the
 * /api/owner/ideas/approve confirm-then-apply shape.
 */
export function digestConfirmPage(opts: { action: DigestAction; item: StoredDigestItem; token: string }): string {
  const verb = opts.action === 'approve' ? 'Approve' : 'Decline'
  const title = `${verb} this item?`
  const body = `You are about to ${verb.toLowerCase()} this Operations item: ${opts.item.summary} Nothing is decided until you confirm below. You can undo a bot or digest decision for 30 days from Operations.`
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="robots" content="noindex"/><title>${escapeHtml(title)} — VibePeep</title></head>
<body style="margin:0;background:#f6f4ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#161a16;">
<main style="max-width:32rem;margin:0 auto;padding:48px 20px;">
<a href="/" style="display:inline-flex;align-items:center;gap:10px;text-decoration:none;color:inherit;">
<img src="/vibepeep-icon.svg?v=3" alt="" width="40" height="40"/>
<img src="/vibepeep-wordmark.png" alt="VibePeep" width="168" height="36"/>
</a>
<h1 style="font-size:32px;line-height:1.15;letter-spacing:-0.02em;margin:28px 0 8px;">${escapeHtml(title)}</h1>
<p style="font-size:17px;line-height:1.5;color:#5c615c;margin:0;">${escapeHtml(body)}</p>
<form method="post" action="/api/ops/digest" style="margin-top:28px;">
<input type="hidden" name="token" value="${escapeHtml(opts.token)}"/>
<button type="submit" style="font-size:17px;padding:12px 20px;border:0;border-radius:10px;background:#161a16;color:#fff;cursor:pointer;">Confirm — ${verb.toLowerCase()} this item</button>
</form>
<p style="margin-top:28px;"><a href="/admin/ops" style="color:#9a3412;">Open Operations instead</a></p>
</main></body></html>`
}

export function digestResultPage(result: ConsumeResult): string {
  const copy: Record<ConsumeResult['status'], { title: string; body: string }> = {
    applied: {
      title: result.status === 'applied' && result.action === 'decline' ? 'Declined' : 'Approved',
      body: 'That choice is saved. You can undo a bot or digest decision for 30 days from Operations.',
    },
    used: { title: 'Already used', body: 'This link has already been used. Each link works once.' },
    expired: { title: 'Link expired', body: 'This link is older than 14 days. Open Operations to decide there.' },
    invalid: { title: 'Link not valid', body: 'This link does not match a decision we sent.' },
    unconfigured: { title: 'Links are not ready', body: 'The signing secret is not set on the server yet.' },
  }
  const view = copy[result.status]
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${view.title} — VibePeep</title></head>
<body style="margin:0;background:#f6f4ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#161a16;">
<main style="max-width:32rem;margin:0 auto;padding:48px 20px;">
<a href="/" style="display:inline-flex;align-items:center;gap:10px;text-decoration:none;color:inherit;">
<img src="/vibepeep-icon.svg?v=3" alt="" width="40" height="40"/>
<img src="/vibepeep-wordmark.png" alt="VibePeep" width="168" height="36"/>
</a>
<h1 style="font-size:32px;line-height:1.15;letter-spacing:-0.02em;margin:28px 0 8px;">${view.title}</h1>
<p style="font-size:17px;line-height:1.5;color:#5c615c;margin:0;">${view.body}</p>
<p style="margin-top:28px;"><a href="/admin/ops" style="color:#9a3412;">Open Operations</a></p>
</main></body></html>`
}
