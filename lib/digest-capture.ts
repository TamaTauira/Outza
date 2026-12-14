import { emailBodyCell, emailButton, emailDocument, emailEscape, emailMetaLine, emailPlainFooter } from '@/lib/email-brand'
import { siteUrl } from '@/lib/email'
import { sign, verify } from '@/lib/newsletter/links'
import { CITY_NAMES, DEFAULT_CITY } from '@/lib/cities'

/**
 * Signed-out digest capture (B3, R-02): double opt-in with no new tables.
 *
 * The capture form asks the subscribe endpoint to email a signed
 * confirmation link. The link carries the address, the city, the birth
 * year the person declared at the form (Children's Code P0, P0-PLAN
 * §1.3 — the funnel asks, like every other door) and an expiry,
 * HMAC-signed with the same machinery as the unsubscribe links
 * (lib/newsletter/links). Nothing is stored and nobody is subscribed until
 * the person taps the link in their own inbox: if the address already has
 * an account, confirming switches its digest on and — when the account
 * has no year of its own yet — stores the declared year on the account,
 * so the digest's child-grade treatment has something to key off; if not,
 * the link hands over to sign-up with the address carried over — the
 * digest box there starts unticked, so enrolment still takes the
 * person's own tick.
 */

const PURPOSE = 'digest-confirm'
export const DIGEST_CONFIRM_TTL_MS = 7 * 86400e3

export function captureCity(raw: unknown): string {
  return typeof raw === 'string' && CITY_NAMES.includes(raw) ? raw : DEFAULT_CITY
}

export function digestConfirmParams(email: string, city: string, birthYear: number, now: Date = new Date()) {
  const x = String(Math.floor((now.getTime() + DIGEST_CONFIRM_TTL_MS) / 1000))
  const y = String(birthYear)
  return { e: email, c: city, x, y, k: sign(email, city, x, y, PURPOSE) }
}

export function digestConfirmUrl(email: string, city: string, birthYear: number, now: Date = new Date()): string {
  const p = digestConfirmParams(email, city, birthYear, now)
  const q = new URLSearchParams({ e: p.e, c: p.c, x: p.x, y: p.y, k: p.k })
  return `${siteUrl()}/digest/confirm?${q.toString()}`
}

/** Returns the confirmed address + city + declared year, or null for a tampered or expired link. */
export function verifyDigestConfirm(
  p: { e?: unknown; c?: unknown; x?: unknown; y?: unknown; k?: unknown },
  now: Date = new Date(),
): { email: string; city: string; birthYear: number } | null {
  const email = typeof p.e === 'string' ? p.e.trim().toLowerCase() : ''
  const city = typeof p.c === 'string' ? p.c : ''
  const x = typeof p.x === 'string' ? p.x : ''
  const y = typeof p.y === 'string' ? p.y : ''
  const k = typeof p.k === 'string' ? p.k : ''
  if (!email || !CITY_NAMES.includes(city) || !/^\d+$/.test(x) || !/^\d{4}$/.test(y)) return null
  if (Number(x) * 1000 < now.getTime()) return null
  if (!verify(k, email, city, x, y, PURPOSE)) return null
  return { email, city, birthYear: Number(y) }
}

export function composeDigestConfirmEmail(input: { email: string; city: string; confirmUrl: string }) {
  const subject = 'Confirm your VibePeep digest'
  const heading = 'One tap and you’re in.'
  const body = `You asked for ${input.city}’s weekend digest — the best gigs, markets and free things, every Thursday. Confirm and it’s on its way.`
  const small = 'Didn’t ask for this? Ignore this email and nothing happens.'
  const rows = [
    emailBodyCell(
      `<p style="margin:0 0 12px;font-size:20px;line-height:1.35;font-weight:700;">${emailEscape(heading)}</p>` +
      `<p class="tx" style="margin:0;font-size:16px;line-height:1.5;">${emailEscape(body)}</p>`,
    ),
    emailBodyCell(emailButton(input.confirmUrl, 'Confirm my digest')),
    emailBodyCell(`<p class="tx" style="margin:0;font-size:14px;line-height:1.5;">${emailEscape(small)}</p>`),
  ].join('')
  const html = emailDocument({
    title: subject,
    preheader: `${input.city}’s weekend, every Thursday — confirm to start yours.`,
    rows,
    banner: 'newsletter',
    bannerCity: input.city,
    meta: emailMetaLine(input.city, 'Every Thursday'),
    homeHref: siteUrl(),
  })
  const text = [
    heading,
    '',
    body,
    '',
    `Confirm my digest: ${input.confirmUrl}`,
    '',
    small,
    '',
    emailPlainFooter(siteUrl()),
  ].join('\n')
  return { subject, html, text }
}
