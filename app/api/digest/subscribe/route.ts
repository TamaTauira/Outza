import { NextResponse } from 'next/server'
import { emailSendingEnabled, sendEmail } from '@/lib/email'
import { recordMailDelivery } from '@/lib/mail-log'
import { isQaAccountEmail } from '@/lib/qa-account'
import { captureCity, composeDigestConfirmEmail, digestConfirmUrl } from '@/lib/digest-capture'

export const dynamic = 'force-dynamic'

/**
 * Signed-out digest capture (B3, R-02). Sends one double-opt-in
 * confirmation email; nothing is subscribed until the link in that email
 * is deliberately confirmed (see /api/digest/confirm). The response
 * never reveals whether the address already has an account. One
 * deliberate exception: a suppressed address (it bounced, or complained)
 * gets an honest error instead of a "check your inbox" that could never
 * arrive — suppression history is the one fact this route states.
 *
 * Best-effort abuse brake: one confirmation per address + city per 10
 * minutes per warm instance (the platform runs many instances, so this
 * slows a flood rather than stopping one). The accepted ceiling that
 * implies: at most nine sends per address per 10 minutes per instance
 * (one per city on the list). The email itself is a fixed template —
 * the only caller-chosen content is a city from the nine-city list.
 * Keying the brake by city means correcting a wrong city always sends
 * a fresh, correct link.
 */
const COOLDOWN_MS = 10 * 60 * 1000
const recent = new Map<string, number>()

function cooledDown(key: string): boolean {
  const now = Date.now()
  if (recent.size > 500) {
    for (const [k, t] of recent) if (now - t >= COOLDOWN_MS) recent.delete(k)
  }
  return now - (recent.get(key) ?? 0) < COOLDOWN_MS
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}))
  const email = String(body.email ?? '').trim().toLowerCase()
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    return NextResponse.json({ error: 'Enter a valid email' }, { status: 400 })
  }
  const city = captureCity(body.city)
  if (!emailSendingEnabled()) {
    return NextResponse.json({ error: 'Email is having a moment — try again soon.' }, { status: 503 })
  }
  // QA addresses are never emailed (house rule). The capture still reports
  // success, exactly as sign-up reports an unsent verification for them.
  if (isQaAccountEmail(email)) return NextResponse.json({ ok: true })
  const key = `${email}|${city}`
  if (cooledDown(key)) return NextResponse.json({ ok: true })
  recent.set(key, Date.now())

  const mail = composeDigestConfirmEmail({ email, city, confirmUrl: digestConfirmUrl(email, city) })
  const res = await sendEmail({
    to: email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    kind: 'transactional',
  })
  if (!res.ok) {
    if (res.error?.includes('suppressed')) {
      // The cooldown key stays, so the suppression answer is as
      // throttled as every other path (one bit per 10 minutes).
      return NextResponse.json({ error: 'We can’t email that address — it bounced, or asked us to stop.' }, { status: 400 })
    }
    recent.delete(key)
    if (res.disabled) {
      return NextResponse.json({ error: 'Email is having a moment — try again soon.' }, { status: 503 })
    }
    return NextResponse.json({ error: 'That didn’t go through. Give it another go.' }, { status: 502 })
  }
  await recordMailDelivery({ kind: 'digest-confirm', status: 'sent' })
  return NextResponse.json({ ok: true })
}
