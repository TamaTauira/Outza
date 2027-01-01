/**
 * Community hub server actions: submit, verify, edit, moderate, count.
 * Mail goes through lib/email.ts. Nothing here invents a From address.
 */
import 'server-only'
import { cache } from 'react'
import { createHash, randomBytes, randomInt } from 'crypto'
import { prisma } from '@/lib/db'
import { sendEmail } from '@/lib/email'
import { isQaAccountEmail } from '@/lib/qa-account'
import { renderTemplate } from '@/lib/email-catalogue'
import { siteUrl } from '@/lib/site-url'
import { cityDef, CITIES } from '@/lib/cities'
import { eventPath, citySlug, cityToday, addDaysKey } from '@/lib/seo'
import { makeSeriesKey } from '@/lib/event-store'
import { mintGuestUploadToken } from '@/lib/guest-upload-token'
import { distinctReporterCount } from '@/lib/email-normalise'
import { manageTokenExpired, mintManageToken } from '@/lib/manage-token'
import {
  COMMUNITY_HOLD_REPORTS, COMMUNITY_SECTIONS, communityCityPath, communityPageIndexable, communityPlacePath, communitySectionPath,
  defaultWindow, filterCommunityListings, filterPublicEventRows, HELD_BACK_TITLE_NOT, isWhenKey, moderationResult, overRateLimit, parseCommunity, removalNoticeDue, sectionByKey, suburbMatches,
  type CommunityInput, type CommunityOccurrence, type CommunityPageKind, NOT_CANCELLED_STATUS_WHERE } from '@/lib/community-shared'

const CODE_MINUTES = 30
export function communityIpHash(req: Request): string {
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown'
  return createHash('sha256').update(`vibepeep-community:${ip}`).digest('hex').slice(0, 32)
}

function pepper(): string {
  return process.env.COMMUNITY_CODE_PEPPER || process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET || 'vibepeep-community'
}

export function hashCommunitySecret(value: string): string {
  return createHash('sha256').update(`${pepper()}:${value}`).digest('hex')
}

async function audit(eventId: string, action: string, detail?: string | null, actorId?: string | null) {
  await prisma.communityAudit.create({
    data: { eventId, action, detail: detail?.slice(0, 2000) ?? null, actorId: actorId ?? null },
  })
}

async function metric(kind: string, bits: { city?: string | null; suburb?: string | null; category?: string | null; path?: string | null }) {
  await prisma.communityMetric.create({
    data: { kind, city: bits.city ?? null, suburb: bits.suburb ?? null, category: bits.category ?? null, path: bits.path ?? null },
  }).catch((err: { message?: string }) => console.error('community metric failed', err?.message))
}

function venueFor(input: CommunityInput): { venueName: string; venueAddress: string | null } {
  const venueName = input.placeName || input.suburb
  const venueAddress = input.locationVisibility === 'PRECISE' ? input.streetAddress : null
  return { venueName, venueAddress }
}

function infoHref(input: Pick<CommunityInput, 'websiteUrl'>, id: string, title: string): string {
  return input.websiteUrl || eventPath({ id, title })
}

async function sendCodeMail(to: string, code: string, token: string, title: string) {
  const link = `${siteUrl()}/local/verify?token=${token}`
  const mail = renderTemplate('P1', { event: title, code, href: link })
  return sendEmail({ to, subject: mail.subject, html: mail.html, text: mail.text, kind: 'transactional' })
}

async function issueCode(eventId: string, email: string, title: string) {
  const code = randomInt(0, 1_000_000).toString().padStart(6, '0')
  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + CODE_MINUTES * 60 * 1000)
  await prisma.communityCode.create({
    data: { email, eventId, codeHash: hashCommunitySecret(code), tokenHash: hashCommunitySecret(token), expiresAt },
  })
  const sent = await sendCodeMail(email, code, token, title)
  return { emailSent: sent.ok, emailError: sent.ok ? null : (sent.disabled ? 'Email sending is turned off on this site.' : 'We couldn’t send the code just now.') }
}

