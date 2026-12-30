'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Loader2, X } from 'lucide-react'
import { CATEGORIES } from '@/lib/categories'
import { boardDisplayName, CITIES } from '@/lib/cities'
import { auToIso, isoToAu } from '@/lib/au-date'
import { applyListingField, finishTimeError, formatTimeText, listingPayloadPrice, parseTimeText } from '@/lib/promoter-listing'
import { TimeField } from './time-field'
import { EventImageUpload, EventImagePreview, EventImageAttestation, IMAGE_RIGHTS_ERROR } from './event-image-field'
import { isEventImageUpload } from '@/lib/image-rights'

export type EditableEvent = {
  id: string; title: string; date: string; endDate?: string | null; venueName: string; city?: string
  category?: string; subTags?: string[]; isLGBTI?: boolean
  time?: string | null; endTime?: string | null; venueAddress?: string | null; price?: string | null; isFree?: boolean; ticketUrl?: string | null; imageUrl?: string | null; description?: string | null
  hidden?: boolean
  moderationStatus?: string | null
  organiserName?: string | null; organiserUrl?: string | null; accessibilityInfo?: string | null; ageRestriction?: string | null; transportInfo?: string | null; capacity?: number | null
}

const field = 'h-control w-full rounded-control border border-border bg-background px-3 text-base'
const area = 'rounded-md border border-border bg-background px-3 py-2 text-sm w-full'

