/**
 * Public source line for an event page. Cards stay as they are.
 * "Updated by organiser" is the label. The word verified is not used.
 */
import { filledSourceNote } from '@/lib/linked-fill'
import { sourceLabel } from '@/lib/quality'
import { reportedStatusNote, sourceOutageSentence } from '@/lib/listing-freshness'
import { safeHttpUrl } from '@/lib/safe-url'
import { schoolContentTreatment } from '@/lib/community-shared'

const FIELD_LABEL: Record<string, string> = {
  title: 'the name',
  description: 'the description',
  date: 'the date',
  time: 'the start time',
  endTime: 'the finish time',
  venueName: 'the venue',
  venueAddress: 'the address',
  status: 'the status',
  price: 'the price',
  category: 'the category',
  imageUrl: 'the image',
}

export type ListingProvenance = {
  sourceLabel: string
  sourceUrl: string | null
  organiserName: string | null
  venueName: string | null
  lastChecked: string | null
  checkNote: string
  otherSources: string[]
  organiserFields: string[]
  organiserNote: string | null
  venueFields: string[]
  venueNote: string | null
  statusNote: string | null
  filledNote: string | null
}

function httpUrl(value: string | null | undefined): string | null {
  // Judged, not merely http-shaped (RED #790 M8): credentials,
  // private hosts and odd ports never leave as provenance.
  const safe = safeHttpUrl(value)
  if (!safe || !/^https?:\/\//i.test(safe)) return null
  try { if (new URL(safe).port) return null } catch { return null }
  return safe
}

export function listingProvenance(input: {
  source?: string | null
  sourceUrl?: string | null
  organiserUrl?: string | null
  ticketUrl?: string | null
  organiserName?: string | null
  venueName?: string | null
  lastVerifiedAt?: Date | string | null
  updatedAt?: Date | string | null
  sources?: string[] | null
  organiserFields?: string[] | null
  venueFields?: string[] | null
  status?: string | null
  statusSource?: string | null
  fieldSources?: Record<string, string> | null
  description?: string | null
  venueAddress?: string | null
  communityKey?: string | null
  communityFlags?: string[] | null
  title?: string | null
}): ListingProvenance {
  const flags = input.communityFlags ?? []
  const school = input.communityKey === 'school-fundraisers' || flags.includes('SCHOOL') || flags.includes('SCHOOL_ADDRESS')
    || schoolContentTreatment({ section: input.communityKey, title: input.title, description: input.description, venueName: input.venueName, address: input.venueAddress, organiserName: input.organiserName })
  const primary = sourceLabel(school ? 'community' : input.source).replace(/\bverified\b/ig, '').replace(/\s{2,}/g, ' ').trim() || 'a listing site'
  const link = school ? null : (httpUrl(input.sourceUrl) || httpUrl(input.organiserUrl) || httpUrl(input.ticketUrl))
  const checked = input.lastVerifiedAt ?? input.updatedAt
  const lastChecked = checked ? new Date(checked).toISOString() : null
  const others = school ? [] : [...new Set((input.sources ?? []).filter((item) => item && item !== input.source))].map((item) => sourceLabel(item))
  const labelOf = (field: string) => FIELD_LABEL[field] ?? field.replace(/([A-Z])/g, ' $1').toLowerCase()
  const fields = (input.organiserFields ?? []).map(labelOf)
  const venueFields = (input.venueFields ?? []).map(labelOf)
  const organiserNote = fields.length
    ? `Updated by organiser (${fields.join(', ')}). Some event details were updated directly in VibePeep and may differ from the original event source.`
    : null
  const venueNote = venueFields.length
    ? `from the venue (${venueFields.join(', ')}). The venue corrected this on VibePeep. It may differ from the original listing.`
    : null
  return {
    sourceLabel: primary,
    sourceUrl: link,
    organiserName: school ? null : (input.organiserName?.trim() || null),
    venueName: school ? null : (input.venueName?.trim() || null),
    lastChecked,
    checkNote: `Listings are re-checked on a schedule. This time is the last check we have stored, not a live ticket check. ${sourceOutageSentence()}`,
    otherSources: others,
    organiserFields: school ? [] : fields,
    organiserNote: school ? null : organiserNote,
    venueFields: school ? [] : venueFields,
    venueNote: school ? null : venueNote,
    statusNote: school ? null : reportedStatusNote(input.status, input.statusSource ? sourceLabel(input.statusSource) : null),
    filledNote: school ? null : filledSourceNote(input.source, input.fieldSources),
  }
}
