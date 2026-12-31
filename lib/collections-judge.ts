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

/** Chunk raw collections into judge-door-sized parts, identity-tagged. */
export function planJudgeParts(raw: JudgeCollection[]): JudgePart[][] {
  const parts: JudgePart[][] = []
  let part: JudgePart[] = []
  let partEvents = 0
  const flush = () => { if (part.length) { parts.push(part); part = []; partEvents = 0 } }
  raw.forEach((collection, rawIndex) => {
    const events = Array.isArray(collection.events) ? collection.events : []
    // Slice one collection by events/bytes first.
    const slices: JudgeCollection[] = []
    let slice: JudgeEvent[] = []
    for (const ev of events) {
      const candidate = transportCollection(collection, rawIndex, [...slice, ev])
      if (slice.length && (slice.length >= MAX_PART_EVENTS || byteLen(candidate) > MAX_PART_BYTES)) {
        slices.push(transportCollection(collection, rawIndex, slice))
        slice = []
      }
      slice.push(ev)
    }
    if (slice.length || !events.length) slices.push(transportCollection(collection, rawIndex, slice))
    for (const sliced of slices) {
      const entry = { rawIndex, collection: sliced }
      if (part.length && (part.length >= MAX_PART_COLLECTIONS
        || partEvents + sliced.events.length > MAX_PART_EVENTS
        || byteLen([...part.map((p) => p.collection), sliced]) > MAX_PART_BYTES)) flush()
      part.push(entry)
      partEvents += sliced.events.length
    }
  })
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
      const retryAfter = res ? Number(res.headers.get('retry-after')) : NaN
      const base = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter, 65) * 1000
        : Math.min(500 * 2 ** attempt, 30_000)
      await sleepImpl(base + Math.floor(randomImpl() * 1000))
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
  raw.forEach((collection, rawIndex) => {
    const answer = byRaw.get(rawIndex)
    const rawEvents = Array.isArray(collection.events) ? collection.events : []
    if (!answer) {
      dropped += rawEvents.length
      judged.push({
        id: collection.id, name: 'Collection', updatedAt: collection.updatedAt ?? 0,
        events: rawEvents.map((ev) => tombstoneEvent(ev)),
      })
      return
    }
    // Restore raw event ids positionally; a server-dropped or
    // invalid event tombstones in place, never shifts the rest.
    const events = rawEvents.map((ev, i) => {
      const judgedEvent = answer.events[i]
      if (!judgedEvent) { dropped += 1; return tombstoneEvent(ev) }
      return { ...judgedEvent, id: ev.id }
    })
    if (answer.events.length < rawEvents.length) dropped += rawEvents.length - answer.events.length
    judged.push({ ...answer, id: collection.id, events })
  })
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
