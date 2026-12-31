import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { PRO_PLAN, formatAudCents, productName } from '@/lib/tiers'
import { formatInvoiceNumber, invoiceNumberFor, proDiscountLine } from '@/lib/invoice'
import { sponsorshipInvoice } from '@/lib/sponsorship-store'
import { PromoterAppShell } from '@/components/promoter-shell'
import { Logo } from '@/components/logo'
import { businessAbn, sellerName } from '@/lib/site'
import { PrintButton } from './print-button'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Invoice', robots: { index: false }, openGraph: { title: 'Invoice · VibePeep' } }

const fmt = (d: Date) => d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' })

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await auth()
  const me = session?.user
  if (!me?.id) redirect(`/login?as=promoter&next=${encodeURIComponent(`/promoter/invoice/${encodeURIComponent(id)}`)}`)
  const isAdmin = me.role === 'ADMIN'

  const buyer = { name: '', email: '' }
  let lines: { label: string; detail: string; cents: number; listCents?: number | null; discountCents?: number | null }[] = []
  let issued: Date | null = null
  let test = false
  let status = ''

  const promos = await prisma.promotion.findMany({
    where: { OR: [{ orderId: id }, { id }], status: { not: 'PENDING' } },
    include: { event: { select: { title: true } } },
    orderBy: { createdAt: 'asc' },
  })
  if (promos.length) {
    const owner = promos[0].promoterId
    if (owner !== me.id && !isAdmin) notFound()
    const u = await prisma.user.findUnique({ where: { id: owner }, select: { name: true, orgName: true, email: true } })
    buyer.name = u?.orgName || u?.name || ''; buyer.email = u?.email ?? ''
    // An order with standing lines excludes its CANCELLED lines from the
    // invoice lines, the total and the GST figure derived from it; a
    // fully-cancelled order keeps every line, exactly as before.
    const billed = promos.some((p) => p.status !== 'CANCELLED') ? promos.filter((p) => p.status !== 'CANCELLED') : promos
    lines = billed.map((p) => {
      const discount = proDiscountLine(p.tier, p.days, p.amountCents)
      return {
        label: `${productName(p.tier)}${p.days ? ` (${p.days} days)` : ''}`,
        detail: p.event.title,
        cents: p.amountCents,
        listCents: discount && discount.discountCents > 0 ? discount.listCents : null,
        discountCents: discount && discount.discountCents > 0 ? discount.discountCents : null,
      }
    })
    issued = promos[0].createdAt; test = promos.some((p) => p.paymentMode === 'test')
    status = promos.every((p) => p.status === 'CANCELLED') ? 'Cancelled' : 'Paid'
  } else {
    const pass = await prisma.proPass.findUnique({ where: { id }, include: { user: { select: { name: true, orgName: true, email: true } } } })
    if (pass && pass.status !== 'PENDING') {
      if (pass.userId !== me.id && !isAdmin) notFound()
      buyer.name = pass.user.orgName || pass.user.name || ''; buyer.email = pass.user.email ?? ''
      lines = [{ label: PRO_PLAN.name, detail: `${PRO_PLAN.days}-day membership${pass.endsAt ? `, until ${fmt(pass.endsAt)}` : ''}`, cents: pass.amountCents }]
      issued = pass.createdAt; test = pass.paymentMode === 'test'
      status = pass.status === 'CANCELLED' ? 'Cancelled' : 'Paid'
    } else {
      const ad = await prisma.localAd.findUnique({ where: { id }, include: { event: { select: { title: true } }, promoter: { select: { name: true, orgName: true, email: true } } } })
      if (ad && ad.status !== 'PENDING') {
        if (ad.promoterId !== me.id && !isAdmin) notFound()
        buyer.name = ad.promoter.orgName || ad.promoter.name || ''; buyer.email = ad.promoter.email ?? ''
        lines = [{ label: 'Local business recommendation', detail: `${ad.businessName} · ${ad.event.title}`, cents: ad.amountCents }]
        issued = ad.createdAt; test = ad.paymentMode === 'test'
        status = ad.status === 'CANCELLED' ? 'Cancelled' : 'Paid'
      } else {
        const sponsor = await sponsorshipInvoice(id).catch(() => null)
        if (!sponsor) notFound()
        if (sponsor.ownerId !== me.id && !isAdmin) notFound()
        buyer.name = sponsor.buyer.name; buyer.email = sponsor.buyer.email
        lines = sponsor.lines
        issued = sponsor.issued; test = sponsor.test; status = sponsor.status
      }
    }
  }

  const total = lines.reduce((s, l) => s + l.cents, 0)
  const gst = Math.round(total / 11)
  const fromName = sellerName()
  const abn = (businessAbn() ?? '').replace(/\s+/g, '')
  const abnLabel = /^\d{11}$/.test(abn) ? `ABN ${abn.replace(/(\d{2})(\d{3})(\d{3})(\d{3})/, '$1 $2 $3 $4')}` : ''
  const seq = await invoiceNumberFor(id)
  const number = seq != null ? formatInvoiceNumber(seq) : `VIBEPEEP-${(issued ?? new Date()).toISOString().slice(0, 10).replace(/-/g, '')}-${id.slice(-6).toUpperCase()}`

  return (
    <PromoterAppShell>
    <main className="vp-page-top max-w-3xl mx-auto px-4 pb-8 sm:px-6 print:py-0 print:pb-0">
      <div className="flex items-center justify-between gap-3 print:hidden">
        <Link href="/promoter?tab=billing" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="w-4 h-4" /> Back to billing</Link>
        <PrintButton />
      </div>
      <article className="mt-6 rounded-xl bg-white text-neutral-900 shadow-sm border border-neutral-200 p-8 print:shadow-none print:border-0 print:mt-0">
        <header className="flex flex-wrap items-start justify-between gap-6">
          <Logo tone="on-light" />
          <div className="text-right">
            <p className="text-2xl font-bold">Tax invoice</p>
            <p className="text-sm text-neutral-600 mt-1">No. {number}</p>
            <p className="text-sm text-neutral-600">Issued {issued ? fmt(issued) : ''}</p>
            <p className="mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold bg-neutral-100">{test ? (status === 'Cancelled' ? 'Cancelled · no charge' : 'No charge') : status}</p>
          </div>
        </header>
        {test && <p className="mt-6 rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-900">No card was charged for this purchase. This document is for your records only.</p>}
        <section className="mt-8 grid gap-6 text-sm sm:grid-cols-2">
          <div className="min-w-0"><p className="text-xs uppercase tracking-wider text-neutral-500">From</p><p className="font-semibold mt-1">{fromName}</p><p className="text-neutral-600">Event promotion services</p>{abnLabel ? <p className="text-neutral-600">{abnLabel}</p> : null}</div>
          <div className="min-w-0"><p className="text-xs uppercase tracking-wider text-neutral-500">Billed to</p><p className="mt-1 font-semibold break-words">{buyer.name || buyer.email}</p>{buyer.name && buyer.email ? <p className="break-all text-neutral-600">{buyer.email}</p> : null}</div>
        </section>
        <table className="mt-8 w-full text-sm">
          <thead><tr className="text-left text-xs uppercase tracking-wider text-neutral-500 border-b border-neutral-200"><th className="py-2 font-medium">Item</th><th className="py-2 font-medium text-right">Amount (AUD)</th></tr></thead>
          <tbody className="divide-y divide-neutral-100">
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="py-3">
                  <p className="font-medium">{l.label}</p>
                  <p className="text-xs text-neutral-500">{l.detail}</p>
                  {l.listCents != null && l.discountCents ? <p className="text-xs text-neutral-500">List price {formatAudCents(l.listCents)} · Promoter Pro {PRO_PLAN.discountPct}% −{formatAudCents(l.discountCents)}</p> : null}
                </td>
                <td className="py-3 text-right tabular-nums">{formatAudCents(l.cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-4 ml-auto w-full sm:w-72 text-sm space-y-1.5">
          <div className="flex justify-between text-neutral-600"><span>Includes GST (1/11)</span><span className="tabular-nums">{formatAudCents(gst)}</span></div>
          <div className="flex justify-between border-t border-neutral-200 pt-2 text-base font-bold"><span>Total (GST inclusive)</span><span className="tabular-nums">{formatAudCents(total)}</span></div>
        </div>
        <p className="mt-10 text-xs text-neutral-500">Sponsored placements are shown as labelled sponsored content. Placement and reach depend on available inventory; no specific number of impressions or clicks is guaranteed.</p>
      </article>
    </main>
    </PromoterAppShell>
  )
}
