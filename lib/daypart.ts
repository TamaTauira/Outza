import { cityDef } from '@/lib/cities'
import { dateKeyOf, minutesNow, resolveSchedule, type SlotInput } from '@/lib/listing-window'
import { diffDays, todayIn } from '@/lib/local-shared'

/**
 * The one daypart rule for generated copy that speaks about an event's
 * start in relative words ("your saved gig is …"). A phrase may only be
 * printed when it is true of the event's own local start clock, in the
 * event's city timezone:
 *
 *   same day, start before 12:00  -> "this morning"
 *   same day, 12:00–16:59         -> "this afternoon"
 *   same day, 17:00 or later      -> "tonight"
 *   same day, no listed start     -> "today"
 *   next day                      -> "tomorrow", qualified by the same
 *                                    clock ("tomorrow morning",
 *                                    "tomorrow afternoon", "tomorrow night";
 *                                    bare "tomorrow" when untimed)
 *   started and not yet finished  -> "on now"
 *   anything further out, or over -> null (the caller keeps its
 *                                    date-based wording)
 *
 * The boundaries are the site's own: the board's DAY_PARTS split the day
 * at 12:00 and 17:00 (lib/board) and "tonight" everywhere else on the
 * site already means a 17:00-or-later start (TONIGHT_START in
 * lib/listing-window, isTonightSlot in lib/seo). A 2:00pm start is an
 * afternoon, never a tonight — the December 2026 return-strip fault
 * ("Your saved gig is tonight" over a 2:00pm sale) is what this helper
 * exists to make impossible: surfaces must take the phrase from here,
 * never from the calendar date alone.
 */

export type RelativeWhen =
  | 'on now'
  | 'this morning'
  | 'this afternoon'
  | 'tonight'
  | 'today'
  | 'tomorrow morning'
  | 'tomorrow afternoon'
  | 'tomorrow night'
  | 'tomorrow'

const AFTERNOON_START = 12 * 60
const TONIGHT_START = 17 * 60
/** A start with no known finish counts as over three hours later — the board's own rule (scheduleFinished). */
const NO_END_FINISH_AFTER = 180

export interface DaypartInput {
  /** The event's local start day, yyyy-mm-dd. */
  startKey: string
  /** Start clock in minutes from the start day's local midnight. Null when no start is listed. */
  startMin: number | null
  /** Finish in minutes from the start day's local midnight (may exceed 1440). Null when no finish is known. */
  endMin: number | null
  /** Today in the event's city, yyyy-mm-dd. */
  todayKey: string
  /** The current minute of today in the event's city. */
  nowMin: number
}

/**
 * The pure rule, in absolute minutes from today's local midnight so a
 * finish after midnight and a run spanning days compare honestly.
 * Exported for the boundary pins; most callers want relativeWhen.
 */
export function daypartPhraseFor(input: DaypartInput): RelativeWhen | null {
  const { startKey, startMin, endMin, todayKey, nowMin } = input
  if (!startKey || !todayKey) return null
  const dayOffset = diffDays(todayKey, startKey)
  if (dayOffset > 1) return null
  const startAbs = dayOffset * 1440 + (startMin ?? 0)
  const endAbs = endMin == null ? null : dayOffset * 1440 + endMin
  const finished = endAbs != null
    ? nowMin >= endAbs
    : startMin != null && nowMin - startAbs > NO_END_FINISH_AFTER

  if (dayOffset === 1) {
    if (startMin == null) return 'tomorrow'
    if (startMin < AFTERNOON_START) return 'tomorrow morning'
    if (startMin < TONIGHT_START) return 'tomorrow afternoon'
    return 'tomorrow night'
  }

  if (dayOffset === 0) {
    if (startMin != null && startAbs <= nowMin && !finished) return 'on now'
    if (startMin == null) return 'today'
    if (startMin < AFTERNOON_START) return 'this morning'
    if (startMin < TONIGHT_START) return 'this afternoon'
    return 'tonight'
  }

  // Started on an earlier day: only a run still going may speak, and it
  // says "on now" — its start day's daypart is history. An untimed start
  // with no known finish proves nothing is still running: silence.
  if (startMin == null && endAbs == null) return null
  if (!finished) return 'on now'
  return null
}

/**
 * The phrase for one event, or null when no relative phrase is true.
 * Works from the listing's own fields (the SlotInput the board uses),
 * read in the event's city timezone.
 */
export function relativeWhen(ev: SlotInput, now = new Date()): RelativeWhen | null {
  const startKey = dateKeyOf(ev.date)
  if (!startKey) return null
  const tz = cityDef(ev.city).tz
  const sched = resolveSchedule(ev, startKey)
  // resolveSchedule's end is in the start day's frame only for same-day
  // and overnight finishes. A timed multi-day run leaves it as the LAST
  // day's clock (its endKey carries the day), and a multi-day run with
  // no end clock gets none at all — put both back into minutes from the
  // start day's midnight, the frame daypartPhraseFor compares in. (A
  // drop-in's end already arrives in that frame.)
  let endMin = sched.end
  // An open-all-day run (start stored as 00:00) is a drop-in whose end
  // resolveSchedule leaves as the last day's bare clock — put the span
  // back, with a placeholder 00:00 / no-clock finish reading as the end
  // of the last day, the fallback the untimed branch itself uses. (The
  // start==null drop-in already arrives span-inclusive; sched.start is
  // 0 only for the 00:00 encodings.)
  if (sched.dropIn && sched.multiDay && sched.endKey && sched.start === 0) {
    const span = diffDays(startKey, sched.endKey) * 1440
    endMin = endMin == null || endMin === 0 ? span + 1440 : span + endMin
  }
  if (sched.multiDay && sched.endKey && !sched.dropIn && !sched.overnight) {
    const span = diffDays(startKey, sched.endKey) * 1440
    // A stored end clock is always under a day; an end already at or
    // past 1440 arrived span-inclusive (the startsAt/endsAt derivation
    // in resolveSchedule) and must not be given the span twice.
    endMin = endMin == null ? span + 1440 : endMin < 1440 ? span + endMin : endMin
  }
  return daypartPhraseFor({
    startKey,
    // A drop-in listing (untimed, all-day, open-all-day encodings) has
    // no start clock to name a daypart after.
    startMin: sched.dropIn ? null : sched.start,
    endMin,
    todayKey: todayIn(tz, now),
    nowMin: minutesNow(ev.city, now),
  })
}
