/**
 * Per-day schedules stated in an event description.
 *
 * Some sources flatten a multi-day run into one structured span ("3–5 Dec ·
 * 8 AM–5 PM") while the description body states the real per-day times
 * ("Thursday 3 Dec: 2pm–5pm / Friday 4 Dec: 8am–5pm / Saturday 5 Dec:
 * 8am–5pm"). Ingest used to trust the span, so the first day inherited
 * another day's start time and the remaining days never existed.
 *
 * The rule here is split only on an exact match, and never guess:
 *  - the structured span must cover more than one day;
 *  - the description must state one entry per span day — weekday, date and
 *    a single time range — covering every day of the span, no more, no less;
 *  - each stated weekday must agree with its date;
 *  - the structured start time must be one of the stated start times, and
 *    the structured end time must be the last day's stated end time, so the
 *    prose schedule is anchored to the same run the source described;
 *  - the text must contain no time range beyond the entries' own ranges:
 *    a range the entry grammar cannot use (overnight, ambiguous, chained),
 *    a range in wording of its own (a continuation line, an early-entry
 *    note, hours written against a numeric date), attributed or not —
 *    any of them means a day may hold more than the split says. There is
 *    no structural way to tell a second session from an amenity's hours,
 *    so both refuse the split and take the flag instead.
 * Anything schedule-like that fails those checks is a partial match: the
 * caller keeps the structured span and the row is flagged for a human.
 * A false split is a wrong listing; a missed split is a flag. Only the
 * first is unacceptable.
 */

export type DaySession = { date: string; start: string; end: string }

export type SpanParts = {
  startDate: string
  startTime?: string | null
  endDate?: string | null
  endTime?: string | null
}

export type ScheduleEntry = {
  /** 0 = Sunday, matching Date.getUTCDay. */
  weekday: number
  day: number
  month: number
  year: number | null
  /** HH:MM, 24-hour. */
  start: string
  /** HH:MM, 24-hour. */
  end: string
  /** The entry shares its line with a time range that is not itself an entry. */
  multiRange: boolean
}

const MONTH_TOKEN =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
}

const WEEKDAY_TOKEN =
  'mon(?:day)?|tue(?:sday|s)?|wed(?:nesday)?|thu(?:rsday|rs|r)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?'

const WEEKDAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }

