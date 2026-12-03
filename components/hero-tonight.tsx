'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { readJson } from '@/lib/client-fetch'
import { boardClockLine, minutesNow, orderedWindow } from '@/lib/listing-window'
import { eventPath } from '@/lib/seo'
import { displayTitle } from '@/lib/display-public'
import { EventImage } from '@/components/event-image'
import { eventPictureFrom } from '@/lib/images/display-spec'
import type { ClientImage } from '@/lib/images/spec'

type TonightEvent = {
  id: string
  title: string
  date: string
  time: string | null
  endTime?: string | null
  endDate?: string | null
  status?: string | null
  venueName: string
  city?: string | null
  category: string
  subTags?: string[]
  isFree: boolean
  price: string | null
  priceMin?: number | null
  priceMax?: number | null
  imageUrl?: string | null
  imageAsset?: ClientImage | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageColor?: string | null
  imageBlur?: string | null
  imageDisplay?: unknown
}

/**
 * A mini-list row title, trimmed at a word boundary when it cannot fit
 * whole (N7). The CSS ellipsis alone cuts mid-word, so once the row has
 * laid out, the text is walked back to the last whole word that fits
 * and the ellipsis sits there instead. A single word longer than the
 * column has no boundary to walk back to — it keeps the plain CSS cut,
 * the only honest treatment for it. Refits on resize, when the column
 * can change width.
 */
function MiniRowTitle({ title }: { title: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => {
      el.textContent = title
      if (el.scrollWidth <= el.clientWidth + 1) return
      let t = title.trim()
      let guard = 80
      while (guard-- > 0 && t.includes(' ') && el.scrollWidth > el.clientWidth + 1) {
        t = t.slice(0, t.lastIndexOf(' ')).trimEnd()
        el.textContent = `${t}…`
      }
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [title])
  return (
    <span ref={ref} className="block truncate text-sm font-semibold text-white">
      {title}
    </span>
  )
}

/**
 * The hero's desktop second column (B6, per the owner-approved Discover
 * after-images): a live "Tonight in <city>" mini-list — three organic
 * events still on tonight, each row title · time (N7: the price segment
 * left the row's meta so the full time range always fits; the cards
 * below carry the price). Titles trim at a word boundary, never
 * mid-word (see MiniRowTitle).
 * Sponsored placements never lead the hero; the paid rail sits below.
 * The rows it shows are reported up so the rails below never repeat them
 * (R-57). On a quiet night (fewer than two events still on) the panel
 * steps aside entirely rather than dressing up an empty list.
 */
export function HeroTonight({
  city,
  today,
  enabled,
  onShown,
  onPanel,
}: {
  city: string
  today: string | null
  /** False until the board's city resolution has run, so the panel can
   * never fill with the server seed's city (E2E-13 discipline). */
  enabled: boolean
  onShown?: (ids: string[]) => void
  /** Reports whether the panel is actually standing (desktop width, at
   * least two events) so the hero can collapse the column when it isn't. */
  onPanel?: (visible: boolean) => void
}) {
  const [rows, setRows] = useState<TonightEvent[]>([])
  const [ready, setReady] = useState(false)
  // The panel only ever renders at desktop width. Track the breakpoint
  // live (a resize or rotation across it re-reports and refetches), and
  // never spend the fetch on a phone, where the aside is not rendered.
  const [isLg, setIsLg] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const onChange = (e: MediaQueryListEvent) => setIsLg(e.matches)
    mq.addEventListener('change', onChange)
    setIsLg(mq.matches)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  // A new city or day means the rows on screen belong to the old one;
  // clear them during render, not in an effect (same transition-leak
  // discipline as HomeRails).
  const [prevKey, setPrevKey] = useState('')
  const key = `${city}|${today}|${enabled}`
  if (prevKey !== key) {
    setPrevKey(key)
    setReady(false)
    setRows([])
  }

  useEffect(() => {
    if (!enabled || !today || !isLg) return
    let live = true
    const params = new URLSearchParams({ limit: '60', dateFrom: today, dateTo: today, timeFrom: '17:00' })
    if (city) params.set('city', city)
    readJson<{ events?: TonightEvent[] }>(`/api/events?${params}`).then((res) => {
      if (!live) return
      if (res.ok) {
        const inTonight = (res.data.events ?? []).filter(
          (e) => e.date.slice(0, 10) === today || (e.endDate ? e.endDate.slice(0, 10) >= today && e.date.slice(0, 10) <= today : false),
        )
        const ordered = orderedWindow(inTonight, { window: 'tonight', day: today, nowMinutes: minutesNow(city), dropEnded: true, floorServices: true })
        setRows(ordered.slice(0, 3))
      }
      setReady(true)
    })
    return () => { live = false }
  }, [city, today, enabled, isLg])

  const shownKey = rows.map((r) => r.id).join('|')
  useEffect(() => {
    if (!onShown) return
    // On phones (or before the desktop fetch lands) the ids stay
    // unclaimed, so the Tonight rail below keeps its full line-up; the
    // claim lands and clears with the live breakpoint.
    onShown(isLg && ready && rows.length >= 2 ? rows.map((r) => r.id) : [])
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report once per row set / breakpoint
  }, [shownKey, ready, isLg])

  const panelVisible = isLg && ready && rows.length >= 2
  useEffect(() => {
    // Before the first desktop fetch resolves, the skeleton is standing,
    // so the column stays reserved; it collapses only on a settled
    // quiet night (or a settled phone width).
    onPanel?.(isLg ? (!ready || rows.length >= 2) : false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report on state changes only
  }, [panelVisible, isLg, ready])

  if (ready && rows.length < 2) return null

  return (
    <aside data-hero-tonight aria-label={`Tonight in ${city || 'your city'}`} className="flex h-full flex-col rounded-2xl bg-black/45 p-4 ring-1 ring-white/15 backdrop-blur-[2px]">
      <h2 className="font-display text-lg font-bold text-white">Tonight in {city}</h2>
      {!ready ? (
        <div className="mt-3 space-y-2 pr-[104px]" aria-hidden>
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 p-1.5">
              <div className="h-14 w-14 shrink-0 animate-pulse rounded-lg bg-white/10" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-3.5 animate-pulse rounded bg-white/10" />
                <div className="h-3 w-2/3 animate-pulse rounded bg-white/10" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <ul className="mt-3 space-y-1 pr-[104px]">
          {rows.map((ev) => {
            const time = boardClockLine(ev) || 'time TBA'
            return (
              <li key={ev.id}>
                <Link href={eventPath(ev)} scroll={false} aria-label={`${displayTitle(ev.title)}, ${time}`} className="-m-1.5 flex items-center gap-3 rounded-xl p-1.5 transition hover:bg-white/10">
                  <span className="relative block h-14 w-14 shrink-0 overflow-hidden rounded-lg">
                    <EventImage image={ev.imageAsset} picture={eventPictureFrom(ev)} src={ev.imageUrl} sourceWidth={ev.imageWidth} sourceHeight={ev.imageHeight} kind="card" alt="" sizes="112px" category={ev.category} subTags={ev.subTags} slot="card" />
                  </span>
                  {/* The visible title may be word-trimmed by MiniRowTitle;
                      the link's aria-label above carries the full title and
                      time, so this text is hidden from assistive tech to
                      keep it from being announced twice (once trimmed). */}
                  <span className="min-w-0" aria-hidden="true">
                    <MiniRowTitle title={displayTitle(ev.title)} />
                    <span className="block truncate text-xs text-white/70">{time}</span>
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </aside>
  )
}
