import type { BoardRange } from '@/lib/listing-window'

/** Spoken clock. Start and finish only, joined with “to”. */
export function listClockLabel(when: BoardRange): string {
  if (when.hm === 'All day' || when.hm === '--:--') return when.label
  const end = when.endLine?.replace(/^–\s*/, '').trim() ?? ''
  const start = `${when.hm} ${when.ampm}`.trim()
  if (!end) return start
  const note = when.endNote === '+1' ? ', next day' : when.endNote ? `, ${when.endNote}` : ''
  return `${start} to ${end}${note}`
}

/** Place line. A later-day finish keeps its date here so the clock column stays one width. */
export function listPlaceLine(place: string, endNote?: string | null): string {
  if (!endNote || endNote === '+1') return place
  return [place, endNote].filter(Boolean).join(' · ')
}

/**
 * Option D next-day marker. A small "+1 DAY" label that sits above the end
 * time, flush right, inside the fixed right-aligned time column — never a
 * superscript hanging off the end clock, where it bled into the next column.
 */
export function NextDayLabel({ className }: { className?: string }) {
  // The final glyph rides in its own span with letter-spacing: 0 (see
  // .vp-nextday-tail in globals.css): letter-spacing adds space after the
  // last glyph too, which left the label's ink one tracking step short of
  // the clocks' shared right edge.
  return (
    <span className={className}>
      +1 DA<span className="vp-nextday-tail">Y</span>
    </span>
  )
}

/**
 * Start or finish, right-aligned on one edge.
 * On board cards the am/pm sits in a fixed column so 9:00 and 10:00 share
 * that edge; on list rows the meridiem hugs the minutes instead and the
 * whole unit shares the edge (see .vp-mrow .vp-clock in globals.css).
 * Board cards opt in with supNote and keep the little superscript +1 after
 * the am/pm on a next-day finish (owner decision, 2026-11-29); list rows
 * opt in with floatNote and float a tiny grey "+1" above the am/pm
 * instead, centred on it, so the end unit stays one tight string
 * (v15 M3 + P1, owner decision, 2026-11-30) — the "+1 DAY" label and the
 * earlier before-the-digits marker are both gone from the row.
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
