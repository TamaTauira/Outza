import { cityDef } from '@/lib/cities'
import { hhmm } from '@/lib/zoned-time'

export type IcsEvent = {
  id: string
  title: string
  date: string | Date
  endDate?: string | Date | null
  time?: string | null
  endTime?: string | null
  venueName?: string | null
  city?: string | null
  url?: string | null
}

function dateKey(value: string | Date): string {
  return (typeof value === 'string' ? value : value.toISOString()).slice(0, 10).replace(/-/g, '')
}

function icsEscape(value: string): string {
  // Control characters other than tab have no legal place in a content
  // line (RFC 5545 allows printable characters plus HTAB); strip them.
  // Every line-break spelling (\r\n, lone \r, lone \n) becomes the escaped
  // form: a raw CR byte left inside a content line is a bare-CR protocol
  // violation that strict parsers can read as a line break.
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
}

function shiftDayKey(key: string, days: number): string {
  if (!days) return key
  const d = new Date(`${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}T00:00:00Z`)
  // A malformed stored date cannot be shifted; hand the key back unchanged
  // rather than throwing and taking the whole export down with one stop.
  if (Number.isNaN(d.getTime())) return key
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10).replace(/-/g, '')
}

/**
 * A wall-clock time the calendar file may legally carry, or null when the
 * stored value cannot be represented. '24:00' is a real source spelling of
 * midnight at the end of the day: it becomes 00:00 on the following day
 * (dayShift 1), which is the same instant. Anything else out of range
 * (hour above 24, minutes above 59) has no legal RFC 5545 TIME value —
 * emitting it verbatim produces a property strict importers reject, which
 * can fail the whole file — so the caller treats that end as unlisted
 * rather than emitting a broken value.
 */
function icsClock(value: string | null | undefined): { hm: string; dayShift: number } | null {
  const t = hhmm(value)
  if (!t) return null
  const hh = Number(t.slice(0, 2))
  const mm = Number(t.slice(3, 5))
  if (mm > 59) return null
  if (hh === 24 && mm === 0) return { hm: '00:00', dayShift: 1 }
  if (hh > 23) return null
  return { hm: t, dayShift: 0 }
}

/**
 * RFC 5545 folding: each physical line is at most 75 UTF-8 octets.
 * Continuation lines start with one space, which counts toward that 75.
 * A multibyte character, including a surrogate pair encoded as one code point, stays on one line.
 */
export function foldIcsLine(line: string): string {
  const bytes = Buffer.from(line, 'utf8')
  if (bytes.length <= 75) return line
  const parts: string[] = []
  let offset = 0
  let budget = 75
  while (offset < bytes.length) {
    let end = Math.min(bytes.length, offset + budget)
    if (end < bytes.length) {
      while (end > offset && (bytes[end] & 0xc0) === 0x80) end -= 1
      if (end === offset) {
        end = offset + 1
        while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end += 1
      }
    }
    const chunk = bytes.subarray(offset, end).toString('utf8')
    parts.push(parts.length ? ` ${chunk}` : chunk)
    offset = end
    budget = 74
  }
  return parts.join('\r\n')
}