export async function submitCommunity(body: Record<string, unknown>, req: Request, userId?: string | null) {
  const parsed = parseCommunity(body)
  if ('error' in parsed) return { ok: false as const, status: 400, error: parsed.error }
  const input = parsed.input
  const since = new Date(Date.now() - 86_400_000)
  const ipHash = communityIpHash(req)
  const [byEmail, byIp] = await Promise.all([
    prisma.event.count({ where: { contactEmail: input.contactEmail, communityKey: { not: null }, createdAt: { gte: since } } }),
    prisma.event.count({ where: { submitIpHash: ipHash, communityKey: { not: null }, createdAt: { gte: since } } }),
  ])
  if (overRateLimit(byEmail) || overRateLimit(byIp)) {
    return { ok: false as const, status: 429, error: 'That’s enough listings for today. Try again tomorrow.' }
  }
  const { venueName, venueAddress } = venueFor(input)
  const idSeed = randomBytes(8).toString('hex')
  const event = await prisma.event.create({
    data: {
      title: input.title,
      description: input.description,
      date: new Date(`${input.startDate}T00:00:00.000Z`),
      endDate: input.endDate ? new Date(`${input.endDate}T00:00:00.000Z`) : null,
      time: input.startTime,
      endTime: input.endTime,
      venueName,
      venueAddress,
      suburb: input.suburb,
      category: input.boardCategory,
      subTags: input.subTags,
      isFree: input.isFree,
      price: input.isFree ? 'Free' : input.priceNote,
      priceMin: input.isFree ? 0 : null,
      imageUrl: input.imageUrl,
      ticketUrl: input.websiteUrl,
      organiserUrl: input.websiteUrl,
      organiserName: input.organiserName,
      source: 'community',
      sources: ['community'],
      city: input.city,
      dedupeHash: `community-${idSeed}`,
      seriesKey: makeSeriesKey(input.title, venueName, input.city),
      promoterId: userId ?? null,
      status: 'SCHEDULED',
      recurrence: input.recurrence === 'NONE' ? null : input.recurrence,
      communityKey: input.communityKey,
      submissionState: 'PENDING_EMAIL',
      approvalState: 'PENDING',
      locationVisibility: input.locationVisibility,
      contactEmail: input.contactEmail,
      childrenInImage: input.childrenInImage,
      imageKidSafe: input.imageKidSafe,
      communityFlags: parsed.flags,
      submitIpHash: ipHash,
      templateKey: typeof body.preset === 'string' ? body.preset.slice(0, 40) : null,
    },
    select: { id: true, title: true },
  })
  await audit(event.id, 'SUBMIT', parsed.flags.join(',') || null, userId)
  await metric('SUBMIT', { city: input.city, suburb: input.suburb, category: input.communityKey })
  const mail = await issueCode(event.id, input.contactEmail, event.title)
  // A guest's photo rides on this listing: the image route no longer
  // takes anonymous uploads (RT-C26), so a guest creation mints the
  // single-use upload token (lib/guest-upload-token) and the form
  // uploads the held photo against it, attaching it to this event.
  // Signed-in submitters upload with their session and get no token.
  const uploadToken = userId ? null : await mintGuestUploadToken('community', event.id)
  return { ok: true as const, status: 200, eventId: event.id, review: parsed.review, ...mail, ...(uploadToken ? { uploadToken } : {}) }
}

export async function resendCommunityCode(eventId: string) {
  const ev = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, title: true, contactEmail: true, communityKey: true, submissionState: true, deletedAt: true } })
  if (!ev?.communityKey || !ev.contactEmail || ev.deletedAt) return { ok: false as const, status: 404, error: 'Listing not found.' }
  // A confirmed listing may also ask for a fresh code: entering it is
  // the RT-C07 re-issue path for a poster whose manage link has died
  // (acceptVerification mints and emails a fresh one). The same
  // three-a-day cap applies, so this cannot be used to mail-bomb the
  // poster either.
  if (ev.submissionState !== 'PENDING_EMAIL' && ev.submissionState !== 'SUBMITTED') return { ok: false as const, status: 400, error: 'This listing is already confirmed.' }
  const recent = await prisma.communityCode.count({ where: { eventId: ev.id, createdAt: { gte: new Date(Date.now() - 86_400_000) } } })
  if (recent >= 3) return { ok: false as const, status: 429, error: 'That’s enough codes for today. Check your inbox for the latest one.' }
  const mail = await issueCode(ev.id, ev.contactEmail, ev.title)
  return { ok: true as const, status: 200, eventId: ev.id, ...mail }
}

