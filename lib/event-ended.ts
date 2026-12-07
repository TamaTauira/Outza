/**
 * The ended determination for the event-detail and SEO surfaces.
 *
 * Where an event carries normalised EventOccurrence rows, they are
 * authoritative: the listing has ended once the final occurrence's end
 * is in the past. The only writer of those rows is the verification
 * pass (lib/verification-pass), which normalises upcoming listings
 * inside a 21-day window and stores one occurrence per event (its
 * recorded endsAt already encodes a multi-day span's final end, via
 * scheduleFields). Coverage is therefore partial by design: an event
 * with no usable occurrence rows keeps the legacy determination
 * (isPastEvent in lib/seo) with identical behaviour, because this
 * module delegates to it unchanged.
 *
 * Pure and client-safe: the detail client computes the same answer
 * from the same payload the server used for the page title.
 */
import { addDaysKey, isPastEvent } from '@/lib/seo'
import { cityDef } from '@/lib/cities'
import { toSydneyParts } from '@/lib/event-store-parts'
import { resolveSchedule } from '@/lib/listing-window'
import { zonedWallTime } from '@/lib/zoned-time'

/** One normalised occurrence row, as selected by the detail/SEO queries. */
export interface EventOccurrenceLike {
  startsAt: Date | string
  endsAt?: Date | string | null
  timezone?: string | null
  allDay?: boolean | null
  status?: string | null
}

/** The legacy field set isPastEvent reads, plus the event's own zone. */
export interface EndedEventLike {
  date: Date | string
  endDate?: Date | string | null
  time?: string | null
  endTime?: string | null
  endsAt?: Date | string | null
  allDay?: boolean | null
  city?: string | null
  timezone?: string | null
}

function instantMs(value: Date | string | null | undefined): number | null {
  if (value == null) return null
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? ms : null
}

function hhmmFromMinutes(mins: number): string {
  const m = ((mins % 1440) + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/**
 * The instant one occurrence is over, or null when its start cannot be
 * read at all. A recorded endsAt wins. Without one, the established
 * schedule rules (resolveSchedule, the same rules scheduleFields used
 * when the row was written) resolve the occurrence's own local day:
 * its date and start clock come from its startsAt in its zone, with
 * the event's endTime. An occurrence with no usable clock finish (an
 * untimed or all-day row, or a bogus end clock resolveSchedule refuses)
 * is over by the end of its local day.
 */
export function occurrenceEndInstant(ev: EndedEventLike, occ: EventOccurrenceLike): number | null {
  const startMs = instantMs(occ.startsAt)
  if (startMs == null) return null
  const recordedEnd = instantMs(occ.endsAt)
  if (recordedEnd != null) return Math.max(recordedEnd, startMs)
  const tz = occ.timezone || ev.timezone || cityDef(ev.city).tz
  const parts = toSydneyParts(new Date(startMs), tz)
  const key = parts.date
  const sched = resolveSchedule(
    {
      date: key,
      endDate: key,
      time: occ.allDay === true ? null : parts.time,
      endTime: ev.endTime ?? null,
      allDay: occ.allDay ?? null,
    },
    key,
  )
  if (sched.end != null && !sched.bogusEnd) {
    const endKey = addDaysKey(key, Math.floor(sched.end / 1440))
    return zonedWallTime(endKey, hhmmFromMinutes(sched.end), tz).getTime()
  }
  return zonedWallTime(addDaysKey(key, 1), '00:00', tz).getTime()
}

/**
 * True once the listing has finished. With usable occurrences, the
 * final occurrence's end governs and the legacy fields are not
 * consulted — where they disagree, the occurrence answer wins.
 * Cancelled occurrences are ignored while any other row stands; an
 * event whose rows are all cancelled keeps the legacy answer, so its
 * Cancelled presentation is unchanged. With no usable occurrences the
 * answer is isPastEvent's, exactly as before.
 */
export function resolveEventEnded(
  ev: EndedEventLike,
  occurrences?: readonly EventOccurrenceLike[] | null,
  now = new Date(),
): boolean {
  let finalEnd: number | null = null
  for (const occ of occurrences ?? []) {
    if (!occ || occ.status === 'CANCELLED') continue
    const end = occurrenceEndInstant(ev, occ)
    if (end != null && (finalEnd == null || end > finalEnd)) finalEnd = end
  }
  if (finalEnd == null) return isPastEvent(ev, now)
  return now.getTime() >= finalEnd
}
