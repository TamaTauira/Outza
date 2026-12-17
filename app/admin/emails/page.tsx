import Link from 'next/link'
import { prisma } from '@/lib/db'
import { catalogueSpecs, renderTemplate, type TemplateId } from '@/lib/email-catalogue'
import { configuredTestInbox } from '@/lib/email-test-inbox'
import { SendTest } from './send-test'
import { AdminEmpty, AdminHeader, AdminSection, AdminTableShell, adminRow, adminTd, adminTh } from '@/components/admin/admin-ui'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Emails', robots: { index: false, follow: false }, openGraph: { title: 'Emails · VibePeep' } }

function when(value: Date) {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(value)
}

export default async function AdminEmailsPage({ searchParams }: { searchParams: Promise<{ id?: string; width?: string }> }) {
  const params = await searchParams
  const specs = catalogueSpecs().map(({ subjectOf: _s, paragraphsOf: _p, ctaOf: _c, bulletsOf: _b, composer: _o, ...entry }) => entry)
  const selected = specs.find((row) => row.id === params.id) ?? specs.find((row) => row.id === 'C2') ?? specs[0]
  const width = params.width === '375' ? 375 : 600
  const mail = renderTemplate(selected.id as TemplateId, undefined, { preview: true })
  const inbox = configuredTestInbox()
  let messages: { id: string; topic: string; email: string; status: string; category: string | null; urgency: string | null; createdAt: Date }[] = []
  try {
    messages = await prisma.contactMessage.findMany({
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, topic: true, email: true, status: true, category: true, urgency: true, createdAt: true },
    })
  } catch {
    messages = []
  }

  return (
    <main className="vp-page-top pb-10">
      <AdminHeader title="Emails" lede="Every customer template, with the shared header. Test sends go only to the configured test inbox. From stays the shared Resend sender until a domain is verified." />
      <div className="mt-8 grid gap-8 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <nav aria-label="Email templates" className="flex flex-col gap-1">
          {specs.map((row) => (
            <Link key={row.id} href={`/admin/emails?id=${row.id}&width=${width}`} className={`rounded-lg px-3 py-2 text-sm ${row.id === selected.id ? 'bg-foreground text-background' : 'hover:bg-muted'}`}>
              <span className="font-semibold">{row.id}</span> {row.name}
              <span className="mt-0.5 block text-xs opacity-70">{row.priority} · {row.wired ? 'wired' : 'preview only'}{row.blocked ? ' · BLOCKED — do not wire' : ''}</span>
            </Link>
          ))}
        </nav>
        <section>
          <h2 className="font-display text-xl font-bold">{selected.id} · {selected.name}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{mail.subject}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Banner: {selected.banner}.png{selected.needsNewBanner ? ' — needs a new banner' : ''} · {selected.kind}
          </p>
          {selected.blocked && (
            <p className="mt-1 text-sm font-semibold text-destructive">Blocked — do not wire. {selected.blocked}</p>
          )}
          <div className="mt-3 flex gap-2 text-sm">
            <Link href={`/admin/emails?id=${selected.id}&width=600`} className={width === 600 ? 'font-semibold' : 'underline'}>Desktop</Link>
            <Link href={`/admin/emails?id=${selected.id}&width=375`} className={width === 375 ? 'font-semibold' : 'underline'}>375px</Link>
          </div>
          <iframe title={`${selected.name} preview`} src={`/api/admin/emails/preview?id=${selected.id}`} className="mt-4 rounded-2xl border border-border bg-white" style={{ width, maxWidth: '100%', height: 720 }} />
          <h3 className="mt-6 text-sm font-semibold">Plain text</h3>
          <pre className="mt-2 overflow-auto whitespace-pre-wrap rounded-card border border-border bg-muted p-card text-xs">{mail.text}</pre>
          <div className="mt-4">
            <SendTest id={selected.id} inbox={inbox} />
            {!inbox && <p className="mt-2 text-sm text-muted-foreground">Set EMAIL_TEST_INBOX before a test can leave this page.</p>}
          </div>
        </section>
      </div>
      <AdminSection title="Contact messages" lede="Stored and sorted here. The copy still goes to the owner inbox. Nothing is auto-replied.">
        {messages.length === 0 ? <AdminEmpty>No stored messages yet.</AdminEmpty> : (
          <AdminTableShell>
            <thead><tr><th className={adminTh}>Topic</th><th className={adminTh}>Category</th><th className={adminTh}>Urgency</th><th className={adminTh}>Status</th><th className={adminTh}>From</th><th className={adminTh}>When</th></tr></thead>
            <tbody>
              {messages.map((row) => (
                <tr key={row.id} className={adminRow}>
                  <td className={`${adminTd} font-semibold`}>{row.topic}</td>
                  <td className={adminTd}>{row.category || 'unsorted'}</td>
                  <td className={adminTd}>{row.urgency || '—'}</td>
                  <td className={adminTd}>{row.status}</td>
                  <td className={adminTd}>{row.email}</td>
                  <td className={`${adminTd} whitespace-nowrap`}>{when(row.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </AdminTableShell>
        )}
      </AdminSection>
    </main>
  )
}