async function acceptVerification(eventId: string) {
  const ev = await prisma.event.findUnique({ where: { id: eventId } })
  if (!ev?.communityKey || !ev.contactEmail || ev.deletedAt) return { ok: false as const, status: 404, error: 'Listing not found.' }
  if (ev.submissionState === 'SUBMITTED') {
    // RT-C07 re-issue path: reaching here means the caller just proved
    // control of the listing's mailbox again (a fresh emailed code or
    // link, consumed by verifyCommunity). If their manage link is gone
    // — expired at the long stop, or rotated away by an action whose
    // response never reached them — this is the recovery: mint a fresh
    // link (the old one dies in the same write), hand it back in this
    // response and email it for the record, so no poster is ever
    // permanently locked out of their own listing.
    const manageToken = mintManageToken()
    await prisma.event.update({ where: { id: ev.id }, data: { manageTokenHash: hashCommunitySecret(manageToken) } })
    await audit(ev.id, 'VERIFY', 'manage link re-issued')
    const managePath = `/local/manage/${manageToken}`
    const mail = renderTemplate(ev.approvalState === 'APPROVED' ? 'P3' : 'P2', {
      event: ev.title,
      href: `${siteUrl()}${eventPath(ev)}`,
      manageHref: `${siteUrl()}${managePath}`,
      posterHref: `${siteUrl()}/local/poster/${ev.id}`,
    })
    await sendEmail({ to: ev.contactEmail, subject: mail.subject, html: mail.html, text: mail.text, kind: 'transactional' }).catch(() => null)
    return { ok: true as const, status: 200, already: true, approvalState: ev.approvalState, path: eventPath(ev), managePath, posterPath: `/local/poster/${ev.id}` }
  }
  const review = (ev.communityFlags ?? []).some((f) => ['SCHOOL', 'SCHOOL_ADDRESS', 'SCHOOL_IMAGE', 'CHILDREN_IMAGE', 'SPAM', 'FAST'].includes(f))
  const approvalState = review ? 'PENDING' : 'APPROVED'
  const manageToken = mintManageToken()
  const ticketUrl = ev.ticketUrl || ev.organiserUrl || eventPath(ev)
  await prisma.event.update({
    where: { id: ev.id },
    data: {
      submissionState: 'SUBMITTED',
      approvalState,
      emailVerifiedAt: new Date(),
      manageTokenHash: hashCommunitySecret(manageToken),
      ticketUrl,
      organiserEditedAt: new Date(),
    },
  })
  await audit(ev.id, 'VERIFY', approvalState)
  if (approvalState === 'APPROVED') {
    await audit(ev.id, 'APPROVE', 'email verified, no higher-risk flags')
    await metric('APPROVED', { city: ev.city, suburb: ev.suburb, category: ev.communityKey })
  }
  const managePath = `/local/manage/${manageToken}`
  const link = `${siteUrl()}${managePath}`
  const page = `${siteUrl()}${eventPath(ev)}`
  const mail = renderTemplate(approvalState === 'APPROVED' ? 'P3' : 'P2', {
    event: ev.title,
    href: page,
    manageHref: link,
    posterHref: `${siteUrl()}/local/poster/${ev.id}`,
  })
  await sendEmail({
    to: ev.contactEmail,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    kind: 'transactional',
  }).catch(() => null)
  return {
    ok: true as const,
    status: 200,
    approvalState,
    path: eventPath(ev),
    managePath,
    posterPath: `/local/poster/${ev.id}`,
    review,
  }
}

export async function verifyCommunity(body: { eventId?: string; code?: string; token?: string }) {
  const token = (body.token ?? '').trim()
  const code = (body.code ?? '').replace(/\s+/g, '')
  const now = new Date()
  if (token) {
    const row = await prisma.communityCode.findUnique({ where: { tokenHash: hashCommunitySecret(token) } })
    if (!row || row.usedAt || row.expiresAt < now) return { ok: false as const, status: 400, error: 'That link has expired. Ask for a fresh code.' }
    await prisma.communityCode.update({ where: { id: row.id }, data: { usedAt: now } })
    return acceptVerification(row.eventId)
  }
  const eventId = (body.eventId ?? '').trim()
  if (!eventId || !/^\d{6}$/.test(code)) return { ok: false as const, status: 400, error: 'Enter the 6-digit code from your email.' }
  const row = await prisma.communityCode.findFirst({ where: { eventId, usedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' } })
  if (!row || row.attempts >= 5) return { ok: false as const, status: 400, error: 'That code has expired. Ask for a fresh one.' }
  if (row.codeHash !== hashCommunitySecret(code)) {
    await prisma.communityCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } })
    return { ok: false as const, status: 400, error: 'That code doesn’t match. Check the email and try again.' }
  }
  await prisma.communityCode.update({ where: { id: row.id }, data: { usedAt: now } })
  return acceptVerification(eventId)
}

const MANAGE_SELECT = {
  id: true, title: true, description: true, date: true, endDate: true, time: true, endTime: true, venueName: true, venueAddress: true,
  suburb: true, city: true, category: true, isFree: true, price: true, imageUrl: true, ticketUrl: true, organiserUrl: true, organiserName: true,
  status: true, recurrence: true, communityKey: true, submissionState: true, approvalState: true, locationVisibility: true, contactEmail: true, emailVerifiedAt: true,
  childrenInImage: true, imageKidSafe: true, deletedAt: true, communityFlags: true, createdAt: true,
} as const

export async function loadManagedListing(token: string) {
  const hash = hashCommunitySecret(token)
  const ev = await prisma.event.findUnique({ where: { manageTokenHash: hash }, select: MANAGE_SELECT })
  if (!ev?.communityKey || ev.deletedAt) return null
  // RT-C07 long stop: an expired manage link reads exactly like a wrong
  // one (the page 404s, the API 404s) — no oracle for which links exist.
  if (manageTokenExpired(token, ev.emailVerifiedAt, ev.createdAt)) return null
  return ev
}

type ManageableListing = NonNullable<Awaited<ReturnType<typeof loadManagedListing>>>

