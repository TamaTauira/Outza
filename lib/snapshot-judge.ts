/**
 * Snapshot re-judge (RED #789 M-D): a stored client snapshot
 * (collection, itinerary stop, Together item, export section)
 * is never trusted for its fields. On every read/export it is
 * rebuilt from the live row's public fields, or collapses to a
 * tombstone — pulled/cancelled/duplicate/held-back, and unknown
 * ids (local included) fail closed. Pure: routes fetch rows.
 */
import {
  COMMUNITY_REDACTION_SELECT, isSchoolTreatmentRow, PUBLIC_JUDGEMENT_SELECT, redactCommunityPublic,
  redactSchoolNames, savedRowTombstoned, stripStreetAddresses, titleHeldBack,
} from './community-shared'
import { safeHttpUrl } from './safe-url'
import { eventPath } from './seo'
import { isDateStr, isTimeStr, localPath, occurrences } from './local-shared'
import { listingPicture } from './local-images'
import { publicUrl } from './s3'

export const SNAPSHOT_EVENT_SELECT = {
  id: true, title: true, date: true, time: true, venueName: true, venueAddress: true,
  suburb: true, city: true, category: true, isFree: true, price: true, imageUrl: true,
  description: true, organiserName: true, latitude: true, longitude: true,
  ...PUBLIC_JUDGEMENT_SELECT, ...COMMUNITY_REDACTION_SELECT,
} as const

export const SNAPSHOT_LOCAL_SELECT = {
  id: true, title: true, description: true, category: true, address: true, suburb: true,
  city: true, startDate: true, endDate: true, startTime: true, recurrence: true,
  recurUntil: true, priceNote: true, organiserName: true, websiteUrl: true,
  sourceName: true, imagePath: true, sourceImageUrl: true, imageLocked: true,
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
  endDate?: string | null; startTime: string | null; recurrence?: string | null
  recurUntil?: string | null; priceNote: string | null; organiserName: string | null
  websiteUrl?: string | null; sourceName?: string | null; imagePath?: string | null
  sourceImageUrl?: string | null; imageLocked?: boolean | null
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
      imageUrl: safeHttpUrl(opened.imageUrl), isFree: live.isFree, price: opened.price,
      href: isSchoolTreatmentRow(live) ? `/events/listing-${live.id}` : eventPath(opened),
    }
  }
  if (!live && local && local.status === 'APPROVED' && !local.duplicateOfId
    && local.expiresAt >= now && !titleHeldBack(local.title)) {
    const school = isSchoolTreatmentRow({
      title: local.title, description: local.description,
      venueName: local.organiserName, venueAddress: local.address,
      organiserName: local.organiserName,
    })
    // Date is live-derived: the snapshot date survives only as a
    // validated occurrence of the live row; anything else falls
    // back to the live start date, never a trusted string.
    const shape = { startDate: local.startDate, endDate: local.endDate ?? null, recurrence: local.recurrence ?? 'NONE', recurUntil: local.recurUntil ?? null }
    const date = isDateStr(snapshot.date) && occurrences(shape, snapshot.date, snapshot.date).includes(snapshot.date)
      ? snapshot.date : local.startDate
    const title = school ? redactSchoolNames(stripStreetAddresses(local.title)) : local.title
    const price = school && local.priceNote ? redactSchoolNames(stripStreetAddresses(local.priceNote)) : local.priceNote
    return {
      id: local.id, title, date, time: isTimeStr(local.startTime) ? local.startTime : null,
      venueName: school ? local.suburb : (local.organiserName ?? ''),
      suburb: local.suburb, city: local.city, category: local.category,
      imageUrl: school ? null : safeHttpUrl(listingPicture(local.imagePath, local.sourceImageUrl, publicUrl, local.imageLocked)),
      isFree: !price || /^free\b/i.test(price.trim()),
      price,
      href: localPath({ id: local.id, title }, date),
    }
  }
  // Unknown (local included), pulled, cancelled, duplicate or
  // held-back: fail closed, snapshot fields do not ride along.
  return snapshotTombstone(snapshot.id, isDateStr(snapshot.date) ? snapshot.date : '1970-01-01')
}

/** A judge with the id maps built once (RED 791 M3): per-snapshot
 * judging must not rebuild both maps for every snapshot. */
export function makeSnapshotJudge(events: LiveEvent[], locals: LiveLocal[] = []) {
  const eventById = new Map(events.map((row) => [row.id, row]))
  const localById = new Map(locals.map((row) => [row.id, row]))
  return (snapshot: CollectionSnapshot): CollectionSnapshot =>
    judgeCollectionSnapshot(snapshot, eventById.get(snapshot.id), localById.get(snapshot.id))
}

/** Judge a list against fetched live rows, keyed by id. */
export function judgeCollectionSnapshots(
  snapshots: CollectionSnapshot[],
  events: LiveEvent[],
  locals: LiveLocal[] = [],
): CollectionSnapshot[] {
  return snapshots.map(makeSnapshotJudge(events, locals))
}