const TZ_TOKEN = String.raw`(?:AEST|AEDT|ACST|ACDT|AWST|WST|CST|EST|NZST|NZDT|UTC|GMT)`
/** A zone suffix on a time: "(UTC+11:00)", "UTC+11", "AEST", "(AEST)". */
const TZ_SUFFIX = String.raw`(?:\s*\(\s*UTC[+-]\d{1,2}(?::\d{2})?\s*\)|\s*UTC[+-]\d{1,2}(?::\d{2})?|\s*\(?${TZ_TOKEN}\)?)?`
const TIME_TOKEN = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?${TZ_SUFFIX}`
/** Range separators as they arrive from word processors and PDF paste, not just plain text. */
const RANGE_SEPARATOR = String.raw`(?:[-~\u2010\u2011\u2012\u2013\u2014\u2015\u2212]|\bto\b|\buntil\b|\btill\b|\bthrough\b)`
const RANGE_TOKEN = String.raw`${TIME_TOKEN}\s*${RANGE_SEPARATOR}\s*${TIME_TOKEN}`
const DATE_TOKEN = String.raw`(?:(\d{1,2})(?:st|nd|rd|th)?[\s,]+(${MONTH_TOKEN})(?![a-z])|(${MONTH_TOKEN})(?![a-z])[\s,]+(\d{1,2})(?:st|nd|rd|th)?)(?:[\s,]+(20\d{2}))?`
const FILLER = String.raw`[\s,:\-–—·•]*`

const ENTRY_RE = new RegExp(
  String.raw`\b(${WEEKDAY_TOKEN})(?![a-z])[\s,]+${DATE_TOKEN}${FILLER}${RANGE_TOKEN}`,
  'gi',
)
const DATED_RANGE_RE = new RegExp(String.raw`${DATE_TOKEN}${FILLER}${RANGE_TOKEN}`, 'gi')
const RANGE_RE = new RegExp(RANGE_TOKEN, 'gi')

/**
 * A time in a format the entry grammar does not take — dot-separated,
 * seconds, single-digit minutes — seen only so such ranges can refuse a
 * split and count toward a flag. Never used to construct a session.
 */
const LOOSE_TIME_TOKEN = String.raw`(?:\d{1,2}\s*o['’]?\s?clock|noon|midday|midnight|\d{1,2}(?:[:.]\d{1,2}){1,2}\s*(?:am|pm|a\.m\.|p\.m\.)?|\d{1,2}\s*(?:am|pm|a\.m\.|p\.m\.))${TZ_SUFFIX}`
const LOOSE_RANGE_TOKEN = String.raw`${LOOSE_TIME_TOKEN}\s*${RANGE_SEPARATOR}\s*${LOOSE_TIME_TOKEN}`
const DATED_LOOSE_RANGE_RE = new RegExp(String.raw`${DATE_TOKEN}${FILLER}${LOOSE_RANGE_TOKEN}`, 'gi')
/** A gap word, punctuation and all ("incl.", "e.g.", "early-morning"). */
const GAP_WORD = String.raw`[A-Za-z]+(?:[.'’-][A-Za-z]+)*\.?`
/** A range with words between its first time and its separator ("6am Sydney time – 7am"). */
const GAP_RANGE_TOKEN = String.raw`${LOOSE_TIME_TOKEN}\s+(?:${GAP_WORD}\s+){0,3}${RANGE_SEPARATOR}\s*${LOOSE_TIME_TOKEN}`
/** A "between 6am and 7am" range: no separator token, the words are the range. */
const BETWEEN_RANGE_TOKEN = String.raw`\bbetween\s+(?:${TIME_TOKEN}|${LOOSE_TIME_TOKEN})\s+and\s+(?:${TIME_TOKEN}|${LOOSE_TIME_TOKEN})`
const BETWEEN_RANGE_RE = new RegExp(BETWEEN_RANGE_TOKEN, 'gi')

type RawTime = { hour: number; minute: number; meridiem: 'am' | 'pm' | null }

function rawTime(hourText: string, minuteText: string | undefined, meridiemText: string | undefined): RawTime | null {
  const hour = Number(hourText)
  const minute = minuteText ? Number(minuteText) : 0
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute > 59) return null
  const meridiem = meridiemText ? (meridiemText.toLowerCase().startsWith('a') ? 'am' : 'pm') : null
  if (meridiem) {
    if (hour < 1 || hour > 12) return null
  } else if (hour > 23) return null
  return { hour, minute, meridiem }
}

function withMeridiem(time: RawTime, meridiem: 'am' | 'pm'): number {
  const hour = time.hour % 12
  return (meridiem === 'pm' ? hour + 12 : hour) * 60 + time.minute
}

function flip(meridiem: 'am' | 'pm'): 'am' | 'pm' {
  return meridiem === 'am' ? 'pm' : 'am'
}

/** Resolve a stated range to minutes after midnight, or null when the statement is ambiguous. */
function resolveRange(a: RawTime, b: RawTime): { start: number; end: number } | null {
  let start: number
  let end: number
  if (a.meridiem && b.meridiem) {
    start = withMeridiem(a, a.meridiem)
    end = withMeridiem(b, b.meridiem)
  } else if (b.meridiem) {
    // "2–5pm": the stated meridiem belongs to the end; the start shares it
    // unless that puts the start after the end ("11–1pm" is 11am–1pm).
    end = withMeridiem(b, b.meridiem)
    start = withMeridiem(a, b.meridiem)
    if (start >= end) start = withMeridiem(a, flip(b.meridiem))
  } else if (a.meridiem) {
    start = withMeridiem(a, a.meridiem)
    end = withMeridiem(b, a.meridiem)
    if (end <= start) end = withMeridiem(b, flip(a.meridiem))
  } else {
    // No meridiem anywhere: only an unambiguous 24-hour reading counts.
    // A bare "8–5" could be either convention and is never split on.
    if (a.hour <= 12 && b.hour <= 12) return null
    start = a.hour * 60 + a.minute
    end = b.hour * 60 + b.minute
  }
  if (end <= start) return null
  if (end - start > 16 * 60) return null
  return { start, end }
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

function monthNumber(token: string): number | null {
  const key = token.toLowerCase()
  return MONTHS[key] ?? MONTHS[key.slice(0, 3)] ?? MONTHS[key.slice(0, 4)] ?? null
}

function weekdayNumber(token: string): number | null {
  return WEEKDAYS[token.toLowerCase().slice(0, 3)] ?? null
}

function countMatches(re: RegExp, text: string): number {
  re.lastIndex = 0
  let count = 0
  while (re.exec(text)) count++
  return count
}

const NAMED_ENTITIES: Record<string, string> = {
  ndash: '\u2013', mdash: '\u2014', minus: '\u2212', nbsp: ' ', ensp: '\u2002', emsp: '\u2003',
  thinsp: '\u2009', hairsp: '\u200a', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
}

/** A tag, not a "<" in prose: it must open with a letter, "/" or "!"/"?", and a quoted attribute may contain ">". The plain fallback covers attributes whose quotes a decoded entity unbalanced. */
const TAG_RE = /<\/?[a-zA-Z!?](?:[^>"']|"[^"]*"|'[^']*')*>|<\/?[a-zA-Z!?][^>]*>/g

/**
 * The text as the schedule grammar reads it: HTML entities decoded
 * (repeatedly, so double-encoded copy resolves; semicolons optional, as
 * browsers accept) and tags dropped, so a range written "6am&ndash;7am"
 * or "6am<br>–<br>7am" is the same statement as "6am–7am". Source copy
 * arrives in all of these shapes; the grammar should not have to care.
 */
function scheduleText(text: string): string {
  let out = text
  for (let pass = 0; pass < 3; pass++) {
    const decoded = out
      .replace(/&#(\d+);?/g, (_, code: string) => String.fromCharCode(Number(code)))
      .replace(/&#x([0-9a-f]+);?/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
      .replace(/&([a-z]+);?/gi, (whole, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? whole)
    if (decoded === out) break
    out = decoded
  }
  return out.replace(TAG_RE, '')
}

/**
 * Every strict schedule entry in the text: weekday + date + one time range.
 * Identical repeats are kept (callers dedupe); a line carrying a further
 * range that is not itself an entry marks its entries multiRange, because
 * the day then states more than the one session the entry claims.
 */
export function findScheduleEntries(text: string | null | undefined): ScheduleEntry[] {
  if (!text) return []
  const source = scheduleText(text)
  const found: { entry: ScheduleEntry; line: string }[] = []
  ENTRY_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ENTRY_RE.exec(source))) {
    const weekday = weekdayNumber(match[1])
    const day = Number(match[2] ?? match[5])
    const month = monthNumber(match[3] ?? match[4])
    const year = match[6] ? Number(match[6]) : null
    const a = rawTime(match[7], match[8], match[9])
    const b = rawTime(match[10], match[11], match[12])
    if (weekday == null || !month || !Number.isFinite(day) || day < 1 || day > 31 || !a || !b) continue
    const range = resolveRange(a, b)
    if (!range) continue
    const lineStart = source.lastIndexOf('\n', match.index) + 1
    const lineEnd = source.indexOf('\n', match.index)
    const line = source.slice(lineStart, lineEnd < 0 ? source.length : lineEnd)
    found.push({
      entry: { weekday, day, month, year, start: hhmm(range.start), end: hhmm(range.end), multiRange: false },
      line,
    })
  }
  for (const row of found) {
    const ranges = countMatches(RANGE_RE, row.line)
    const entries = countMatches(ENTRY_RE, row.line)
    if (ranges > entries) row.entry.multiRange = true
  }
  return found.map((row) => row.entry)
}

/** A dated range with a word or two between the date and the range ("3 Dec doors: 2pm–5pm"), or a gap inside the range itself. */
const DATED_WORD_RANGE_RE = new RegExp(
  String.raw`${DATE_TOKEN}[\s,:\-–—·•]*(?:[A-Za-z]+[\s,:\-–—·•]+){0,3}?(?:${RANGE_TOKEN}|${LOOSE_RANGE_TOKEN}|${GAP_RANGE_TOKEN}|${BETWEEN_RANGE_TOKEN})`,
  'gi',
)
/** A range stated against a numeric date ("5/12: 8am–12pm"). */
const DATED_NUMERIC_RANGE_RE = new RegExp(
  String.raw`\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?${FILLER}(?:${RANGE_TOKEN}|${LOOSE_RANGE_TOKEN})`,
  'gi',
)
/** A range stated against a festival day number ("Day 2: 8am–5pm", "Day Two: 8am–5pm") — no calendar date, still a schedule attempt. */
const DAY_NUMBER_RANGE_RE = new RegExp(
  String.raw`\bday\s+(?:\d{1,2}|one|two|three|four|five|six|seven)\b${FILLER}(?:${RANGE_TOKEN}|${LOOSE_RANGE_TOKEN})`,
  'gi',
)

/** Date + time-range statements, weekday or not. Two or more read as a per-day schedule attempt. */
export function countDatedRanges(text: string | null | undefined): number {
  if (!text) return 0
  const source = scheduleText(text)
  const spans: [number, number][] = []
  for (const re of [DATED_RANGE_RE, DATED_LOOSE_RANGE_RE, DATED_WORD_RANGE_RE, DATED_NUMERIC_RANGE_RE, DAY_NUMBER_RANGE_RE]) {
    re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(source))) spans.push([match.index, match.index + match[0].length])
  }
  spans.sort((a, b) => a[0] - b[0])
  let count = 0
  let coveredUntil = -1
  for (const [start, end] of spans) {
    if (start < coveredUntil) continue
    coveredUntil = end
    count++
  }
  return count
}

function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)
}

function weekdayOfYmd(ymd: string): number {
  return new Date(`${ymd}T00:00:00Z`).getUTCDay()
}

function normClock(value: string | null | undefined): string | null {
  if (!value) return null
  const match = value.trim().match(/^(\d{1,2}):(\d{2})/)
  if (!match) return null
  return `${match[1].padStart(2, '0')}:${match[2]}`
}

/**
 * The per-day sessions a description states for a structured span, or null
 * unless the match is exact: one entry per span day, weekdays agreeing,
 * structured start and end times anchoring the schedule to the same run.
 */
export function splitScheduleForSpan(text: string | null | undefined, span: SpanParts): DaySession[] | null {
  if (!text || !span.endDate || span.endDate <= span.startDate) return null
  // A span ending at midnight closes the day before; it does not add a day.
  let lastDate = span.endDate
  let endAnchor = normClock(span.endTime)
  if (endAnchor === '00:00') {
    lastDate = addDaysYmd(span.endDate, -1)
    endAnchor = null
  }
  if (lastDate <= span.startDate) return null
  const count = daysBetween(span.startDate, lastDate) + 1
  if (count < 2 || count > 31) return null
  const days: string[] = []
  for (let i = 0; i < count; i++) days.push(addDaysYmd(span.startDate, i))

  const entries = findScheduleEntries(text)
  if (!entries.length) return null
  if (entries.some((entry) => entry.multiRange)) return null

  const byDay = new Map<string, ScheduleEntry>()
  for (const entry of entries) {
    const matches = days.filter((ymd) => {
      const [year, month, day] = ymd.split('-').map(Number)
      return month === entry.month && day === entry.day && (entry.year == null || year === entry.year)
    })
    if (matches.length !== 1) return null
    const ymd = matches[0]
    if (weekdayOfYmd(ymd) !== entry.weekday) return null
    const existing = byDay.get(ymd)
    if (existing) {
      if (existing.start !== entry.start || existing.end !== entry.end) return null
      continue
    }
    byDay.set(ymd, entry)
  }
  if (byDay.size !== days.length) return null

  const startAnchor = normClock(span.startTime)
  if (startAnchor && ![...byDay.values()].some((entry) => entry.start === startAnchor)) return null
  if (endAnchor && byDay.get(lastDate)?.end !== endAnchor) return null

  const sessions = days.map((date) => {
    const entry = byDay.get(date)!
    return { date, start: entry.start, end: entry.end }
  })
  if (hasUnaccountedRange(text, sessions)) return null
  return sessions
}

/** Any range at all beyond the strict grammar's own, in a loose format. */
const REMAINDER_RANGE_RE = new RegExp(LOOSE_RANGE_TOKEN, 'gi')
const LOOSE_TIME_RE = new RegExp(LOOSE_TIME_TOKEN, 'gi')
const SEPARATOR_RE = new RegExp(RANGE_SEPARATOR, 'gi')

/** Words whose trailing period is an abbreviation, not a sentence break ("incl.", "e.g.", "approx.", "Dr."). */
const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'approx', 'etc', 'dr', 'st', 'vs', 'u.s', 'u.s.a', 'a.m', 'p.m', 'est',
  'incl', 'mr', 'mrs', 'ms', 'sr', 'jr', 'prof', 'ltd', 'pty', 'inc', 'corp', 'co',
  'dept', 'govt', 'hrs', 'mins', 'ave', 'rd', 'mt', 'assoc', 'univ', 'fig', 'vol', 'no',
  'hwy', 'cres', 'pde', 'blvd', 'bldg', 'fwy', 'esp', 'tce', 'ln', 'ct', 'pl', 'sq', 'drve', 'cl', 'cct', 'prom',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
])

