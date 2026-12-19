import 'server-only'
import { timingSafeEqual } from 'crypto'

type HeaderSource = { headers: { get(name: string): string | null } }

/** Constant-time secret comparison: length check first, then timingSafeEqual (the lib/ops/read-auth.ts pattern). */
function secretMatches(presented: string | null, secret: string): boolean {
  if (!presented) return false
  const left = Buffer.from(presented)
  const right = Buffer.from(secret)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/** True when the request carries CRON_SECRET as a bearer token or the `x-cron-secret` header. */
export function cronSecretAuthorized(req: HeaderSource): boolean {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret || secret.length < 16) return false
  const bearer = req.headers.get('authorization')
  const bearerToken = bearer?.startsWith('Bearer ') ? bearer.slice('Bearer '.length) : null
  return secretMatches(bearerToken, secret) || secretMatches(req.headers.get('x-cron-secret'), secret)
}

/** Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. Admin sessions and `x-cron-secret` are also accepted. */
export function cronAuthorized(
  req: HeaderSource,
  sessionRole: string | null | undefined,
): boolean {
  return cronSecretAuthorized(req) || sessionRole === 'ADMIN'
}
