/**
 * Display shaping for the Local picks cards (ruthless audit v3, N2).
 *
 * The picks rail is a second rendering of the same listings the board
 * list below shows, and the audit found it shaping that data its own
 * way: its own title string, its own date formats, and its own image
 * choice. These helpers pin the picks card to the shared treatments
 * the board already uses, so the two surfaces cannot drift again:
 *
 * - Title: the board list row renders `displayTitle(title)` (see
 *   BoardRow's shownTitle), so the picks card renders exactly that —
 *   one title string from the listing record on every surface. The
 *   card's two-line clamp is a visual fit only; the full string is
 *   the row's string.
 * - Meta: one fixed format, "Suburb · Sat 5 Dec · 6:30am" — suburb,
 *   the short day label (weekday-short, day, month-short, never a
 *   relative "Today"/"Tomorrow" prefix and no comma), then the house
 *   clock. `dayLabel(date, null, 'short')` is that label.
 * - Image: the board card runs its photo through `cardPhoto`, which
 *   drops a missing/non-http URL, a picsum stock placeholder and
 *   filename-as-artwork URLs to null; EventImage then renders the
 *   section's category holding image for a null source. There is no
 *   semantic relevance judgement anywhere in the codebase — a photo
 *   that passes those deterministic filters is shown as-is.
 */
import { dayLabel } from '@/lib/board'
import { cardPhoto } from '@/lib/card-photo'
import { displayTitle } from '@/lib/display-public'
import { fmtTime } from '@/lib/local-shared'

/** The one title string for a picks card — the board row's string. */
export function picksCardTitle(title: string): string {
  return displayTitle(title)
}

/** The fixed picks meta line: "Suburb · Sat 5 Dec · 6:30am". */
export function picksMetaLine(item: { suburb?: string | null; date: string; time?: string | null }): string {
  const time = item.time && /^\d{1,2}:\d{2}/.test(item.time) ? fmtTime(item.time) : ''
  return [item.suburb?.trim() ?? '', dayLabel(item.date, null, 'short'), time].filter(Boolean).join(' · ')
}

/**
 * The picks card's photo source, through the board card's filter:
 * null (→ the section's holding image) for a missing picture, a stock
 * placeholder or filename artwork — exactly the board's machinery.
 */
export function picksPhoto(url?: string | null): string | null {
  return cardPhoto(url)
}