export async function updateManagedListing(token: string, body: Record<string, unknown>) {
  const current = await loadManagedListing(token)
  if (!current) return { ok: false as const, status: 404, error: 'That manage link doesn’t match a listing.' }
  const result = await applyManageAction(current, body)
  if (!result.ok) return result
  // RT-C07 lifecycle, token door only (the signed-in owner's door in
  // updateOwnedListing never touches the link). Removal revokes: the
  // poster ended the listing for good ("post a fresh listing if you
  // need it back"), so the hash is cleared and no restore can revive
  // the link. Every other successful action rotates: the link that was
  // just used stops working, and the fresh token rides the response so
  // the manage page moves onto it without the poster noticing. Loading
  // the page never rotates — an email scanner's prefetch must not be
  // able to kill the real link.
  //
  // Both writes are conditional, so concurrent use cannot clobber a
  // winner or resurrect a dead link: rotation only lands while the
  // stored hash is still the one this caller presented (and the
  // listing is not deleted), and revocation only lands on a row that
  // is still deleted. A caller whose rotation loses the race keeps
  // its action but is handed no token — its link was superseded by
  // the winning action, and the emailed-code re-issue path in
  // acceptVerification is the poster's way back in. Rotation is
  // best-effort: if the write fails the action still stands and the
  // old link keeps working, no worse than before this lifecycle
  // existed.
  if (body.action === 'remove') {
    await prisma.event.updateMany({ where: { id: current.id, deletedAt: { not: null } }, data: { manageTokenHash: null } })
      .catch((err) => console.error('manage token revocation failed', err instanceof Error ? err.message : err))
    return result
  }
  try {
    const next = mintManageToken()
    const rotated = await prisma.event.updateMany({
      where: { id: current.id, manageTokenHash: hashCommunitySecret(token), deletedAt: null },
      data: { manageTokenHash: hashCommunitySecret(next) },
    })
    if (rotated.count !== 1) {
      console.error('manage token rotation superseded for listing', current.id)
      return result
    }
    return { ...result, manageToken: next, managePath: `/local/manage/${next}` }
  } catch (err) {
    console.error('manage token rotation failed', err instanceof Error ? err.message : err)
    return result
  }
}

async function applyManageAction(current: ManageableListing, body: Record<string, unknown>, actorId?: string | null) {
  const action = typeof body.action === 'string' ? body.action : ''
  if (action === 'postpone' || action === 'cancel' || action === 'schedule') {
    const status = action === 'postpone' ? 'POSTPONED' : action === 'cancel' ? 'CANCELLED' : 'SCHEDULED'
    await prisma.event.update({ where: { id: current.id }, data: { status, statusSource: 'community', organiserEditedAt: new Date() } })
    await audit(current.id, action.toUpperCase(), status, actorId)
    const { notifyEventStatusChange } = await import('@/lib/listing-change-mail')
    await notifyEventStatusChange(current.id, current.status, status, { date: current.date, time: current.time }).catch((err) => console.error('[email] listing change', err instanceof Error ? err.message : err))
    return { ok: true as const, status: 200 }
  }
  if (action === 'reschedule') {
    const date = typeof body.startDate === 'string' ? body.startDate : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false as const, status: 400, error: 'Pick the new date.' }
    await prisma.event.update({
      where: { id: current.id },
      data: { date: new Date(`${date}T00:00:00.000Z`), status: 'RESCHEDULED', statusSource: 'community', organiserEditedAt: new Date() },
    })
    await audit(current.id, 'RESCHEDULE', date, actorId)
    const { notifyEventStatusChange } = await import('@/lib/listing-change-mail')
    await notifyEventStatusChange(current.id, current.status, 'RESCHEDULED', { date: current.date, time: current.time }).catch((err) => console.error('[email] listing change', err instanceof Error ? err.message : err))
    return { ok: true as const, status: 200 }
  }
  if (action === 'save-template') {
    await prisma.communityTemplate.create({
      data: {
        ownerEmail: current.contactEmail || 'unknown',
        title: current.title,
        communityKey: current.communityKey || 'garage-sales',
        description: current.description || current.title,
        suburb: current.suburb || '',
        city: current.city,
        startTime: current.time || '09:00',
        endTime: current.endTime,
        recurrence: current.recurrence || 'NONE',
        locationVisibility: current.locationVisibility || 'SUBURB',
        organiserName: current.organiserName,
        websiteUrl: current.organiserUrl,
        isFree: current.isFree,
      },
    })
    await audit(current.id, 'TEMPLATE', current.communityKey, actorId)
    return { ok: true as const, status: 200 }
  }
  if (action === 'remove') {
    // The poster's own removal, on the admin convention (moderationResult
    // 'remove'): approvalState REMOVED plus the deletedAt soft-delete every
    // public query filters on. The row and its audit trail stay; the listing
    // leaves the board, the section pages and its public page at once, and
    // the manage link stops working because loadManagedListing rejects
    // deleted rows. Cancel is the reversible-looking alternative and stays
    // a status change only — removal is the one that takes it off the board.
    const next = moderationResult('remove')
    await prisma.event.update({
      where: { id: current.id },
      data: { approvalState: next.approvalState, deletedAt: new Date(), organiserEditedAt: new Date() },
    })
    await audit(current.id, next.audit, 'removed by the poster', actorId)
    await import('@/lib/public-cache').then((m) => m.invalidateModerationEvents()).catch(() => {}) // poster removal: guide pages must drop it promptly, not at the next warm
    return { ok: true as const, status: 200, removed: true }
  }
  const parsed = parseCommunity({
    ...body,
    contactEmail: current.contactEmail,
    isPublic: true,
    company: '',
    startedAt: Date.now() - 60_000,
  })
  if ('error' in parsed) return { ok: false as const, status: 400, error: parsed.error }
  const input = parsed.input
  const { venueName, venueAddress } = venueFor(input)
  const higher = parsed.flags.some((f) => f === 'CHILDREN_IMAGE' || f === 'SCHOOL_IMAGE' || f === 'SCHOOL_ADDRESS' || f === 'SPAM')
  await prisma.event.update({
    where: { id: current.id },
    data: {
      title: input.title,
      description: input.description,
      date: new Date(`${input.startDate}T00:00:00.000Z`),
      endDate: input.endDate ? new Date(`${input.endDate}T00:00:00.000Z`) : null,
      time: input.startTime,
      endTime: input.endTime,
      venueName,
      venueAddress,
      suburb: input.suburb,
      city: input.city,
      category: input.boardCategory,
      subTags: input.subTags,
      isFree: input.isFree,
      price: input.isFree ? 'Free' : input.priceNote,
      communityKey: input.communityKey,
      locationVisibility: input.locationVisibility,
      recurrence: input.recurrence === 'NONE' ? null : input.recurrence,
      organiserName: input.organiserName,
      organiserUrl: input.websiteUrl,
      ticketUrl: infoHref(input, current.id, input.title),
      imageUrl: input.imageUrl,
      childrenInImage: input.childrenInImage,
      imageKidSafe: input.imageKidSafe,
      communityFlags: parsed.flags,
      organiserEditedAt: new Date(),
      ...(higher && current.approvalState === 'APPROVED' ? { approvalState: 'PENDING' } : {}),
    },
  })
  await audit(current.id, 'EDIT', parsed.flags.join(',') || null, actorId)
  if (higher && current.approvalState === 'APPROVED') await audit(current.id, 'HOLD', 'edit raised a review flag', actorId)
  // An edit that holds a live listing is moderation-class: the
  // guide pages must drop it promptly. A plain edit only
  // changes public fields, so the public bust suffices and the
  // warm-only guide families keep serving until the warm.
  if (higher && current.approvalState === 'APPROVED') {
    await import('@/lib/public-cache').then((m) => m.invalidateModerationEvents()).catch(() => {})
  } else {
    await import('@/lib/public-cache').then((m) => m.invalidatePublicEvents()).catch(() => {})
  }
  return { ok: true as const, status: 200, review: higher }
}