/**
 * True when the gap rest[from..to] contains a real sentence break. A
 * period is not a break when its word is a known abbreviation, a lone
 * initial, or a short capitalised form — the shape of the abbreviations
 * copy invents faster than any list (Hwy., Cres., AEST.). The word is
 * read from the text before the gap too: a zone suffix consumed by the
 * time token ("6am AEST.") leaves the gap starting at the period.
 * "!" and "?" always break.
 */
function hasSentenceBreak(rest: string, from: number, to: number): boolean {
  const gap = rest.slice(from, to)
  const re = /[.!?](\s|$)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(gap))) {
    if (match[0][0] !== '.') return true
    const wordMatch = rest.slice(0, from + match.index).match(/([A-Za-z](?:[A-Za-z.]*[A-Za-z])?)$/)
    const word = wordMatch ? wordMatch[1] : ''
    const lower = word.toLowerCase()
    if (word && (ABBREVIATIONS.has(lower) || /^[a-z]$/.test(lower))) continue
    const core = word.replace(/\./g, '')
    if (core.length <= 4 && /^[A-Z]/.test(core)) continue
    return true
  }
  return false
}

/**
 * A range whose parts are separated by prose: a separator whose nearest
 * time on each side shares its line, or its sentence when the parts
 * straddle a line break ("6am in the early morning before the doors
 * open for the general public – 7am", "6am incl. GST – 7am", "6am – the
 * early morning session for members and bargain hunters alike 7am").
 * No word pattern enumerates these shapes, no character cap survives
 * long-winded copy, and a punctuation test cannot tell an abbreviation
 * from a sentence break — the line is the boundary that can be trusted.
 */
