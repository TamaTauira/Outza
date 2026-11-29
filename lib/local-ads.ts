import { prisma } from '@/lib/db'
import { LIMITS, MAX_ADS_PER_EVENT, adEndsAt, isLocalAdKind, localAdEventBookable, normaliseAddress, normaliseBlurb, normaliseBusinessName, serialiseLocalAdUrl } from '@/lib/local-ads-shared'

export * from '@/lib/local-ads-shared'

/** A live ad, including a test-mode record that still occupies the promoter's slot. */
export const heldAdWhere = (eventId: string) => ({ eventId, status: 'ACTIVE' as const, endsAt: { gt: new Date() } })
/** Public board. Test invoices stay off the event page. */
export const activeAdWhere = (eventId: string) => ({ ...heldAdWhere(eventId), paymentMode: { not: 'test' as const } })

export function normaliseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const serialised = serialiseLocalAdUrl(raw)
  return serialised ? serialised.slice(0, LIMITS.url) : null
}

/** Checks a purchase request. Returns an error message, or the cleaned fields plus the event. */
export async function validateLocalAd(body: any, promoterId: string) {
  const kind = body?.kind
  const businessName = typeof body?.businessName === 'string' ? normaliseBusinessName(body.businessName) : ''
  const blurb = typeof body?.blurb === 'string' ? normaliseBlurb(body.blurb) : ''
  const address = typeof body?.address === 'string' ? normaliseAddress(body.address) : ''
  const urlSerialised = typeof body?.url === 'string' ? serialiseLocalAdUrl(body.url) : null
  const url = normaliseUrl(body?.url)
  if (!isLocalAdKind(kind)) return { error: 'Choose what kind of business you are promoting' }
  if (businessName.length < 2 || businessName.length > LIMITS.businessName) return { error: `Business name must be 2–${LIMITS.businessName} characters` }
  if (blurb.length < 10 || blurb.length > LIMITS.blurb) return { error: `Description must be 10–${LIMITS.blurb} characters` }
  // Over-limit input is refused, never silently cut: the purchase form
  // counts these same normalised lengths and blocks on the same limits.
  // (normaliseUrl still slices as a backstop for the ad-edit route.)
  if (address.length > LIMITS.address) return { error: `Address must be ${LIMITS.address} characters or fewer` }
  if (urlSerialised !== null && urlSerialised.length > LIMITS.url) return { error: `Website or booking link must be ${LIMITS.url} characters or fewer` }
  if (!url) return { error: 'Enter a valid website or booking link' }
  const event = typeof body?.eventId === 'string'
    ? await prisma.event.findUnique({ where: { id: body.eventId }, select: { id: true, title: true, date: true, endDate: true, status: true, duplicateOfId: true } })
    : null
  if (!event || event.duplicateOfId) return { error: 'Event not found', status: 404 }
  const endsAt = adEndsAt(event)
  if (!localAdEventBookable(event)) return { error: 'This event has finished or isn’t going ahead, so it can’t take recommendations', status: 409 }
  const recentPending = { status: 'PENDING' as const, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } }
  const [count, mine] = await Promise.all([
    prisma.localAd.count({ where: { eventId: event.id, OR: [heldAdWhere(event.id), recentPending] } }),
    prisma.localAd.count({ where: { eventId: event.id, promoterId, OR: [heldAdWhere(event.id), recentPending] } }),
  ])
  if (mine) return { error: 'You already have a recommendation on this event. Edit or cancel it from Local business ads.', status: 409 }
  if (count >= MAX_ADS_PER_EVENT) return { error: 'This event already has a local recommendation. Only one can run at a time.', status: 409 }
  return { data: { kind, businessName, blurb, address: address || null, url }, event, endsAt }
}

/** Marks a paid ad live. Idempotent. */
export async function activateLocalAd(id: string) {
  const ad = await prisma.localAd.findUnique({ where: { id }, include: { event: { select: { date: true, endDate: true } } } })
  if (!ad || ad.status === 'ACTIVE') return false
  await prisma.localAd.update({ where: { id }, data: { status: 'ACTIVE', startsAt: new Date(), endsAt: adEndsAt(ad.event) } })
  return true
}
