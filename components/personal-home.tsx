'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { armReconnect, createReconnectRetry, readJson } from '@/lib/client-fetch'
import { RailCard, type RailCardEvent } from '@/components/rail-card'
import { eventPath } from '@/lib/seo'
import { suburbIsVenueName } from '@/lib/cities'

type SavedPick = { id: string; title: string; time: string | null; venueName: string; suburb: string | null; when: string }

type HomeData = {
  city: string
  hasSignals: boolean
  rail: (RailCardEvent & { why?: string })[]
  reasons: string[]
  strip: {
    since: string | null
    newCount: number | null
    venueNews: { venueName: string; count: number }[]
    savedPicks: SavedPick[]
  }
}

const visitKey = (userId: string) => `vp-home-visit:${userId}`

/** "19:30" -> "7:30pm" — the house format: am/pm hard against the minutes. */
function fmtTime(t: string | null): string | null {
  if (!t) return null
  const m = t.match(/^(\d{1,2}):(\d{2})/)
  if (!m) return t
  const h = Number(m[1])
  const suffix = h >= 12 ? 'pm' : 'am'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${m[2]}${suffix}`
}

/**
 * The signed-in home's personal layer (B4: R-08, R-09, R-48): the
 * return strip ("new since your last visit", followed-venue news,
 * "your saved gig is …" with lib/daypart's true phrase for the start)
 * and the first rail, "Your kind of night", ranked from the member's
 * own follows, saves and vibe.
 *
 * P6 (audit v2 H9, Option A as approved): the strip's new-since line
 * led the strip — the one number that answers "what's new for me?" —
 * tapping through to the rail below it. The count is the server's
 * own matcher count since the stored baseline, never estimated or
 * rounded, and the line stays absent at zero, as before. (B15 below
 * reorders the strip into a single line; the count itself is
 * unchanged.)
 * P6 originally mounted this layer above the hero; the owner reversed
 * that on 2026-12-04 (standing rule): the hero stays at the top of
 * the home page because it explains what the website does, and this
 * layer now sits directly under it.
 *
 * B15 (audit v3 H14, under the same standing rule): the strip is now
 * ONE personal line — a saved gig landing today or tomorrow first,
 * then the new-since count, then, on a return visit with neither,
 * the teaching line. A first-ever visit shows no line at all: there
 * is nothing truthful to greet a day-one member with yet. The line
 * is passive — no pop-up, no gate (the C6 settlement stands).
 *
 * Mounted only for signed-in members — the signed-out home never
 * renders it and stays byte-for-byte the generic one. The last-visit
 * baseline lives on this device, under the member's own key (the same
 * pattern as their board picks): the visit that sets it sees no
 * "since" counts, every later visit does.
 */
export function PersonalHome({
  city,
  today,
  userId,
  onShown,
  onRail,
  hideFallback = false,
}: {
  city: string
  today: string | null
  userId: string
  onShown?: (ids: string[]) => void
  /**
   * Whether the "Your kind of night" rail is on the page, reported
   * from the very fact that renders it (rail.length >= 3, below) —
   * home-client stands the first-run strip down when the rail
   * already exists, so the strip's "we'll build Your kind of night"
   * line never sits next to the built rail (owner ruling, P6
   * follow-up). Reported only once this member's data has loaded;
   * until then the parent treats the rail as unknown, not absent.
   */
  onRail?: (shown: boolean) => void
  /**
   * The zero-save first-run strip (home-client) owns the fresh
   * account's prompt while the account has no saves, so this layer's
   * own "Make this page yours" card stands down for them — one
   * prompt per state, never two cards saying save something.
   */
  hideFallback?: boolean
}) {
  const [owned, setOwned] = useState<{ city: string; userId: string; data: HomeData } | null>(null)
  const [ready, setReady] = useState(false)
  const visit = useRef<{ for: string; since: string | null; stamped: boolean } | null>(null)

  useEffect(() => {
    if (!today || !userId) return
    let live = true
    const retry = createReconnectRetry()
    const load = () => {
      // The baseline belongs to an account, not to the tab: a different
      // member signing in here starts from their own stored baseline.
      if (!visit.current || visit.current.for !== userId) {
        let stored: string | null = null
        try { stored = localStorage.getItem(visitKey(userId)) } catch {}
        const since = stored && !Number.isNaN(Date.parse(stored)) && Date.parse(stored) < Date.now() ? stored : null
        visit.current = { for: userId, since, stamped: false }
      }
      const params = new URLSearchParams({ city })
      if (visit.current.since) params.set('since', visit.current.since)
      readJson<HomeData>(`/api/me/home?${params}`).then((result) => {
        if (!live) return
        if (!result.ok) {
          if (result.reason === 'network') armReconnect(retry, () => { if (live) load() })
          return
        }
        setOwned({ city, userId, data: result.data })
        setReady(true)
        // The baseline advances only once a visit has actually been
        // served its counts — a failed load must not burn the window.
        if (visit.current && !visit.current.stamped) {
          visit.current.stamped = true
          try { localStorage.setItem(visitKey(userId), new Date().toISOString()) } catch {}
        }
      })
    }
    load()
    return () => { live = false; retry.stop() }
  }, [city, today, userId])

  // Never paint one city's personal layer under another city's heading,
  // and never one member's layer under another member's session: the data
  // is tagged with the city and the account it was loaded for (E2E-13's
  // lesson, extended to identity).
  const data = owned && owned.city === city && owned.userId === userId ? owned.data : null
  const rail = data?.rail ?? []
  const railIds = rail.slice(0, 5).map((ev) => ev.id)

  useEffect(() => {
    // Only ids actually rendered are reported: a sub-3 rail hides, and its
    // picks must stay available to the rails below rather than be excluded.
    // The rail's existence is reported from the same fact, so the parent
    // can stand the first-run strip down when the rail is already built.
    if (data) {
      onShown?.(rail.length >= 3 ? railIds : [])
      onRail?.(rail.length >= 3)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, railIds.join('|')])

  if (!data) return null

  const strip = data.strip
  // Name the window the count actually covers: a weekday while it is
  // unambiguous (this week), a plain date beyond that — and the date the
  // server counted from, which is the clamped baseline for old visits.
  const sinceDay = strip.since
    ? (() => {
        const d = new Date(strip.since)
        const daysAgo = (Date.now() - d.getTime()) / 86_400_000
        return daysAgo < 6.5
          ? d.toLocaleDateString('en-AU', { weekday: 'long' })
          : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })
      })()
    : null
  // B15 (audit v3 H14): the strip is ONE personal line, the first
  // available of three, in the audit's forms. The followed-venue news
  // the strip used to list under the count is folded into the count
  // itself: one line is the greeting, the rail below carries detail.
  //
  // (1) A saved gig landing today or tomorrow. The day word is the
  // server's phrase from lib/daypart, read from the start clock — a
  // 2:00pm save says "This afternoon", never "Tonight" — capitalised
  // to lead the line. The place named is the suburb as presented;
  // the venue name stands in where no suburb may be shown (an online
  // listing's suburb is null and its venue name reads "Online").
  const firstPick = strip.savedPicks[0]
  const savedLine = firstPick
    ? (() => {
        const time = fmtTime(firstPick.time)
        const place = firstPick.suburb && !suburbIsVenueName(firstPick.suburb, firstPick.venueName) ? firstPick.suburb : firstPick.venueName
        const dayWord = firstPick.when.charAt(0).toUpperCase() + firstPick.when.slice(1)
        return (
          <li key={`saved-${firstPick.id}`}>
            <Link href={eventPath(firstPick)} className="font-semibold text-primary hover:underline">
              {dayWord}: {firstPick.title}
            </Link>
            <span className="text-muted-foreground">{time ? ` · ${time}` : ''}{place ? ` · ${place}` : ''}</span>
          </li>
        )
      })()
    : null
  // (2) What's new since the last visit: the server's own matcher
  // count since the stored baseline, never estimated or rounded, and
  // absent at zero. The whole line taps through to the rail it
  // counts, when that rail is on the page (P6). It speaks only when
  // no saved gig does — the saved gig is the member's own plan; the
  // count is news.
  const railShown = rail.length >= 3
  const scrollToRail = () => {
    document.getElementById('your-kind-of-night')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const newSinceLine = !savedLine && strip.newCount && strip.newCount > 0
    ? (
      <li key="new-count">
        {railShown ? (
          <button type="button" onClick={scrollToRail} className="text-left hover:underline">
            <span className="font-semibold">{strip.newCount} new {strip.newCount === 1 ? 'match' : 'matches'}</span>
            <span className="text-muted-foreground"> since {sinceDay}</span>
          </button>
        ) : (
          <>
            <span className="font-semibold">{strip.newCount} new {strip.newCount === 1 ? 'match' : 'matches'}</span>
            <span className="text-muted-foreground"> since {sinceDay}</span>
          </>
        )}
      </li>
    )
    : null
  // (3) The teaching line, for a return visit with neither of the
  // above: strip.since is set exactly when the server counted from a
  // stored baseline, which is to say a previous visit exists. On a
  // first-ever visit it is null and no line shows — a day-one member
  // with no history has nothing truthful to be greeted with.
  const teachingLine = !savedLine && !newSinceLine && strip.since
    ? (
      <li key="teach">
        <span className="font-semibold">Save anything</span>
        <span className="text-muted-foreground"> and we’ll watch it for you.</span>
      </li>
    )
    : null
  const theLine = savedLine ?? newSinceLine ?? teachingLine
  const stripLines = theLine ? [theLine] : []

  return (
    <>
      {stripLines.length > 0 && (
        <section aria-label="Your updates" className="mb-8 rounded-card border border-border bg-card px-4 py-3">
          <ul className="space-y-1 text-sm">{stripLines}</ul>
        </section>
      )}
      {rail.length >= 3 && (
        <section id="your-kind-of-night" aria-label="Your kind of night" className="mb-8 scroll-mt-28">
          <div className="mb-2">
            <h2 className="font-display text-h2">Your kind of night</h2>
            {data.reasons.length > 0 && (
              <p className="mt-1 text-sm text-muted-foreground">Picked because {data.reasons.join(' and ')}.</p>
            )}
          </div>
          <div className="flex gap-[var(--vp-card-gap)] overflow-x-auto pb-1 [scrollbar-width:thin] lg:grid lg:grid-cols-5 lg:overflow-visible">
            {rail.slice(0, 5).map((ev) => <RailCard key={`personal-${ev.id}`} ev={ev} />)}
          </div>
        </section>
      )}
      {ready && stripLines.length === 0 && rail.length < 3 && !data.hasSignals && !hideFallback && (
        <section aria-label="Make this page yours" className="mb-8 rounded-card border border-border bg-card px-4 py-3">
          <p className="text-sm">
            <span className="font-semibold">Make this page yours.</span>{' '}
            <span className="text-muted-foreground">Follow a venue or save a gig, and your kind of night will lead here — new dates first, every visit.</span>
          </p>
        </section>
      )}
    </>
  )
}