const AU_ZONES: Record<string, string> = {
  'Australia/Sydney': `BEGIN:VTIMEZONE\r\nTZID:Australia/Sydney\r\nBEGIN:STANDARD\r\nDTSTART:19700405T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU\r\nTZOFFSETFROM:+1100\r\nTZOFFSETTO:+1000\r\nTZNAME:AEST\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19701004T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU\r\nTZOFFSETFROM:+1000\r\nTZOFFSETTO:+1100\r\nTZNAME:AEDT\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE`,
  'Australia/Melbourne': `BEGIN:VTIMEZONE\r\nTZID:Australia/Melbourne\r\nBEGIN:STANDARD\r\nDTSTART:19700405T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU\r\nTZOFFSETFROM:+1100\r\nTZOFFSETTO:+1000\r\nTZNAME:AEST\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19701004T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU\r\nTZOFFSETFROM:+1000\r\nTZOFFSETTO:+1100\r\nTZNAME:AEDT\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE`,
  'Australia/Hobart': `BEGIN:VTIMEZONE\r\nTZID:Australia/Hobart\r\nBEGIN:STANDARD\r\nDTSTART:19700405T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU\r\nTZOFFSETFROM:+1100\r\nTZOFFSETTO:+1000\r\nTZNAME:AEST\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19701004T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU\r\nTZOFFSETFROM:+1000\r\nTZOFFSETTO:+1100\r\nTZNAME:AEDT\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE`,
  'Australia/Adelaide': `BEGIN:VTIMEZONE\r\nTZID:Australia/Adelaide\r\nBEGIN:STANDARD\r\nDTSTART:19700405T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU\r\nTZOFFSETFROM:+1030\r\nTZOFFSETTO:+0930\r\nTZNAME:ACST\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19701004T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU\r\nTZOFFSETFROM:+0930\r\nTZOFFSETTO:+1030\r\nTZNAME:ACDT\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE`,
  'Australia/Brisbane': `BEGIN:VTIMEZONE\r\nTZID:Australia/Brisbane\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+1000\r\nTZOFFSETTO:+1000\r\nTZNAME:AEST\r\nEND:STANDARD\r\nEND:VTIMEZONE`,
  'Australia/Perth': `BEGIN:VTIMEZONE\r\nTZID:Australia/Perth\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0800\r\nTZOFFSETTO:+0800\r\nTZNAME:AWST\r\nEND:STANDARD\r\nEND:VTIMEZONE`,
  'Australia/Darwin': `BEGIN:VTIMEZONE\r\nTZID:Australia/Darwin\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0930\r\nTZOFFSETTO:+0930\r\nTZNAME:ACST\r\nEND:STANDARD\r\nEND:VTIMEZONE`,
}

function vtimezoneBlocks(events: IcsEvent[]): string[] {
  const seen = new Set<string>()
  const blocks: string[] = []
  for (const ev of events) {
    const tz = cityDef(ev.city).tz
    if (seen.has(tz)) continue
    seen.add(tz)
    const block = AU_ZONES[tz]
    if (block) blocks.push(...block.split('\r\n'))
  }
  return blocks
}

/** Calendar file for saved events. Times stay in the event city's timezone. No live availability. */
export function eventsToIcs(events: IcsEvent[], opts: { calendarName?: string; stamp?: Date } = {}): string {
  const stamp = (opts.stamp ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//VibePeep//My VibePeep//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${icsEscape(opts.calendarName ?? 'My VibePeep')}`,
    ...vtimezoneBlocks(events),
  ]
  for (const ev of events) {
    const startKey = dateKey(ev.date)
    const endKey = dateKey(ev.endDate ?? ev.date)
    const tz = cityDef(ev.city).tz
    const startClock = icsClock(ev.time)
    const endClock = icsClock(ev.endTime)
    const start = startClock?.hm ?? null
    const end = endClock?.hm ?? null
    const startDay = shiftDayKey(startKey, startClock?.dayShift ?? 0)
    let endDay = shiftDayKey(endKey, endClock?.dayShift ?? 0)
    const dtStart = start ? `DTSTART;TZID=${tz}:${startDay}T${start.replace(':', '')}00` : `DTSTART;VALUE=DATE:${startDay}`
    let dtEnd: string
    // A 24:00 start shifts the start a day later than the listed end day;
    // never let the end day sit before the start day.
    if (endDay < startDay) endDay = startDay
    if (start && end && endDay === startDay && end < start) {
      endDay = shiftDayKey(endDay, 1)
    }
    if (start && end && end !== '23:59') dtEnd = `DTEND;TZID=${tz}:${endDay}T${end.replace(':', '')}00`
    else if (start) dtEnd = ''
    else {
      dtEnd = `DTEND;VALUE=DATE:${shiftDayKey(endKey, 1)}`
    }
    lines.push(
      'BEGIN:VEVENT',
      `UID:${icsEscape(ev.id)}@vibepeep`,
      `DTSTAMP:${stamp}`,
      dtStart,
      ...(dtEnd ? [dtEnd] : []),
      `SUMMARY:${icsEscape(ev.title)}`,
      `LOCATION:${icsEscape([ev.venueName, ev.city].filter(Boolean).join(', '))}`,
      ...(ev.url ? [`URL:${icsEscape(ev.url)}`] : []),
      'END:VEVENT',
    )
  }
  lines.push('END:VCALENDAR')
  return lines.map(foldIcsLine).join('\r\n') + '\r\n'
}

export const ITINERARY_ICS_FILENAME = 'vibepeep-itinerary.ics'
export const SAVED_ICS_FILENAME = 'vibepeep-saved.ics'
