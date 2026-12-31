/**
 * Snapshot re-judge (RED #789 M-D): a stored client snapshot
 * (collection, itinerary stop, Together item, export section)
 * is never trusted for its fields. On every read/export it is
 * rebuilt from the live row's public fields, or collapses to a
 * tombstone — pulled/cancelled/duplicate/held-back, and unknown
 * ids (local included) fail closed. Pure: routes fetch rows.
 */
import {
  COMMUNITY_REDACTION_SELECT, PUBLIC_JUDGEMENT_SELECT, redactCommunityPublic,
  savedRowTombstoned, schoolContentTreatment, titleHeldBack,
} from './community-shared'
import { safeHttpUrl } from './safe-url'
import { eventPath } from './seo'

export const SNAPSHOT_EVENT_SELECT = {
  id: true, title: true, date: true, time: true, venueName: true, venueAddress: true,
  suburb: true, city: true, category: true, isFree: true, price: true, imageUrl: true,
  description: true, organiserName: true, latitude: true, longitude: true,
  ...PUBLIC_JUDGEMENT_SELECT, ...COMMUNITY_REDACTION_SELECT,
} as const

export const SNAPSHOT_LOCAL_SELECT = {
  id: true, title: true, description: true, category: true, address: true, suburb: true,
  city: true, startDate: true, startTime: true, priceNote: true, organiserName: true,
  status: true, duplicateOfId: true, expiresAt: true,
} as const

export interface CollectionSnapshot {
  id: string
  title: string
  date: string
  time: string | null
  venueName: string
  suburb: string | null
  city: string | null
  category: string | null
  imageUrl: string | null
  isFree: boolean
  price: string | null
  href: string | null
}

type LiveEvent = {
  id: string; title: string; date: Date; time: string | null; venueName: string
  venueAddress: string | null; suburb: string | null; city: string; category: string
  isFree: boolean; price: string | null; imageUrl: string | null; description: string | null
  organiserName: string | null; latitude: number | null; longitude: number | null
  deletedAt: Date | null; approvalState: string | null; hidden: boolean
  moderationStatus: string | null; status: string | null; duplicateOfId: string | null
  communityKey: string | null; locationVisibility: string | null
  childrenInImage: boolean; imageKidSafe: boolean; communityFlags: string[]
}

type LiveLocal = {
  id: string; title: string; description: string | null; category: string
  address: string | null; suburb: string; city: string; startDate: string
  startTime: string | null; priceNote: string | null; organiserName: string | null
  status: string; duplicateOfId: string | null; expiresAt: Date
}

export function snapshotTombstone(id: string, date: string): CollectionSnapshot {
  return {
    id, title: 'Listing no longer available', date, time: null, venueName: '',
    suburb: null, city: null, category: null, imageUrl: null, isFree: false,
    price: null, href: null,
  }
}

export function judgeCollectionSnapshot(
  snapshot: CollectionSnapshot,
  live: LiveEvent | null | undefined,
  local?: LiveLocal | null,
  now = new Date(),
): CollectionSnapshot {
  if (live && !savedRowTombstoned(live)) {
    const opened = redactCommunityPublic(live)
    return {
      id: live.id, title: opened.title, date: live.date.toISOString().slice(0, 10),
      time: live.time, venueName: opened.venueName, suburb: opened.suburb,
      city: opened.city, category: opened.category,
      imageUrl: safeHttpUrl(opened.imageUrl), isFree: live.isFree, price: live.price,
      href: eventPath(live),
    }
  }
  if (!live && local && local.status === 'APPROVED' && !local.duplicateOfId
    && local.expiresAt >= now && !titleHeldBack(local.title)) {
    const school = schoolContentTreatment({
      title: local.title, description: local.description,
      venueName: local.organiserName, address: local.address,
    })
    return {
      id: local.id, title: local.title, date: snapshot.date, time: local.startTime,
      venueName: school ? local.suburb : (local.organiserName ?? ''),
      suburb: local.suburb, city: local.city, category: local.category,
      imageUrl: school ? null : safeHttpUrl(snapshot.imageUrl),
      isFree: !local.priceNote || /^free\b/i.test(local.priceNote.trim()),
      price: local.priceNote,
      href: snapshot.href?.startsWith('/local/') && !snapshot.href.includes('\\') ? snapshot.href : null,
    }
  }
  // Unknown (local included), pulled, cancelled, duplicate or
  // held-back: fail closed, snapshot fields do not ride along.
  return snapshotTombstone(snapshot.id, snapshot.date)
}

/** Judge a list against fetched live rows, keyed by id. */
export function judgeCollectionSnapshots(
  snapshots: CollectionSnapshot[],
  events: LiveEvent[],
  locals: LiveLocal[] = [],
): CollectionSnapshot[] {
  const eventById = new Map(events.map((row) => [row.id, row]))
  const localById = new Map(locals.map((row) => [row.id, row]))
  return snapshots.map((snapshot) => judgeCollectionSnapshot(
    snapshot, eventById.get(snapshot.id), localById.get(snapshot.id),
  ))
}