function hasWindowedRange(rest: string): boolean {
  const times: { start: number; end: number }[] = []
  LOOSE_TIME_RE.lastIndex = 0
  let timeMatch: RegExpExecArray | null
  while ((timeMatch = LOOSE_TIME_RE.exec(rest))) {
    times.push({ start: timeMatch.index, end: timeMatch.index + timeMatch[0].length })
  }
  if (times.length < 2) return false
  const sameLine = (from: number, to: number) => !rest.slice(from, to).includes('\n')
  const sameSentence = (from: number, to: number) => !hasSentenceBreak(rest, from, to)
  SEPARATOR_RE.lastIndex = 0
  let sepMatch: RegExpExecArray | null
  while ((sepMatch = SEPARATOR_RE.exec(rest))) {
    const sepStart = sepMatch.index
    const sepEnd = sepStart + sepMatch[0].length
    const before = [...times].reverse().find((t) => t.end <= sepStart)
    const after = times.find((t) => t.start >= sepEnd)
    if (!before || !after) continue
    if (sameLine(before.end, sepStart) && sameLine(sepEnd, after.start)) return true
    if (sameSentence(before.end, sepStart) && sameSentence(sepEnd, after.start)) return true
  }
  return false
}
/** A range chained straight onto the end of another ("8am–5pm–9pm", "8am–5pm––9pm", spaced-out chains). */
const CHAIN_TAIL_RE = new RegExp(String.raw`^\s*(?:${RANGE_SEPARATOR}\s*)+\d{1,2}`)
/** A chain tail that starts the next line instead ("–9pm", "to 9pm", "(then –9pm late)"). */
const NEXT_LINE_CHAIN_RE = new RegExp(String.raw`^\s*\(?\s*(?:then\s+)?(?:${RANGE_SEPARATOR}\s*)+\d{1,2}`, 'i')

