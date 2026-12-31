import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import QRCode from 'qrcode'
import { prisma } from '@/lib/db'
import { siteUrl } from '@/lib/site-url'
import { eventPath } from '@/lib/seo'
import { isCancelledStatus, isHiddenFromPublic, isSchoolTreatmentRow, looksLikeStreetAddress, redactCommunityPublic, redactSchoolNames, sectionByKey, stripStreetAddresses, titleHeldBack } from '@/lib/community-shared'
import { boardClockLine } from '@/lib/listing-window'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Printable poster', robots: { index: false, follow: false }, openGraph: { title: 'Printable poster · VibePeep' } }

export default async function CommunityPosterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ev = await prisma.event.findUnique({
    where: { id },
    select: {
      id: true, title: true, description: true, date: true, time: true, endTime: true, suburb: true, city: true,
      venueName: true, venueAddress: true, communityKey: true, locationVisibility: true, approvalState: true,
      deletedAt: true, status: true, duplicateOfId: true, hidden: true, moderationStatus: true, communityFlags: true, latitude: true, longitude: true, isFree: true, price: true, organiserName: true, childrenInImage: true, imageKidSafe: true, imageUrl: true,
    },
  }).catch(() => null)
  if (!ev?.communityKey || ev.deletedAt || ev.approvalState !== 'APPROVED' || ev.duplicateOfId || isHiddenFromPublic(ev) || titleHeldBack(ev.title)) notFound()
  const safe = redactCommunityPublic(ev)
  // Content-school poster (RED 789 M-G): organiser withheld,
  // school name and street text redacted from title/description,
  // venue generalised — the printed sheet is a public surface.
  const school = isSchoolTreatmentRow(ev)
  const cancelled = isCancelledStatus(ev.status)
  // Cancelled poster is generic whole (RED 791 M5): no title,
  // date, place, section or organiser of the pulled listing.
  // School poster reads only the redacted row (safe.title already
  // carries name+street redaction), never raw ev fields.
  // Cancelled poster is generic whole (RED 792 M5, declared
  // visual change): no id in any URL, no QR code, no blank
  // section line, no price line — a plain cancelled sheet.
  if (cancelled) {
    return (
      <main className="mx-auto max-w-xl bg-white px-6 py-8 text-neutral-900 print:max-w-none">
        <p className="text-sm font-semibold uppercase tracking-wide text-neutral-500">VibePeep</p>
        <h1 className="mt-3 font-display text-4xl font-bold leading-tight">Listing no longer available</h1>
        <p className="mt-2 text-lg font-semibold">Cancelled</p>
        <p className="mt-8 text-xs text-neutral-500">Details can change. VibePeep doesn’t sell tickets for this listing.</p>
        <style>{`@media print { a, button { display: none } }`}</style>
      </main>
    )
  }
  const posterTitle = safe.title
  const posterDescription = safe.description
  // Organiser redaction scope (RED 792 M5): a school row's
  // organiser is already withheld by redactCommunityPublic;
  // a non-school organiser ("Academy of Fine Arts") is public
  // copy and is not school-redacted into "the school".
  const posterOrganiser = school || !safe.organiserName ? null : stripStreetAddresses(redactSchoolNames(safe.organiserName))
  const section = sectionByKey(ev.communityKey)
  const url = `${siteUrl()}${school ? `/events/listing-${ev.id}` : eventPath(safe)}`
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
  const when = ev.date.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  const clock = boardClockLine(ev)
  const where = [school ? (ev.suburb || 'Neighbourhood spot') : (safe.venueName && looksLikeStreetAddress(safe.venueName) ? safe.suburb : stripStreetAddresses(safe.venueName ?? '')), safe.suburb, safe.city].filter((part, i, all) => part && all.indexOf(part) === i).join(', ')
  return (
    <main className="mx-auto max-w-xl bg-white px-6 py-8 text-neutral-900 print:max-w-none">
      <p className="text-sm font-semibold uppercase tracking-wide text-neutral-500">VibePeep · {section?.label}</p>
      <h1 className="mt-3 font-display text-4xl font-bold leading-tight">{posterTitle}</h1>
      {(ev.status ?? '').toUpperCase().replace(/[^A-Z]/g, '') === 'POSTPONED' && <p className="mt-2 text-lg font-semibold">Postponed</p>}
      {when && <p className="mt-4 text-lg">{when}{clock ? ` · ${clock}` : ''}</p>}
      {where && <p className="text-lg">{where}</p>}
      <p className="mt-2 text-lg font-semibold">{ev.isFree ? 'Free' : (safe.price || 'See the listing')}</p>
      {posterDescription && <p className="mt-4 text-base leading-relaxed">{posterDescription}</p>}
      {posterOrganiser && <p className="mt-4 text-sm">Run by {posterOrganiser}</p>}
      <div className="mt-8 flex items-end justify-between gap-6">
        <div>
          <p className="text-sm font-semibold">More info</p>
          <p className="break-all text-sm">{url}</p>
        </div>
        <div className="h-36 w-36 shrink-0" dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
      <p className="mt-8 text-xs text-neutral-500">Details can change. Confirm with the organiser before you go. VibePeep doesn’t sell tickets for this listing.</p>
      <style>{`@media print { a, button { display: none } }`}</style>
    </main>
  )
}