/**
 * The signed-in owner's route into the same manage machinery — the in-product
 * counterpart to the emailed manage link. Ownership is recognised exactly the
 * way the rest of the product recognises it: the listing is attached to the
 * account (promoterId), or the account email matches the listing's contact
 * email AND both emails are proven — the listing's was confirmed for the
 * listing, and the account's own email is verified (auth.ts puts that on the
 * session). The account half matters: a credentials sign-in alone does not
 * prove the mailbox, so without it anyone could register an account under a
 * poster’s email and take over — or remove — an email-only poster’s listing.
 * Anything else (another person's listing, an unconfirmed listing, a removed
 * one) reads as not found, so existence is never leaked.
 */
export async function loadOwnedListing(user: { id: string; email: string; verified?: boolean }, eventId: string) {
  const ev = await prisma.event.findUnique({
    where: { id: eventId },
    select: { ...MANAGE_SELECT, promoterId: true, emailVerifiedAt: true },
  })
  if (!ev?.communityKey || ev.deletedAt) return null
  const email = (user.email ?? '').trim().toLowerCase()
  const attached = ev.promoterId === user.id
  const confirmedEmail = !!user.verified && !!email && !!ev.emailVerifiedAt && (ev.contactEmail ?? '').toLowerCase() === email
  if (!attached && !confirmedEmail) return null
  return ev
}

export async function updateOwnedListing(user: { id: string; email: string; verified?: boolean }, eventId: string, body: Record<string, unknown>) {
  const current = await loadOwnedListing(user, eventId)
  if (!current) return { ok: false as const, status: 404, error: 'Listing not found.' }
  return applyManageAction(current, body, user.id)
}

export async function claimCommunityEvent(eventId: string, user: { id: string; email: string; verified?: boolean }) {
  const ev = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, communityKey: true, contactEmail: true, emailVerifiedAt: true, promoterId: true, deletedAt: true } })
  if (!ev?.communityKey || ev.deletedAt) return { ok: false as const, status: 404, error: 'Listing not found.' }
  if (!ev.emailVerifiedAt) return { ok: false as const, status: 403, error: 'Verify the listing email before claiming it.' }
  if ((ev.contactEmail ?? '').toLowerCase() !== user.email.toLowerCase()) return { ok: false as const, status: 403, error: 'Sign in with the email that confirmed this listing.' }
  // The email match alone is not proof: a credentials sign-in does not prove
  // the mailbox is the account holder's, so the account email must itself be
  // verified before the listing attaches (same bar as loadOwnedListing —
  // attaching here would otherwise hand over the promoterId manage arm).
  if (!user.verified) return { ok: false as const, status: 403, error: 'Verify your account email before claiming this listing.' }
  await prisma.event.update({ where: { id: ev.id }, data: { promoterId: user.id, organiserEditedAt: new Date() } })
  await audit(ev.id, 'CLAIM', null, user.id)
  return { ok: true as const, status: 200 }
}