/**
 * True when the text states a time range the accepted sessions do not
 * cover. The entry checks above only ever see statements the grammar can
 * use; a second session for a day escapes them when its range is one the
 * grammar rejects (overnight, over-long, ambiguous), when wording sits
 * between its date and its range, when it is written against a numeric
 * date or in a format the grammar does not take, or when it trails an
 * entry as a continuation. The split is refused in every such case: the
 * text may contain no range beyond the entries' own.
 */
function hasUnaccountedRange(text: string, sessions: DaySession[]): boolean {
  const source = scheduleText(text)
  const accepted = new Set(sessions.map((s) => `${s.date}|${s.start}|${s.end}`))
  ENTRY_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ENTRY_RE.exec(source))) {
    const day = Number(match[2] ?? match[5])
    const month = monthNumber(match[3] ?? match[4])
    const year = match[6] ? Number(match[6]) : null
    const a = rawTime(match[7], match[8], match[9])
    const b = rawTime(match[10], match[11], match[12])
    const range = a && b ? resolveRange(a, b) : null
    if (!month || !Number.isFinite(day) || day < 1 || day > 31 || !range) return true
    const session = sessions.find((s) => {
      const [y, m, d] = s.date.split('-').map(Number)
      return m === month && d === day && (year == null || y === year)
    })
    if (!session || !accepted.has(`${session.date}|${hhmm(range.start)}|${hhmm(range.end)}`)) return true
    const lineEnd = source.indexOf('\n', match.index + match[0].length)
    const remainder = source.slice(match.index + match[0].length, lineEnd < 0 ? source.length : lineEnd)
    if (CHAIN_TAIL_RE.test(remainder)) return true
    if (lineEnd >= 0) {
      const nextLineEnd = source.indexOf('\n', lineEnd + 1)
      const nextLine = source.slice(lineEnd + 1, nextLineEnd < 0 ? source.length : nextLineEnd)
      if (NEXT_LINE_CHAIN_RE.test(nextLine)) return true
    }
  }
  // Blank out every strict statement and inspect what remains: any range
  // at all — a session, an amenity's hours, an early-entry note — is one
  // the split does not capture.
  const rest = source.replace(ENTRY_RE, ' ')
  return countMatches(RANGE_RE, rest) + countMatches(REMAINDER_RANGE_RE, rest) + countMatches(BETWEEN_RANGE_RE, rest) > 0 || hasWindowedRange(rest)
}

