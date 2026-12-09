/**
 * Pure date/time diff for a listing edit, kept free of database and mail
 * imports so it can be unit-tested directly. `lib/listing-change-mail.ts`
 * turns a non-null result into the watcher "has moved" email (template C7).
 */
export interface EventMove {
  oldDate: Date
  oldTime: string | null
  newDate: Date
  newTime: string | null
  dayChanged: boolean
  timeChanged: boolean
}

/**
 * What changed about when an event runs, or null when the day and the start
 * time are both unchanged (a description-only edit is not a move). A previous
 * time of null is a known state (the event had no start time); only an
 * absent (undefined) previous value falls back to the current one, so an
 * unknown previous time can never invent a move on its own.
 */
export function eventMove(
  previous: { date?: Date | null; time?: string | null },
  current: { date: Date; time?: string | null },
): EventMove | null {
  const oldDate = previous.date ?? current.date
  const oldTime = previous.time === undefined ? (current.time ?? null) : previous.time
  const newTime = current.time ?? null
  const dayChanged = oldDate.toISOString().slice(0, 10) !== current.date.toISOString().slice(0, 10)
  const timeChanged = oldTime !== newTime
  if (!dayChanged && !timeChanged) return null
  return { oldDate, oldTime, newDate: current.date, newTime, dayChanged, timeChanged }
}

/**
 * Dedupe key for the watcher notice of a move: the notice kind itself names
 * the target, so the (userId, kind, eventId) unique row means exactly one
 * notice per (watcher, event, new date+time). A retried or concurrent
 * duplicate of the same move collides and is skipped; a later move to a
 * different date or time has a different kind and is told.
 */
export function movedNoticeKind(move: EventMove): string {
  const day = move.newDate.toISOString().slice(0, 10)
  return `LISTING_MOVED_${day}_${move.newTime ?? 'all-day'}`
}
