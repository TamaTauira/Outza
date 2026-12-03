const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const AU_DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/

function validIso(iso: string): boolean {
  const match = ISO_DAY.exec(iso)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** dd/mm/yyyy for a stored ISO day. Empty when the value is not a real day. */
export function isoToAu(iso: string): string {
  const day = iso.slice(0, 10)
  if (!validIso(day)) return ''
  const [, year, month, date] = ISO_DAY.exec(day) as RegExpExecArray
  return `${date}/${month}/${year}`
}

/** Parse a typed dd/mm/yyyy (or an already-ISO day) into YYYY-MM-DD. */
export function auToIso(value: string): string | null {
  const text = value.trim()
  if (!text) return null
  if (ISO_DAY.test(text)) return validIso(text) ? text : null
  const match = AU_DAY.exec(text)
  if (!match) return null
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return validIso(iso) ? iso : null
}

/** Format a local calendar day as YYYY-MM-DD (never via toISOString, which is UTC). */
function localIsoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * The weekend on the visitor's own calendar, with exactly the day-of-week
 * semantics of weekendRange in lib/seo (the board's city-timezone version):
 * Sunday is a one-day weekend, Saturday runs Sat–Sun, Friday runs Fri–Sun,
 * and Mon–Thu name the coming Friday–Sunday. This is the fallback for the
 * one filter surface that has no city (the standalone drawer); the board's
 * filter menu passes its city and uses weekendRange itself, so on the
 * board the two Weekend controls compute the identical range. The
 * hand-rolled preset math this replaced ran Sat–Mon on a Saturday, and on
 * a Sunday named the coming Fri–Sun while the board's weekend was the
 * Sunday alone.
 */
export function localWeekendRange(now: Date): { dateFrom: string; dateTo: string } {
  const dow = now.getDay()
  const add = (n: number) => {
    const d = new Date(now)
    d.setDate(now.getDate() + n)
    return d
  }
  if (dow === 0) return { dateFrom: localIsoDay(now), dateTo: localIsoDay(now) }
  if (dow === 6) return { dateFrom: localIsoDay(now), dateTo: localIsoDay(add(1)) }
  if (dow === 5) return { dateFrom: localIsoDay(now), dateTo: localIsoDay(add(2)) }
  const fri = add(5 - dow)
  return { dateFrom: localIsoDay(fri), dateTo: localIsoDay(add(7 - dow)) }
}

/** Mask typed or pasted text into the dd/mm/yyyy shape: digits only, capped at eight, with a slash after the day pair and after the month pair. */
export function maskAuDateInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8)
  let masked = digits
  if (digits.length > 4) masked = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
  else if (digits.length > 2) masked = `${digits.slice(0, 2)}/${digits.slice(2)}`
  if (/\/$/.test(raw) && (digits.length === 2 || digits.length === 4)) return `${masked}/`
  return masked
}

/**
 * Interpret raw field text (typed or pasted) for the date fields: text
 * that already parses as a real date — a dd/mm/yyyy date with or
 * without leading zeros, or an ISO day — normalises to the padded
 * dd/mm/yyyy display with its ISO value; anything else goes through
 * the positional mask, so typed digit streams keep building
 * dd/mm/yyyy and a complete but impossible date (31/02/2026) stays
 * visible in the field with a null ISO.
 */
export function typedAuDate(raw: string): { text: string; iso: string | null } {
  const parsed = auToIso(raw.trim())
  if (parsed) return { text: isoToAu(parsed), iso: parsed }
  const text = maskAuDateInput(raw)
  return { text, iso: auToIso(text) }
}