export async function templatesForEmail(email: string) {
  return prisma.communityTemplate.findMany({
    where: { ownerEmail: email.toLowerCase() },
    orderBy: { updatedAt: 'desc' },
    take: 12,
    select: { id: true, title: true, communityKey: true, description: true, suburb: true, city: true, startTime: true, endTime: true, recurrence: true, locationVisibility: true, organiserName: true, websiteUrl: true, isFree: true },
  })
}

export async function noteCommunityReport(eventId: string) {
  const ev = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, communityKey: true, communityFlags: true, city: true, suburb: true } })
  if (!ev?.communityKey) return
  await audit(ev.id, 'REPORT', null)
  // The hold counts distinct identified reporters, exactly as the
  // Local hold does (lib/local-report): guest address variants
  // (victim@x / victim+1@x / VICTIM@x) are one normalised inbox, and
  // anonymous reports carry no identity to count — so nobody holds a
  // community listing alone by re-typing an address or filing under
  // several reasons. Newest-first cap like the report routes' dedupe
  // reads; the count only has to reach the threshold.
  const open = await prisma.eventReport.findMany({
    where: { eventId: ev.id, status: 'OPEN' },
    select: { userId: true, email: true },
    orderBy: { createdAt: 'desc' },
    take: 5000,
  })
  const reporters = distinctReporterCount(open)
  if (reporters >= COMMUNITY_HOLD_REPORTS) {
    const flags = [...new Set([...(ev.communityFlags ?? []), 'REPORTED'])]
    await prisma.event.update({ where: { id: ev.id }, data: { approvalState: 'PENDING', communityFlags: flags } })
    await audit(ev.id, 'HOLD', `${reporters} distinct identified reporters`)
    await import('@/lib/public-cache').then((m) => m.invalidateModerationEvents()).catch(() => {}) // report-hold: guide pages must drop it promptly
  }
}

export async function moderateCommunity(eventId: string, action: 'approve' | 'reject' | 'remove', actorId: string, note?: string | null) {
  const ev = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, communityKey: true, title: true, city: true, suburb: true, ticketUrl: true, organiserUrl: true, contactEmail: true, approvalState: true, deletedAt: true } })
  if (!ev?.communityKey) return { ok: false as const, status: 404, error: 'Listing not found.' }
  // State before send (M1): capture whether this call is the removal that
  // notifies the poster BEFORE the state write below lands. A repeat
  // removal of an already-removed listing is not due the P5 notice.
  const noticeDue = removalNoticeDue(ev)
  const next = moderationResult(action)
  await prisma.event.update({
    where: { id: ev.id },
    data: {
      approvalState: next.approvalState,
      deletedAt: next.softDelete ? new Date() : null,
      submissionState: 'SUBMITTED',
      ...(action === 'approve' ? { ticketUrl: ev.ticketUrl || ev.organiserUrl || eventPath(ev) } : {}),
    },
  })
  await audit(ev.id, next.audit, note ?? null, actorId)
  // Moderation changes public visibility: drop the shared
  // public cache tag now, not at its revalidate window
  // (RED #788 M5). Reject/remove are moderation-class for the
  // guide pages too (prompt drop, epoch-judged last-good);
  // approve only adds a listing the warm will pick up, so it
  // keeps the public bust and does not degrade the guides.
  if (action === 'approve') {
    await import('@/lib/public-cache').then((m) => m.invalidatePublicEvents()).catch(() => {})
  } else {
    await import('@/lib/public-cache').then((m) => m.invalidateModerationEvents()).catch(() => {})
  }
  if (action === 'approve') await metric('APPROVED', { city: ev.city, suburb: ev.suburb, category: ev.communityKey })
  if (ev.contactEmail && (action === 'approve' || action === 'reject')) {
    const { sendListingLive, sendListingRejected } = await import('@/lib/customer-mail')
    const href = `${siteUrl()}${eventPath(ev)}`
    // A rejected lister needs the manage page, not the unpublished public
    // page: mint a fresh manage token (the stored hash means the original
    // link's plaintext is unrecoverable — the same re-issue pattern as
    // acceptVerification, so the rejection email becomes the live record
    // of the link). If the mint fails, manageHref stays undefined and the
    // P4 CTA falls back to /local with the 'Fix and resubmit' label.
    let manageHref: string | undefined
    if (action === 'reject') {
      try {
        const manageToken = mintManageToken()
        await prisma.event.update({ where: { id: ev.id }, data: { manageTokenHash: hashCommunitySecret(manageToken) } })
        manageHref = `${siteUrl()}/local/manage/${manageToken}`
        await audit(ev.id, 'REJECT', 'manage link re-issued on rejection', actorId)
      } catch (err) {
        console.error('[email] manage link re-issue on reject failed', err instanceof Error ? err.message : err)
      }
    }
    const send = action === 'approve'
      ? sendListingLive(ev.contactEmail, ev.title, href)
      : sendListingRejected(ev.contactEmail, ev.title, note?.trim() || 'it needs a change before it can go up', manageHref)
    await send.catch((err) => console.error('[email] listing decision', err instanceof Error ? err.message : err))
  }
  if (action === 'remove' && noticeDue && ev.contactEmail && !isQaAccountEmail(ev.contactEmail)) {
    // P5 (board email audit P2-7): a moderation removal mails the poster.
    // The noticeDue guard (state read before this call's write) is the
    // claim: only the removal that takes the listing down notifies, so a
    // repeat removal sends nothing. The reason is a mandatory input —
    // the render throws without it (fail closed) rather than
    // substituting sample data, so a removal with no recorded reason
    // sends nothing and logs why. The mail deliberately carries no
    // manage link and no token is minted for it: the manage page
    // rejects deleted listings, so the copy never promises it
    // (Tama's call, 18 Dec 2026).
    const reason = note?.trim()
    if (!reason) {
      console.error('[email] listing removed without a recorded reason; P5 not sent', ev.id)
    } else {
      try {
        const mail = renderTemplate('P5', {
          event: ev.title,
          reason,
        })
        await sendEmail({ to: ev.contactEmail, subject: mail.subject, html: mail.html, text: mail.text, kind: 'transactional' })
      } catch (err) {
        console.error('[email] listing removed notice', err instanceof Error ? err.message : err)
      }
    }
  }
  return { ok: true as const, status: 200, approvalState: next.approvalState, kept: true }
}

