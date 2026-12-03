import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { Page } from '@/components/layout/page'
import { PageShell } from '@/components/page-shell'
import { DigestCapture } from '@/components/digest-capture'
import { Button } from '@/components/ui/button'
import { pageMeta } from '@/lib/page-meta'

export const metadata: Metadata = pageMeta({
  title: 'Page not found',
  path: '/',
  description: 'This page isn’t on. Head back to what’s happening.',
  index: false,
})

export default function NotFound() {
  return (
    <PageShell>
      <main className="vp-orb-safe">
      <Page className="flex min-h-[70vh] flex-col items-center justify-center py-16 text-center lg:grid lg:grid-cols-2 lg:items-center lg:gap-12 lg:text-left">
        <div className="flex flex-col items-center lg:items-start">
          <Image src="/mascot/notfound-scene.webp" width={1564} height={1564} priority alt="VibePeep the robot, waving at a desert crossroads with a blank signpost" className="w-64 rounded-card sm:w-80" sizes="(max-width: 640px) 256px, 320px" />
          <h1 className="mt-4 font-display text-h1">I peeked everywhere.</h1>
          <p className="mt-2 text-base text-muted-foreground">This page isn&apos;t on. Not tonight, not in any city.</p>
          <form action="/search" method="get" className="mt-6 flex w-full max-w-md gap-2" role="search">
            <label htmlFor="not-found-search" className="sr-only">Search what&apos;s on</label>
            <input id="not-found-search" name="q" type="search" placeholder="Search what’s on" className="h-control min-w-0 flex-1 rounded-control border border-border bg-background px-3 text-base" />
            <Button type="submit">Search</Button>
          </form>
          <Button asChild variant="outline" className="mt-3"><Link href="/">Back to what&apos;s on</Link></Button>
          <DigestCapture className="mt-8 w-full max-w-md" />
        </div>
        <nav aria-label="Popular pages" className="mt-10 hidden w-full lg:mt-0 lg:block">
          <p className="vp-eyebrow text-muted-foreground">Keep looking</p>
          <ul className="mt-3 grid grid-cols-2 gap-card text-sm">
            {[
              ['/', 'Peep'],
              ['/map', 'Map'],
              ['/local', 'Local'],
              ['/itinerary', 'Itinerary'],
              ['/saved', 'Saved'],
              ['/sydney/events', 'Sydney events'],
            ].map(([href, label]) => (
              <li key={href}><Link href={href} className="block rounded-card border border-border bg-card px-4 py-3 font-semibold hover:bg-muted">{label}</Link></li>
            ))}
          </ul>
        </nav>
      </Page>
      </main>
    </PageShell>
  )
}
