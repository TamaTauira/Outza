'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { REACTION_KINDS, REACTION_LABEL, type ReactionKind } from '@/lib/reactions'
import { cn } from '@/lib/utils'

type Counts = Record<ReactionKind, number>

const EMPTY: Counts = { HOT: 0, LOVE: 0, INTERESTED: 0, EXCITED: 0, GOING: 0 }

export function EventReactions({ eventId, signedIn, compact = false, explainer = false }: { eventId: string; signedIn: boolean; compact?: boolean; explainer?: boolean }) {
  const pathname = usePathname()
  const router = useRouter()
  const [ready, setReady] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [counts, setCounts] = useState<Counts>(EMPTY)
  const [mine, setMine] = useState<ReactionKind[]>([])
  const [busy, setBusy] = useState<ReactionKind | null>(null)
  const [note, setNote] = useState('')

  useEffect(() => {
    let live = true
    fetch(`/api/events/${eventId}/reactions`)
      .then((res) => res.json())
      .then((body) => {
        if (!live || !body?.enabled || body.ready === false) return
        setEnabled(true)
        setCounts({ ...EMPTY, ...body.counts })
        setMine(Array.isArray(body.mine) ? body.mine : [])
        setReady(true)
      })
      .catch(() => {})
    return () => { live = false }
  }, [eventId])

  if (!ready || !enabled) return null

  const login = `/login?next=${encodeURIComponent(pathname || `/events/${eventId}`)}`

  const toggle = async (kind: ReactionKind) => {
    if (!signedIn) {
      router.push(login)
      return
    }
    const on = !mine.includes(kind)
    setBusy(kind)
    setNote('')
    try {
      const res = await fetch(`/api/events/${eventId}/reactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, on }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setNote(body.error || 'Could not save that reaction')
        return
      }
      if (body.counts) setCounts({ ...EMPTY, ...body.counts })
      if (Array.isArray(body.mine)) setMine(body.mine)
    } catch {
      setNote('That didn’t stick. Try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="min-w-0">
      <p className={cn('font-medium text-muted-foreground', compact ? 'mb-1 text-caption' : 'mb-1.5 text-xs')}>What’s the vibe?</p>
      {explainer && (
        <p className="mb-1.5 text-xs text-muted-foreground">Reactions just update the tally — nothing is booked or saved. Going adds your name to the going list; it doesn’t add this event to your itinerary.</p>
      )}
      <div className="flex w-full min-w-0 flex-wrap gap-2" role="group" aria-label="Event reactions">
        {REACTION_KINDS.map((kind) => {
          const active = mine.includes(kind)
          const meta = REACTION_LABEL[kind]
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={active}
              disabled={busy === kind}
              onClick={() => toggle(kind)}
              className={cn(
                'inline-flex max-w-full items-center gap-1 rounded-full border font-semibold',
                compact ? 'h-10 px-3 text-xs' : 'h-11 px-3 text-sm',
                active ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:bg-muted',
              )}
            >
              <span aria-hidden>{meta.emoji}</span>
              {meta.label}
              {counts[kind] > 0 && <span className="tabular-nums">· {counts[kind]}</span>}
            </button>
          )
        })}
      </div>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
    </div>
  )
}
