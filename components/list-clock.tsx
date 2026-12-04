import type { BoardRange } from '@/lib/listing-window'

/**
 * Spoken clock. Start and finish only, joined with “to”. Each clock is
 * ONE unit — "6:30am", never "6:30 am" — composed exactly the way
 * formatBoardRange builds its label (audit v4 H2: this label and the
 * desktop stack's aria-label were the browse stack's second, spaced
 * formatter; the house format is lib/format's formatTime, one unit).
 */
export function listClockLabel(when: BoardRange): string {
  if (when.hm === 'All day' || when.hm === '--:--') return when.label
  const start = `${when.hm}${when.ampm}`.trim()
  const rawEnd = when.endLine?.replace(/^–\s*/, '').trim() ?? ''
  if (!rawEnd) return start
  // endLine keeps its internal space ("– 7:00 am") because the row
  // clocks split it back into hm + ampm; the spoken label re-joins
  // those same parts into the one-unit house format.
  const space = rawEnd.lastIndexOf(' ')
  const end = space > 0 ? `${rawEnd.slice(0, space)}${rawEnd.slice(space + 1)}` : rawEnd
  const note = when.endNote === '+1' ? ', next day' : ''
  return `${start} to ${end}${note}`
}

/** Place line. A later-day finish keeps its date here so the clock column stays one width. */
export function listPlaceLine(place: string, endNote?: string | null): string {
  if (!endNote || endNote === '+1') return place
  return [place, endNote].filter(Boolean).join(' · ')
}

/**
 * Start or finish, right-aligned on one edge.
 * The meridiem hugs the minutes so the whole unit shares the edge —
 * on list rows and, since audit v4 H2, on board cards too (see
 * .vp-mrow .vp-clock and .vp-board-card .vp-clock in globals.css).
 * Board cards opt in with supNote and keep the little superscript +1 after
 * the am/pm on a next-day finish (owner decision, 2026-11-29); list rows
 * opt in with floatNote and float a tiny grey "+1" above the am/pm
 * instead, centred on it, so the end unit stays one tight string
 * (v15 M3 + P1, owner decision, 2026-11-30) — the "+1 DAY" label and the
 * earlier before-the-digits marker are both gone from every row. The
 * desktop stack floats the same marker from its own ClockFace in
 * board-row.tsx (desktop parity, 2026-11-30); it does not come through
 * this component.
 */
export function ListClock({ when, part, supNote, floatNote }: { when: BoardRange; part: 'start' | 'end'; supNote?: boolean; floatNote?: boolean }) {
  if (part === 'end') {
    const raw = when.endLine?.replace(/^–\s*/, '').trim() ?? ''
    if (!raw) return null
    const space = raw.lastIndexOf(' ')
    const hm = space > 0 ? raw.slice(0, space) : raw
    const ampm = space > 0 ? raw.slice(space + 1) : ''
    const sup = supNote === true && when.endNote === '+1'
    const flt = floatNote === true && when.endNote === '+1'
    return (
      <span className="vp-clock vp-clock-end" data-part="end">
        <span className="vp-clock-hm">{hm}</span>
        <span className={`vp-clock-ap${sup ? ' is-note' : ''}${flt ? ' has-plus' : ''}`}>
          {ampm}
          {sup ? <sup className="vp-clock-note">+1</sup> : null}
          {flt ? <span className="vp-clock-plus" aria-hidden>+1</span> : null}
        </span>
      </span>
    )
  }
  if (!when.ampm) {
    return <span className="vp-clock vp-clock-start is-plain" data-part="start">{when.hm}</span>
  }
  return (
    <span className="vp-clock vp-clock-start" data-part="start">
      <span className="vp-clock-hm">{when.hm}</span>
      <span className="vp-clock-ap">{when.ampm}</span>
    </span>
  )
}