/**
 * The same split where the span arrives as instants plus the fixed UTC
 * offset the source stated for them. Wall-clock parts are read at that
 * offset; a run crossing a daylight-saving change states two offsets and
 * the end anchor then fails, which resolves to no split, never a wrong one.
 */
export function splitScheduleForInstants(
  text: string | null | undefined,
  start: Date,
  end: Date | null,
  offsetMinutes: number | null,
): { start: Date; end: Date }[] | null {
  if (!end || offsetMinutes == null) return null
  const parts = (instant: Date) => {
    const shifted = new Date(instant.getTime() + offsetMinutes * 60000)
    return { date: shifted.toISOString().slice(0, 10), time: shifted.toISOString().slice(11, 16) }
  }
  const s = parts(start)
  const e = parts(end)
  const sessions = splitScheduleForSpan(text, {
    startDate: s.date,
    startTime: s.time,
    endDate: e.date,
    endTime: e.time,
  })
  if (!sessions) return null
  const at = (ymd: string, clock: string) => {
    const [year, month, day] = ymd.split('-').map(Number)
    const [hour, minute] = clock.split(':').map(Number)
    return new Date(Date.UTC(year, month - 1, day, hour, minute) - offsetMinutes * 60000)
  }
  return sessions.map((session) => ({ start: at(session.date, session.start), end: at(session.date, session.end) }))
}

export type ScheduleConflict = { kind: 'split'; sessions: DaySession[] } | { kind: 'partial' }

/**
 * Judge a stored multi-day row against its own description. 'split' means
 * the description states an exact per-day schedule the stored span flattens
 * (clearly wrong). 'partial' means the description attempts a per-day
 * schedule that cannot be reconciled exactly (ambiguous — a human decides).
 * Null means the description says nothing schedule-like about the span.
 */
export function classifyScheduleConflict(
  text: string | null | undefined,
  stored: SpanParts,
): ScheduleConflict | null {
  if (!text || !stored.endDate || stored.endDate <= stored.startDate) return null
  const sessions = splitScheduleForSpan(text, stored)
  if (sessions) return { kind: 'split', sessions }
  if (findScheduleEntries(text).length) return { kind: 'partial' }
  if (countDatedRanges(text) >= 2) return { kind: 'partial' }
  return null
}