/** Inline editor for a listing the promoter owns. Saved edits are protected from automatic source refreshes. */
export function EditEventPanel({ event, onClose, onSaved }: { event: EditableEvent; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    title: event.title, date: isoToAu(event.date.slice(0, 10)), endDate: event.endDate ? isoToAu(event.endDate.slice(0, 10)) : '', time: formatTimeText(event.time ?? '') || (event.time ?? ''), endTime: formatTimeText(event.endTime ?? '') || (event.endTime ?? ''),
    venueName: event.venueName, venueAddress: event.venueAddress ?? '', city: event.city || 'Sydney', category: event.category || 'Community', subTag: event.subTags?.[0] ?? '',
    price: event.isFree ? '' : event.price ?? '', isFree: !!event.isFree, isLGBTI: !!event.isLGBTI, ticketUrl: event.ticketUrl ?? '', imageUrl: event.imageUrl ?? '', description: event.description ?? '',
    organiserName: event.organiserName ?? '', organiserUrl: event.organiserUrl ?? '', accessibilityInfo: event.accessibilityInfo ?? '', ageRestriction: event.ageRestriction ?? '', transportInfo: event.transportInfo ?? '', capacity: event.capacity ? String(event.capacity) : '',
  })
  const [busy, setBusy] = useState(false)
  const [imageUploading, setImageUploading] = useState(false)
  // Rights attestation (the Local listings ask): the checkbox and the submit
  // gate apply while the image field holds an upload the listing doesn't
  // already have — this session's, or any upload URL pasted into the field —
  // never a pasted link, and never the image already stored on the event.
  const [imageRights, setImageRights] = useState(false)
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null)
  const imageUrlNow = f.imageUrl.trim()
  const uploadedImageAttached = !!imageUrlNow && imageUrlNow !== (event.imageUrl ?? '') && (imageUrlNow === uploadedImageUrl || isEventImageUpload(imageUrlNow))
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const value = e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value
    setF((cur) => applyListingField(cur, k, value))
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const date = auToIso(f.date)
    const endDate = f.endDate.trim() ? auToIso(f.endDate) : ''
    if (!date) { toast.error('Enter the start date as dd/mm/yyyy'); return }
    if (f.endDate.trim() && !endDate) { toast.error('Enter the end date as dd/mm/yyyy'); return }
    const startTime = f.time.trim() ? parseTimeText(f.time) : null
    if (f.time.trim() && !startTime) { toast.error('Enter the start time as 7:30pm'); return }
    const finishTime = f.endTime.trim() ? parseTimeText(f.endTime) : null
    if (f.endTime.trim() && !finishTime) { toast.error('Enter the finish time as 7:30pm'); return }
    const timeError = finishTimeError({ startDate: f.date, endDate: f.endDate, time: startTime ?? '', endTime: finishTime ?? '' })
    if (timeError) { toast.error(timeError); return }
    if (uploadedImageAttached && !imageRights) { toast.error(IMAGE_RIGHTS_ERROR); return }
    setBusy(true)
    try {
      const res = await fetch(`/api/promoter/events/${event.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...f, imageRights, date, endDate: endDate || '', time: startTime ?? '', endTime: finishTime ?? '', price: listingPayloadPrice(f.isFree, f.price), subTags: f.subTag ? [f.subTag] : [] }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Could not save changes')
      toast.success('Listing updated'); onSaved()
    } catch (err) { console.error('Edit failed:', err); toast.error(err instanceof Error ? err.message : 'Could not save changes') } finally { setBusy(false) }
  }
  const subTags = CATEGORIES.find((c) => c.name === f.category)?.subTags ?? []
  const finishError = finishTimeError({ startDate: f.date, endDate: f.endDate, time: parseTimeText(f.time) ?? '', endTime: parseTimeText(f.endTime) ?? '' })
  const startInvalid = f.time.trim() !== '' && parseTimeText(f.time) === null
  const finishInvalid = f.endTime.trim() !== '' && parseTimeText(f.endTime) === null

  return (
    <form onSubmit={save} className="rounded-lg border border-primary/40 bg-background p-4 grid sm:grid-cols-2 gap-3">
      <div className="sm:col-span-2 flex items-start justify-between gap-3">
        <div><p className="font-semibold text-sm">Edit listing</p><p className="text-xs text-muted-foreground">{event.moderationStatus === 'review' ? 'This listing is in review. It stays off the public board until the check is done, and there’s nothing else you need to do. You can still fix the details here, and automatic source updates won’t overwrite your edits.' : event.hidden ? 'This is a draft. It stays off the public board until you publish it. Automatic source updates won’t overwrite your edits.' : 'Your changes go live straight away, and automatic source updates won’t overwrite them.'}</p></div>
        <button type="button" onClick={onClose} aria-label="Close editor" className="p-1 rounded hover:bg-muted"><X className="w-4 h-4" /></button>
      </div>
      <input required value={f.title} onChange={set('title')} placeholder="Event title" aria-label="Event title" className={`${field} sm:col-span-2`} />
      <input required inputMode="numeric" placeholder="dd/mm/yyyy" autoComplete="off" value={f.date} onChange={set('date')} className={field} aria-label="Start date" />
      <input inputMode="numeric" placeholder="dd/mm/yyyy" autoComplete="off" value={f.endDate} onChange={set('endDate')} className={field} aria-label="End date" />
      <div className="grid grid-cols-2 gap-2">
        <TimeField value={f.time} onChange={(v) => setF((cur) => applyListingField(cur, 'time', v))} className={field} ariaLabel="Start time" invalid={startInvalid} />
        <TimeField value={f.endTime} onChange={(v) => setF((cur) => applyListingField(cur, 'endTime', v))} className={field} ariaLabel="Finish time" invalid={finishInvalid || !!finishError} />
      </div>
      {finishError && <p className="text-sm text-destructive sm:col-span-2" role="alert">{finishError}</p>}
      <input required value={f.venueName} onChange={set('venueName')} placeholder="Venue" aria-label="Venue" className={field} />
      <input value={f.venueAddress} onChange={set('venueAddress')} placeholder="Street, suburb, postcode" aria-label="Address" className={field} />
      <select value={f.city} onChange={set('city')} className={field} aria-label="City">{CITIES.map((c) => <option key={c.name} value={c.name}>{boardDisplayName(c.name)}</option>)}</select>
      <select value={f.category} onChange={set('category')} className={field} aria-label="Category">{CATEGORIES.map((c) => <option key={c.name}>{c.name}</option>)}</select>
      <select value={f.subTag} onChange={set('subTag')} className={field} aria-label="Subtag"><option value="">Subtag (optional)</option>{subTags.map((t) => <option key={t}>{t}</option>)}</select>
      <input value={f.price} onChange={set('price')} placeholder="Price e.g. $25 or Free" aria-label="Price" disabled={f.isFree} className={field} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isFree} onChange={set('isFree')} /> Free event</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isLGBTI} onChange={set('isLGBTI')} /> LGBTIQ+ event</label>
      <input value={f.capacity} onChange={set('capacity')} inputMode="numeric" placeholder="Capacity (optional)" aria-label="Capacity" className={field} />
      <input value={f.ticketUrl} onChange={set('ticketUrl')} placeholder="Ticket link (https://...)" aria-label="Ticket link" className={`${field} sm:col-span-2`} />
      <input value={f.imageUrl} onChange={set('imageUrl')} placeholder="Paste an image link" aria-label="Image link" className={`${field} sm:col-span-2`} />
      <div className="sm:col-span-2 -mt-1 flex items-center gap-3">
        <EventImageUpload onUploaded={(url) => { setF((cur) => ({ ...cur, imageUrl: url })); setUploadedImageUrl(url); setImageRights(false) }} onBusyChange={setImageUploading} disabled={busy} />
        <EventImagePreview url={f.imageUrl} />
      </div>
      {uploadedImageAttached && (
        <div className="sm:col-span-2 -mt-1">
          <EventImageAttestation checked={imageRights} onChange={setImageRights} />
        </div>
      )}
      <textarea value={f.description} onChange={set('description')} placeholder="Description" aria-label="Description" rows={3} className={`${area} sm:col-span-2`} />
      <input value={f.organiserName} onChange={set('organiserName')} placeholder="Organiser name" aria-label="Organiser name" className={field} />
      <input value={f.organiserUrl} onChange={set('organiserUrl')} placeholder="Organiser website (https://...)" aria-label="Organiser website" className={field} />
      <input value={f.ageRestriction} onChange={set('ageRestriction')} placeholder="Age restriction e.g. 18+" aria-label="Age restriction" className={field} />
      <span className="hidden sm:block" />
      <textarea value={f.accessibilityInfo} onChange={set('accessibilityInfo')} placeholder="Accessibility" aria-label="Accessibility" rows={2} className={`${area} sm:col-span-2`} />
      <textarea value={f.transportInfo} onChange={set('transportInfo')} placeholder="Getting there" aria-label="Getting there" rows={2} className={`${area} sm:col-span-2`} />
      <div className="sm:col-span-2 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-10 px-4 rounded-md border border-border text-sm hover:bg-muted">Cancel</button>
        <button disabled={busy || imageUploading} className="h-10 px-5 rounded-md bg-primary text-primary-foreground text-sm font-semibold flex items-center gap-2 disabled:opacity-60">{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save changes</button>
      </div>
    </form>
  )
}