const PUBLIC_SELECT = {
  id: true, title: true, description: true, date: true, endDate: true, time: true, endTime: true,
  venueName: true, venueAddress: true, suburb: true, city: true, category: true, isFree: true, price: true, priceMin: true, priceMax: true,
  imageUrl: true, ticketUrl: true, organiserUrl: true, organiserName: true, status: true, recurrence: true,
  communityKey: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true,
  deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, duplicateOfId: true,
} as const

function ymd(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null
}

export const loadCommunityPage = cache((key: string) => communityOccurrences(JSON.parse(key) as Parameters<typeof communityOccurrences>[0]))

export async function communityOccurrences(opts: {
  section: string
  city?: string | null
  suburb?: string | null
  from?: string | null
  to?: string | null
  free?: boolean
  when?: string | null
}) {
  const section = sectionByKey(opts.section)
  if (!section) return null
  const city = opts.city ? CITIES.find((c) => c.name === opts.city || citySlug(c) === opts.city) ?? null : null
  if (opts.city && !city) return null
  const zone = city ?? cityDef('Sydney')
  const window = defaultWindow(zone)
  const from = opts.from && /^\d{4}-\d{2}-\d{2}$/.test(opts.from) ? opts.from : window.from
  const to = opts.to && /^\d{4}-\d{2}-\d{2}$/.test(opts.to) ? opts.to : window.to
  const when = opts.when && isWhenKey(opts.when) ? opts.when : null
  const rows = await prisma.event.findMany({
    where: {
      communityKey: section.key,
      approvalState: 'APPROVED',
      deletedAt: null,
      duplicateOfId: null,
      hidden: false,
      AND: [NOT_CANCELLED_STATUS_WHERE],
      OR: [{ moderationStatus: null }, { moderationStatus: { notIn: ['review', 'hidden'] } }],
      ...HELD_BACK_TITLE_NOT,
      ...(city ? { city: city.name } : {}),
    },
    select: PUBLIC_SELECT,
    orderBy: { date: 'asc' },
    take: 400,
  })
  const shaped = filterPublicEventRows(rows).map((row) => ({
    id: row.id,
    communityKey: row.communityKey || section.key,
    city: row.city,
    suburb: row.suburb,
    date: ymd(row.date) || '',
    endDate: ymd(row.endDate),
    recurrence: row.recurrence,
    time: row.time,
    isFree: row.isFree,
    status: row.status,
    title: row.title,
    description: row.description,
    venueName: row.venueName,
    venueAddress: row.venueAddress,
    endTime: row.endTime,
    category: row.category,
    price: row.price,
    priceMin: row.priceMin,
    priceMax: row.priceMax,
    imageUrl: row.imageUrl,
    ticketUrl: row.ticketUrl,
    organiserUrl: row.organiserUrl,
    organiserName: row.organiserName,
    locationVisibility: row.locationVisibility,
    childrenInImage: row.childrenInImage,
    imageKidSafe: row.imageKidSafe,
    communityFlags: row.communityFlags,
  }))
  const matched = filterCommunityListings(shaped, { section: section.key, city: city?.name, suburb: opts.suburb, from, to, free: opts.free, when }, zone)
  const ids = new Set(matched.map((row) => row.id))
  return { section, city, from, to, when, rows: matched, listingCount: ids.size }
}

