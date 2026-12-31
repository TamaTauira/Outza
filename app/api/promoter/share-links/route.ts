import { randomBytes } from 'crypto'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { missingRelation } from '@/lib/engagement-store'
import { getSessionUser, unauthorized, forbidden, isPromoter } from '@/lib/session'
import { ageDeclarationGate } from '@/lib/account-flow'
import { siteUrl } from '@/lib/site-url'
import { EVENT_DOOR_SELECT, publicEventDoorPath } from '@/lib/event-door-judge'
import { shareLinkMintBlock } from '@/lib/share-link-mint'

export const dynamic = 'force-dynamic'

const CHANNELS = new Set(['instagram', 'tiktok', 'facebook', 'stories', 'other', 'link'])

function code(): string {
  return randomBytes(6).toString('base64url').replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase()
}

export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const body = await req.json().catch(() => ({})) as { eventId?: unknown; label?: unknown; channel?: unknown }
  const eventId = typeof body.eventId === 'string' ? body.eventId : ''
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 40) : ''
  const channel = typeof body.channel === 'string' && CHANNELS.has(body.channel) ? body.channel : 'link'
  if (!eventId || label.length < 2) return NextResponse.json({ error: 'Name the link and pick an event.' }, { status: 400 })
  const event = await prisma.event.findFirst({ where: { id: eventId, promoterId: me.id }, select: { ...EVENT_DOOR_SELECT, promoterId: true } })
  if (!event) return NextResponse.json({ error: 'That event is not on your dashboard.' }, { status: 404 })
  // A link minted for a non-public listing lands on the home
  // page (resolution discloses nothing for held/hidden/in-review
  // rows), so refuse at mint with the reason instead of issuing
  // a broken artefact. Duplicates defer to the async door check:
  // the canonical target must itself be public.
  const mintBlock = shareLinkMintBlock(event)
  if (mintBlock) return NextResponse.json({ error: mintBlock }, { status: 400 })
  if (event.duplicateOfId && !(await publicEventDoorPath(event))) {
    return NextResponse.json({ error: 'That listing is not public yet, so a tracked link would land on the home page. Publish it (or wait for its review to finish), then mint the link.' }, { status: 400 })
  }
  let existing = 0
  try {
    existing = await prisma.shareLink.count({ where: { promoterId: me.id } })
  } catch (err) {
    if (missingRelation(err)) return NextResponse.json({ error: 'Tracked links are not switched on yet.' }, { status: 503 })
    throw err
  }
  if (existing >= 30) return NextResponse.json({ error: 'That’s 30 links. Retire one before adding another.' }, { status: 400 })
  let made: { code: string } | null = null
  for (let attempt = 0; attempt < 4 && !made; attempt++) {
    const next = code()
    if (next.length < 6) continue
    try {
      made = await prisma.shareLink.create({ data: { code: next, eventId, promoterId: me.id, label, channel }, select: { code: true } })
    } catch (err) {
      const prismaCode = (err as { code?: string }).code
      if (prismaCode !== 'P2002') throw err
    }
  }
  if (!made) return NextResponse.json({ error: 'Could not mint that link. Try again.' }, { status: 500 })
  return NextResponse.json({ ok: true, url: `${siteUrl()}/s/${made.code}`, code: made.code })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
