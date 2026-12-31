/**
 * Guest collection judging transport (RED 793 H4): identity is
 * carried by raw index, never by collection id, so duplicate ids
 * and oversized slices reassemble exactly. Oversized names and
 * event fields are truncated to the judge door's caps for
 * transport — one huge snapshot can no longer 413 the list.
 */

export type JudgeEvent = {
  id: string
  title: string
  date: string
  time: string | null
  venueName: string
  suburb: string | null
  city?: string | null
  category?: string | null
  imageUrl?: string | null
  isFree?: boolean
  price?: string | null
  href?: string | null
  [key: string]: unknown
}

export type JudgeCollection = {
  id: string
  name: string
  events: JudgeEvent[]
  updatedAt: number
}

export type JudgePart = {
  rawIndex: number
  collection: JudgeCollection
}

const MAX_PART_COLLECTIONS = 90
const MAX_PART_EVENTS = 450
const MAX_PART_BYTES = 230_000

const byteLen = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length
const sliceStr = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null)

function transportEvent(ev: JudgeEvent): JudgeEvent {
  return {
    id: typeof ev.id === 'string' && /^[\w-]{1,128}$/.test(ev.id) ? ev.id : 'invalid-snapshot',
    title: sliceStr(ev.title, 300) ?? '',
    date: typeof ev.date === 'string' ? ev.date.slice(0, 10) : '1970-01-01',
    time: sliceStr(ev.time, 5),
    venueName: sliceStr(ev.venueName, 200) ?? '',
    suburb: sliceStr(ev.suburb, 120),
    city: sliceStr(ev.city, 80),
    category: sliceStr(ev.category, 80),
    imageUrl: null,
    isFree: ev.isFree === true,
    price: sliceStr(ev.price, 80),
    href: null,
  }
}

function transportCollection(raw: JudgeCollection, rawIndex: number, events: JudgeEvent[]): JudgeCollection {
  return {
    // Placeholder id: duplicate or over-long stored ids cannot
    // collide or truncate on the wire; identity is rawIndex.
    id: `judge-${rawIndex}`,
    name: (typeof raw.name === 'string' && raw.name.trim() ? raw.name : 'Collection').slice(0, 80),
    events: events.map(transportEvent),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
  }
}

/** Chunk raw collections into judge-door-sized parts, identity-tagged.
 * Linear (RED 795 H4): each event is transported and measured
 * once; slice/part byte totals are cumulative, never re-serialised. */
export function planJudgeParts(raw: JudgeCollection[]): JudgePart[][] {
  const parts: JudgePart[][] = []
  let part: JudgePart[] = []
  let partEvents = 0
  let partBytes = 2
  const flush = () => { if (part.length) { parts.push(part); part = []; partEvents = 0; partBytes = 2 } }
  for (let rawIndex = 0; rawIndex < raw.length; rawIndex++) {
    const collection = raw[rawIndex]
    const events = Array.isArray(collection.events) ? collection.events : []
    const transported = events.map(transportEvent)
    const overhead = byteLen(transportCollection(collection, rawIndex, []))
    const slices: JudgeCollection[] = []
    let slice: JudgeEvent[] = []
    let sliceBytes = overhead
    transported.forEach((ev) => {
      const evBytes = byteLen(ev) + 1
      if (slice.length && (slice.length >= MAX_PART_EVENTS || sliceBytes + evBytes > MAX_PART_BYTES)) {
        slices.push({ ...transportCollection(collection, rawIndex, []), events: slice })
        slice = []; sliceBytes = overhead
      }
      slice.push(ev); sliceBytes += evBytes
    })
    if (slice.length || !events.length) slices.push({ ...transportCollection(collection, rawIndex, []), events: slice })
    for (const sliced of slices) {
      const entryBytes = byteLen(sliced) + 1
      if (part.length && (part.length >= MAX_PART_COLLECTIONS
        || partEvents + sliced.events.length > MAX_PART_EVENTS
        || partBytes + entryBytes > MAX_PART_BYTES)) flush()
      part.push({ rawIndex, collection: sliced })
      partEvents += sliced.events.length
      partBytes += entryBytes
    }
  }
  flush()
  return parts
}

export type JudgeFetch = (input: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean
  status: number
  headers: { get: (name: string) => string | null }
  json: () => Promise<unknown>
}>

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Judge every raw collection. Returns judged collections in raw
 * order with raw ids restored and dropped/invalid events
 * tombstoned, or null when the judge door is unavailable (the
 * caller hides rather than painting raw snapshots).
 */
