const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
    formatters.set(timeZone, fmt)
  }
  return fmt
}

/** Convert a Date to local YYYY-MM-DD and HH:MM in a timezone (client-safe; re-exported by event-store). */
export function toSydneyParts(d: Date, timeZone = 'Australia/Sydney'): { date: string; time: string } {
  // The formatter is built once per timezone and reused: constructing
  // an Intl.DateTimeFormat is one of the most expensive operations in
  // the runtime, and the listing shape calls this per row (isPastEvent
  // alone runs it over every row of every gather — ~46k constructions
  // on one cold guide generation, guide-latency fault phase 4). The
  // cached formatter is the same options object, so the parts it
  // returns are unchanged.
  const parts = formatterFor(timeZone).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` }
}