export async function recordCommunityEntrance(path: string, meta: { section?: string | null; city?: string | null; suburb?: string | null }, referer: string | null, host: string | null, userAgent: string | null) {
  if (/bot|crawl|spider|slurp|preview/i.test(userAgent ?? '')) return
  let organic = !referer
  if (referer) {
    try { organic = new URL(referer).host !== (host ?? '') } catch { organic = false }
  }
  if (!organic) return
  await metric('ORGANIC', { path, category: meta.section, city: meta.city, suburb: meta.suburb })
}

export async function communityAdminSnapshot() {
  const since = new Date(Date.now() - 30 * 86_400_000)
  const [grouped, submitted, approved, organic, queue] = await Promise.all([
    prisma.event.groupBy({
      by: ['city', 'suburb', 'communityKey'],
      where: { communityKey: { not: null }, approvalState: 'APPROVED', deletedAt: null },
      _count: { _all: true },
    }),
    prisma.event.count({ where: { communityKey: { not: null }, submissionState: 'SUBMITTED' } }),
    prisma.event.count({ where: { communityKey: { not: null }, approvalState: 'APPROVED', deletedAt: null } }),
    prisma.communityMetric.count({ where: { kind: 'ORGANIC', createdAt: { gte: since } } }),
    prisma.event.findMany({
      where: {
        communityKey: { not: null },
        deletedAt: null,
        OR: [{ approvalState: 'PENDING' }, { reports: { some: { status: 'OPEN' } } }],
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true, title: true, suburb: true, city: true, communityKey: true, approvalState: true, submissionState: true,
        communityFlags: true, status: true, createdAt: true, contactEmail: true, venueAddress: true, childrenInImage: true,
        communityAudits: { orderBy: { createdAt: 'desc' }, take: 8, select: { id: true, action: true, detail: true, createdAt: true } },
        _count: { select: { reports: true } },
      },
    }),
  ])
  return {
    perSuburb: grouped.map((row) => ({ city: row.city, suburb: row.suburb, category: row.communityKey, count: row._count._all })),
    submitted,
    approved,
    approvedRate: submitted ? approved / submitted : null,
    organic30d: organic,
    queue,
  }
}

export async function communitySitemapPaths(): Promise<string[]> {
  const rows = await prisma.event.findMany({
    where: { communityKey: { not: null }, approvalState: 'APPROVED', deletedAt: null, duplicateOfId: null, hidden: false, AND: [NOT_CANCELLED_STATUS_WHERE], OR: [{ moderationStatus: null }, { moderationStatus: { notIn: ['review', 'hidden'] } }], ...HELD_BACK_TITLE_NOT },
    select: { id: true, title: true, communityKey: true, city: true, suburb: true, date: true, endDate: true, recurrence: true, time: true, isFree: true, status: true, duplicateOfId: true },
    take: 2000,
  })
  const paths = new Set<string>()
  for (const section of COMMUNITY_SECTIONS) {
    const mine = filterPublicEventRows(rows).filter((row) => row.communityKey === section.key)
    const asOcc: CommunityOccurrence[] = mine.map((row) => ({
      id: row.id, communityKey: row.communityKey || section.key, city: row.city, suburb: row.suburb,
      date: row.date.toISOString().slice(0, 10), endDate: row.endDate ? row.endDate.toISOString().slice(0, 10) : null,
      recurrence: row.recurrence, time: row.time, isFree: row.isFree, status: row.status,
    }))
    if (communityPageIndexable(new Set(asOcc.map((r) => r.id)).size, 'section')) paths.add(communitySectionPath(section.key))
    for (const city of CITIES) {
      const window = defaultWindow(city)
      const cityRows = filterCommunityListings(asOcc, { section: section.key, city: city.name, from: window.from, to: window.to }, city)
      const cityCount = new Set(cityRows.map((r) => r.id)).size
      if (communityPageIndexable(cityCount, 'city')) paths.add(communityCityPath(section.key, city.name))
      const suburbs = [...new Set(cityRows.map((r) => r.suburb).filter((s): s is string => !!s))]
      for (const suburb of suburbs) {
        const n = new Set(cityRows.filter((r) => suburbMatches(r.suburb, suburb)).map((r) => r.id)).size
        if (communityPageIndexable(n, 'suburb')) paths.add(communityPlacePath(section.key, city.name, suburb))
      }
    }
  }
  return [...paths]
}

export function pageKindFor(opts: { city?: string | null; suburb?: string | null; when?: string | null; date?: string | null }): CommunityPageKind {
  if (opts.when || opts.date) return 'date'
  if (opts.suburb) return 'suburb'
  if (opts.city) return 'city'
  return 'section'
}

export { cityToday, addDaysKey }