export async function judgeGuestCollections(
  raw: JudgeCollection[],
  fetchImpl: JudgeFetch = fetch as never,
  sleepImpl: (ms: number) => Promise<unknown> = sleep,
  randomImpl: () => number = Math.random,
): Promise<{ judged: JudgeCollection[]; dropped: number } | null> {
  // Aggregate wait budget (RED 795 H4): retries and 413 splits
  // share one total, so a hostile Retry-After cannot park the
  // guest list for many minutes across attempts.
  const budget = { waitedMs: 0, maxWaitMs: 120_000 }
  const judgePart = async (part: JudgePart[], attempt = 0): Promise<JudgeCollection[] | null> => {
    const res = await fetchImpl('/api/collections/judge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collections: part.map((p) => p.collection) }),
    }).catch(() => null)
    if ((!res || res.status === 429 || res.status === 503) && attempt < 8) {
      // Minute-window backoff with jitter (RED 793 H4): honour
      // Retry-After in full (the judge limit window is a
      // minute), jittered so tabs/clients do not retry in
      // lockstep; network failures back off exponentially.
      const retryRaw = res ? res.headers.get('retry-after') : null
      const retrySec = retryRaw && /^\d+$/.test(retryRaw.trim())
        ? Number(retryRaw.trim())
        : retryRaw && !Number.isNaN(Date.parse(retryRaw))
          ? Math.max(0, Math.ceil((Date.parse(retryRaw) - Date.now()) / 1000))
          : NaN
      const base = Number.isFinite(retrySec) && retrySec > 0
        ? Math.min(retrySec, 65) * 1000
        : Math.min(500 * 2 ** attempt, 30_000)
      // Cap includes jitter (RED 796 Low): the wait never
      // exceeds 65s however the jitter lands.
      const wait = Math.min(base + Math.floor(randomImpl() * 1000), 65_000)
      if (budget.waitedMs + wait > budget.maxWaitMs) return null
      budget.waitedMs += wait
      await sleepImpl(wait)
      return judgePart(part, attempt + 1)
    }
    if (res?.status === 413) {
      if (part.length > 1) {
        const mid = Math.ceil(part.length / 2)
        const left = await judgePart(part.slice(0, mid))
        if (!left) return null
        const right = await judgePart(part.slice(mid))
        return right ? [...left, ...right] : null
      }
      const only = part[0]
      if (only.collection.events.length > 1) {
        const mid = Math.ceil(only.collection.events.length / 2)
        const left = await judgePart([{ ...only, collection: { ...only.collection, events: only.collection.events.slice(0, mid) } }])
        if (!left) return null
        const right = await judgePart([{ ...only, collection: { ...only.collection, events: only.collection.events.slice(mid) } }])
        return right ? [...left, ...right] : null
      }
      return null
    }
    if (!res?.ok) return null
    const data = await res.json().catch(() => null) as {
      available?: boolean
      collections?: JudgeCollection[]
      droppedCollections?: number
      invalidEvents?: number
    } | null
    if (!data?.available || !Array.isArray(data.collections)) return null
    // Alignment signal (RED 793 H4/Low): a short answer is a
    // failed judge, never a shifted list.
    if (data.collections.length !== part.length || (data.droppedCollections ?? 0) > 0) return null
    // Identity verify (RED 795 H4): every judged collection
    // must carry the placeholder id it was sent with.
    if (data.collections.some((c, i) => c.id !== part[i].collection.id)) return null
    return data.collections
  }

  const byRaw = new Map<number, JudgeCollection>()
  let dropped = 0
  for (const part of planJudgeParts(raw)) {
    const judgedPart = await judgePart(part)
    if (!judgedPart) return null
    part.forEach((entry, i) => {
      const judged = judgedPart[i]
      const prior = byRaw.get(entry.rawIndex)
      if (prior) prior.events = [...prior.events, ...judged.events]
      else byRaw.set(entry.rawIndex, { ...judged, events: [...judged.events] })
    })
  }
  const judged: JudgeCollection[] = []
  for (let rawIndex = 0; rawIndex < raw.length; rawIndex++) {
    const collection = raw[rawIndex]
    const answer = byRaw.get(rawIndex)
    const rawEvents = Array.isArray(collection.events) ? collection.events : []
    if (!answer) {
      dropped += rawEvents.length
      judged.push({
        id: collection.id, name: 'Collection', updatedAt: collection.updatedAt ?? 0,
        events: rawEvents.map((ev) => tombstoneEvent(ev)),
      })
      continue
    }
    // Restore raw event ids only where identity verifies
    // (RED 795 H4): the judged sequence must carry the
    // transport id sent for each position, or a known
    // invalid/held placeholder (tombstoned in place). Any
    // other id is a misaligned answer and fails closed.
    if (answer.events.length !== rawEvents.length) return null
    const events: JudgeEvent[] = []
    for (let i = 0; i < rawEvents.length; i++) {
      const ev = rawEvents[i]
      const judgedEvent = answer.events[i]
      const expected = transportEvent(ev).id
      if (judgedEvent.id === 'invalid-snapshot' || judgedEvent.id === 'held-back-snapshot') {
        dropped += 1
        events.push(tombstoneEvent(ev))
      } else if (judgedEvent.id === expected) {
        events.push({ ...judgedEvent, id: ev.id })
      } else return null
    }
    judged.push({ ...answer, id: collection.id, events })
  }
  return { judged, dropped }
}

function tombstoneEvent(ev: JudgeEvent): JudgeEvent {
  return {
    id: ev.id,
    title: 'Listing no longer available',
    date: typeof ev.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ev.date) ? ev.date : '1970-01-01',
    time: null, venueName: '', suburb: null, city: null, category: null,
    imageUrl: null, isFree: false, price: null, href: null,
  }
}
